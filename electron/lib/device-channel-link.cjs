const { createHash } = require('node:crypto');
const { parseIdentity, IDENTITY } = require('./device-wifi-network-adb.cjs');
const { deviceComparisonIdentity } = require('./task-run-manifest.cjs');
const { resolveDeviceRef, knownDevices } = require('./device-registry.cjs');
const { runAdb } = require('./adb-runtime.cjs');
const { makeWifiAdbAdapter } = require('./device-wifi-adb.cjs');

const PROFILE = [IDENTITY, "printf '\\nserial='; getprop ro.serialno", "printf '\\nboard='; getprop ro.boot.serialno",
  "printf '\\nversion='; getprop ro.build.display.id"].join('; ');
const hash = value => createHash('sha256').update(value).digest('hex');

// Keep persistent asset evidence separate from the current boot. Never return
// raw secure settings, board identifiers or boot UUIDs to the renderer.
function channelProof(stdout) {
  const { boot, androidId } = parseIdentity(stdout);
  const serial = /^serial=([a-z0-9._-]{5,128})\r?$/im.exec(stdout)?.[1];
  const board = /^board=([a-z0-9._-]{5,128})\r?$/im.exec(stdout)?.[1];
  const {roSerialno, roBootSerialno} = deviceComparisonIdentity({roSerialno:serial,roBootSerialno:board});
  const assetKey = androidId && (roBootSerialno || roSerialno)
    ? 'asset:' + hash([androidId, roBootSerialno, roSerialno].join('/')) : '';
  const version = /^version=([^\x00-\x1f]{1,128})\r?$/m.exec(stdout)?.[1]?.trim() || '';
  return { assetKey, boot:boot ? hash(boot) : '', android:androidId || '', version };
}

function createChannelProbe({ adb=runAdb, resolveTarget=makeWifiAdbAdapter().resolveTarget } = {}) {
  const cache = new Map();
  function current(row) {
    try { resolveDeviceRef(row.id,{deviceRef:row,requireBinding:true}); return true; }
    catch { return false; }
  }
  const valid = (entry,row) => entry && entry.generation===row.generation && entry.serverSession===row.serverSession &&
    entry.transportId===row.transportId && row.status==='device';
  function entryFor(row) {
    const found=cache.get(row.id);
    if(valid(found,row))return found;
    const entry={generation:row.generation,serverSession:row.serverSession,transportId:row.transportId};
    cache.set(row.id,entry);
    return entry;
  }
  // A Windows USB target may have no bus path in devices -l. Reuse the same
  // read-only transport snapshot as the identity probe, without waiting for shell.
  function usbRoute(row,entry) {
    if(row.connectionType!=='unknown')return row.connectionType==='usb';
    if(entry.usb || Date.now()<entry.portRetryAt)return !!entry.usb;
    return entry.portRead ||= (async()=>{
      try{
        const target=await resolveTarget(row.id);
        if(target?.id===row.id && target.transportId===row.transportId && target.canWrite===true &&
          cache.get(row.id)===entry && current(row)){
          entry.usb=true;
          if(entry.proof)entry.proof={...entry.proof,usb:true};
          return true;
        }
      }catch{ /* No verified type: leave this channel labelled ADB. */ }
      finally{entry.portRead=null;entry.portRetryAt=Date.now()+(entry.portRetryAt ? 30000 : 3000);}
      return false;
    })();
  }
  function readRoutes(rows) {
    const reads=[];
    for(const row of rows){
      if(row.transport!=='adb'||row.status!=='device'||row.connectionType!=='unknown'||
        !row.serverSession||!row.transportId||!current(row))continue;
      const entry=entryFor(row);
      if(!entry.usb)reads.push(usbRoute(row,entry));
    }
    return Promise.all(reads).then(results=>results.some(Boolean));
  }
  function project(rows) {
    return rows.map(row=>{
      const entry = cache.get(row.id);
      if (valid(entry,row) && entry.proof && current(row)) return {...row,proof:entry.proof};
      const projected = valid(entry,row) && entry.usb && current(row) ? {...row,displayConnectionType:'usb'} : row;
      if (row.previousChannel && row.status==='device' && row.transport==='adb' &&
          row.serverSession && row.transportId && current(row)) {
        // The fast inventory may complete while this transport is still
        // waiting for its turn in the bounded identity probe.
        return {...projected,verifyingConnection: !valid(entry,row) || Boolean(entry.promise) || !entry.retryAt};
      }
      return projected;
    });
  }
  async function readOne(row) {
    if (!row.serverSession || !row.transportId || row.transport!=='adb' || row.status!=='device' || !current(row)) return;
    const entry = entryFor(row);
    if (entry.promise || (entry.proof?.boot && entry.proof.android) || Date.now()<entry.retryAt) return entry.promise;
    entry.promise = (async ()=>{
      try {
        const [result, usb] = await Promise.all([
          adb(['-t',row.transportId,'shell',PROFILE],{timeoutMs:2200,maxBuffer:4096,queue:false}),
          usbRoute(row,entry)
        ]);
        if (!result.ok || !current(row)) return;
        entry.proof = { ...channelProof(result.stdout), usb };
      } catch { /* Optional read; keep the individual endpoints available. */ }
      // The shell can be online before Android settings are readable. Retry
      // incomplete identity on the next poll, then back off on restricted builds.
      finally { entry.retryAt=Date.now()+(entry.retryAt ? 30000 : 3000); entry.promise=null; }
    })();
    return entry.promise;
  }
  async function read(rows) {
    const present = new Set(rows.map(row=>row.id));
    for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
    const pending = rows.values();
    await Promise.all(Array.from({length:Math.min(4,rows.length)},async()=>{
      for (const row of pending) await readOne(row);
    }));
    return project(rows);
  }
  async function historyEvidence(deviceId, binding) {
    let row;
    try { row=resolveDeviceRef(deviceId,{deviceRef:binding,requireBinding:true}); }
    catch { return {}; }
    if (row.connectionType!=='tcp') return {};
    await readOne(row);
    const rows = project(knownDevices());
    const proof = rows.find(peer=>peer.id===row.id)?.proof;
    if (!proof?.assetKey || !proof.boot) return {};
    const matches = rows.filter(peer=>peer.proof?.boot===proof.boot || peer.proof?.assetKey===proof.assetKey);
    const usb = matches.filter(peer=>peer.proof.usb);
    if (usb.length>1 || matches.some(peer=>peer.proof.assetKey!==proof.assetKey ||
      peer.proof.boot!==proof.boot || peer.proof.version!==proof.version)) return {};
    return { assetKey:proof.assetKey, usb:usb[0]?.id };
  }
  return { read, readRoutes, project, historyEvidence };
}

let shared;
function channelProbe() { return shared ||= createChannelProbe(); }

module.exports = { PROFILE, channelProof, createChannelProbe, channelProbe };
