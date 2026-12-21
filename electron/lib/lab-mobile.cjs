'use strict';
const https = require('node:https');
const { randomBytes, randomInt, timingSafeEqual } = require('node:crypto');
const { mobileIdentity } = require('./lab-identity.cjs');
const { endpoint } = require('./lab-dashboard.cjs');
const { mobilePage } = require('./lab-mobile-page.cjs');

const deny = () => { throw Error('LAB_DENIED'); };
const secret = () => randomBytes(32).toString('hex');
const matches = (a,b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
  /^[0-9a-f]+$/.test(a) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const waiting = new Set(['paused','scheduled','held','sent','pending-approval','queued','reserved']);
const phases = new Set(['idle','pending-approval','reserved','running','waiting','failed','offline']);
const number = value => Number.isSafeInteger(value) && value>=0 ? value : 0;

// Independent of workstation trust. A one-use code only requests a grant;
// the main window must approve the exact pending session and scope.
function mobileGrant({ now, snapshot, cancel, pause }) {
  const expiresAt = now() + 30 * 60000;
  const pairBy = now() + 120000;
  let code = String(randomInt(1e11,1e12));
  let pending, client, attempts = 0, closed = false;
  const ordinals = new Map(), handles = new Map();
  const valid = () => !closed && now() < expiresAt && (client || now() < pairBy && attempts < 8);
  function pair(pin, remote) {
    if (!valid() || pending || client) deny();
    if (!matches(pin,code)) { attempts++; deny(); }
    pending = { id:secret(), token:secret(), remote, match:String(randomInt(100000,1000000)) };
    code = '';
    return { token:pending.token, match:pending.match };
  }
  function approve({id, allowCancel, allowPause}) {
    if (!valid() || !pending || !matches(id,pending.id)) deny();
    client = { token:pending.token, remote:pending.remote, allowCancel:allowCancel === true,
      allowPause:allowPause===true && typeof pause==='function' };
    pending = null;
  }
  function state() {
    if (!valid()) return null;
    return { seconds:Math.ceil(((client ? expiresAt : pairBy) - now()) / 1000),
      ...(pending ? { pending:{ id:pending.id, remote:pending.remote, match:pending.match } } :
        client ? { active:true, remote:client.remote, allowCancel:client.allowCancel,allowPause:client.allowPause } : { code }) };
  }
  function read(token,remote) {
    if (!valid()) deny();
    if (pending && pending.remote === remote && matches(token,pending.token)) return { pending:true };
    if (!client || client.remote !== remote || !matches(token,client.token)) deny();
    const { peers, jobs } = snapshot();
    const byPeer = new Map();
    for (const job of jobs) {
      if (!waiting.has(job.status)) continue;
      if (!byPeer.has(job.peerId)) byPeer.set(job.peerId,[]);
      byPeer.get(job.peerId).push(job);
    }
    const exposed = new Set();
    const rows = peers.map(peer => {
      if (!ordinals.has(peer.peerId)) ordinals.set(peer.peerId, ordinals.size + 1);
      const queued = byPeer.get(peer.peerId) || [];
      const row = { index:ordinals.get(peer.peerId), state:!peer.online ? 'offline' : phases.has(peer.status) ? peer.status : 'unknown',
        completed:number(peer.progress?.completed), total:number(peer.progress?.total), waiting:queued.length };
      // Only one unambiguous, not-yet-started job may be cancelled at a time.
      if(queued.some(job=>job.status==='paused'))row.paused=true;
      const mayPause=client.allowPause && queued[0]?.undelivered===true && ['sent','held','scheduled'].includes(queued[0].status);
      if ((client.allowCancel||mayPause) && peer.online && queued.length === 1) {
        const jobId = queued[0].id;
        if (!handles.has(jobId)) handles.set(jobId,secret());
        exposed.add(jobId);
        row.handle = handles.get(jobId);
        if(mayPause)row.allowPause=true;
        if(client.allowCancel)row.allowCancel=true;
      }
      return row;
    });
    for (const id of handles.keys()) if (!exposed.has(id)) handles.delete(id);
    return { rows };
  }
  function act(token, remote, handle,holding) {
    const access=holding?'allowPause':'allowCancel';
    if (!client?.[access] || !read(token,remote).rows.some(row => row[access]&&matches(handle,row.handle))) deny();
    const entry = [...handles.entries()].find(([,value]) => value === handle);
    if (!entry) deny();
    handles.delete(entry[0]);
    const allowed=()=>!!valid()&&client?.[access]===true&&matches(token,client.token);
    return holding?pause(entry[0],true,allowed):cancel(entry[0],allowed);
  }
  return { pair, approve, state, read, cancelPending:(token,remote,handle)=>act(token,remote,handle,false),
    pausePending:(token,remote,handle)=>act(token,remote,handle,true),
    close(){ closed=true; pending=null; client=null; code=''; handles.clear(); ordinals.clear(); } };
}

async function openMobile(address,options) {
  const {cert,key,fingerprint} = await mobileIdentity(address);
  const grant = mobileGrant(options);
  let origin, timer;
  const server = https.createServer({cert,key,minVersion:'TLSv1.3',requestTimeout:5000,headersTimeout:5000,
    maxHeaderSize:4096,handshakeTimeout:5000},async (req,res) => {
    const reply = (code,data) => { res.writeHead(code,{'Content-Type':'application/json'}); res.end(JSON.stringify(data)); };
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    try {
      const remote = req.socket.remoteAddress;
      if (!grant.state() || endpoint('https://' + remote).hostname !== remote ||
        origin !== 'https://' + req.headers.host || req.headers['transfer-encoding'] ||
        req.headers['content-length'] && req.headers['content-length'] !== '0') deny();
      if (req.method === 'GET' && req.url === '/') {
        const nonce = randomBytes(20).toString('base64');
        res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+
          "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); res.end(mobilePage(nonce)); return;
      }
      if (req.method !== 'POST' || req.headers.origin !== origin) deny();
      const token = req.headers['x-lab-session'];
      if (req.url === '/join') return reply(200,grant.pair(req.headers['x-lab-code'],remote));
      if (req.url === '/status') return reply(200,grant.read(token,remote));
      if (req.url === '/pause') await grant.pausePending(token,remote,req.headers['x-lab-order']);
      else if (req.url === '/cancel') await grant.cancelPending(token,remote,req.headers['x-lab-order']);
      else deny();
      reply(200,{ok:true});
    } catch { reply(403,{}); }
  });
  server.maxConnections=12;
  server.setTimeout(8000);
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,address,resolve));
  origin = 'https://' + address + ':' + server.address().port;
  function close() {
    clearInterval(timer); grant.close();
    if (server.listening) { server.close(); server.closeAllConnections(); }
  }
  timer=setInterval(()=>{if(!grant.state())close();},1000);
  timer.unref();
  return { close, approve:grant.approve, view(){
    const state = grant.state();
    return state && {...state,origin,fingerprint};
  }};
}
module.exports={openMobile,mobileGrant};
