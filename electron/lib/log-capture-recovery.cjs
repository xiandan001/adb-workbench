const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { tr } = require('./localization.cjs');
const { resolveDeviceRef } = require('./device-registry.cjs');

function sameDevice(previous, current) {
  if (!previous || !current) return false;
  if (previous.harmonyUdid) return previous.harmonyUdid === current.harmonyUdid;
  if (!previous.android || previous.android !== current.android) return false;
  if (previous.assetKey && current.assetKey) return previous.assetKey === current.assetKey;
  return Boolean(previous.boot && previous.boot === current.boot);
}

function resolve(ref) {
  return resolveDeviceRef(ref.id, { deviceRef:ref, requireBinding:true });
}
async function read(row) {
  resolve(row);
  let proof;
  if (row.transport === 'hdc') {
    proof = await require('./mirror-device-identity.cjs').readMirrorIdentity(row.id, row);
  } else {
    const { PROFILE, channelProof } = require('./device-channel-link.cjs');
    const response = await require('./adb-runtime.cjs').runAdb(['-s',row.id,'shell',PROFILE], {
      deviceRef:row, timeoutMs:2200, maxBuffer:4096, background:true,
    });
    if (response.ok) proof = channelProof(response.stdout);
  }
  resolve(row);
  return proof;
}

function eligible(ref) {
  return ref?.status === 'device' && (ref.transport === 'hdc' && ref.capabilities?.probed || ref.transport === 'adb' && ref.transportId && ref.serverSession);
}

// The logical stream owns the user's stop request throughout a handoff. No
// connect command, profile change, cache clear or AI request is issued here.
function followLogCapture({ ref, first, spawn, report, now = Date.now, resolve:current = resolve, read:identify = read,
  discover = () => require('./device-discovery.cjs').listDevices(), intervals = [700,1300,2000,3000,5000,8000,10000,15000,15000,15000],
  wait = (ms,signal) => delay(ms, undefined, { signal, ref:false }) }) {
  if (!eligible(ref)) return first;
  const stream = Object.assign(new EventEmitter(), { stdout:new PassThrough(), stderr:new PassThrough() });
  const cancel = new AbortController();
  let active = first, closed = false;
  stream.activeChild = () => active;
  const proof = identify(ref).catch(()=>null);
  function end(code) {
    if (closed) return;
    closed=true;
    cancel.abort();
    stream.stdout.end();
    stream.stderr.end();
    stream.emit('close',code);
  }
  stream.kill = () => {
    if (closed) return false;
    const child = active;
    end(0);
    child?.kill();
    return true;
  };

  async function recover(old, code) {
    const start = now(), expected = await proof;
    if (closed) return;
    if (!sameDevice(expected, expected)) {
      stream.stderr.write(tr('无法核实设备身份，已停止续抓。请重新选择设备。'));
      return end(code || 1);
    }
    report({ waiting:true, notice:tr('连接中断，正在等待原设备恢复。停止抓取可取消等待。') });
    for (const ms of intervals) {
      await wait(ms,cancel.signal);
      if (closed) return;
      const rows = await discover().catch(()=>[]);
      if (closed) return;
      const candidates = rows.filter(row => eligible(row) && row.transport === old.transport &&
        (row.id !== old.id || row.generation !== old.generation || row.transportId !== old.transportId || row.serverSession !== old.serverSession));
      const matches = [];
      for (const row of candidates) {
        if (closed) return;
        const next = await identify(row).catch(()=>null);
        if (sameDevice(expected,next)) matches.push(row);
      }
      if (closed) return;
      const target = matches.find(row=>row.id===old.id) || (matches.length===1 && matches[0]);
      if (!target) continue;
      let child;
      try { child = spawn(current(target), true); }
      catch { continue; }
      const at=now(), elapsed=Math.max(0,at-start);
      stream.stdout.write('\n[VeyloGap] ' + new Date(start).toISOString() + ' / ' + new Date(at).toISOString() + ' / ' + elapsed + ' ms\n');
      report({ waiting:false, endpoint:target.id, elapsed, notice:tr('已核实原设备并恢复抓取，中断 {0} 秒。缺口期间的日志可能不完整。',{0:(elapsed/1000).toFixed(1)}) });
      attach(child, target);
      return;
    }
    stream.stderr.write(tr('未找到可核实的原设备，已停止续抓。已有日志已保留。'));
    end(code || 1);
  }
  function attach(child, row) {
    active = child;
    let received=false;
    child.stdout.once('data',()=>{ received=true; });
    child.stdout.pipe(stream.stdout,{end:false});
    child.stderr.pipe(stream.stderr,{end:false});
    const release = () => {
      child.stdout.unpipe(stream.stdout); child.stderr.unpipe(stream.stderr);
      active = null;
    };
    child.once('error', error => {
      if (active!==child || closed) return;
      release(); stream.emit('error',error); end(1);
    });
    child.once('close',code=>{
      if (active!==child || closed) return;
      release();
      if (!received) return end(code);
      recover(row,code).catch(()=>end(code || 1));
    });
  }
  attach(first,ref);
  return stream;
}
module.exports = { followLogCapture, sameDevice };
