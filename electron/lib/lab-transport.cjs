'use strict';
const tls = require('node:tls');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const { endpoint } = require('./lab-dashboard.cjs');

const service = 'lab.veylo.invalid';
const maxBody = 1024 * 1024;
const fpPattern = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const fail = () => { throw Error('LAB_PEER'); };

function destination({address, port}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail();
  const url = endpoint('https://' + address + ':' + port);
  if (url.hostname !== address) fail();
  return { host: address, port };
}
function peer(socket) {
  const { raw } = socket.getPeerCertificate();
  if (!raw) fail();
  const cert = new X509Certificate(raw);
  if (!cert.checkHost(service) || Date.now() < Date.parse(cert.validFrom) || Date.now() >= Date.parse(cert.validTo)) fail();
  return cert;
}

// A discovered address has no authority. No application bytes or local identity
// are sent on this connection. All subsequent calls use the pinned certificate.
function inspectPeer(target) {
  const dest = destination(target);
  return new Promise((resolve,reject) => {
    const socket = tls.connect({ ...dest, servername:service, minVersion:'TLSv1.3', rejectUnauthorized:false });
    socket.once('error',reject);
    socket.once('close',()=>reject(Error('LAB_OFFLINE')));
    socket.setTimeout(4000, () => socket.destroy(Error('LAB_OFFLINE')));
    socket.once('secureConnect',()=>{
      try {
        const cert = peer(socket);
        if (target.fingerprint && target.fingerprint !== cert.fingerprint256) fail();
        resolve({ ...target, fingerprint:cert.fingerprint256, cert:cert.toString() });
      } catch(error) { reject(error); }
      finally { socket.destroy(); }
    });
  });
}

const publicErrors = new Set(['LAB_PAIR_CODE','LAB_PAIR_EXPIRED','LAB_PAIR_BUSY','LAB_PAIR_LIMIT','LAB_DENIED',
  'LAB_TARGET','LAB_REQUEST','LAB_STORAGE','LAB_SCRIPT','LAB_CANCEL','LAB_OFFLINE','LAB_REVOKED','LAB_STATION_TAKEN']);
async function body(stream) {
  let total=0;
  const chunks=[];
  for await(const chunk of stream){
    total+=chunk.length;
    if(total>maxBody)fail();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function send(identity,target,action,payload,signal) {
  const dest=destination(target);
  if(!fpPattern.test(target.fingerprint)||new X509Certificate(target.cert).fingerprint256!==target.fingerprint)fail();
  const bytes=Buffer.from(JSON.stringify({action,payload}));
  if(bytes.length>maxBody)throw Error('LAB_REQUEST');
  const deadline=AbortSignal.timeout(8000);
  return new Promise((resolve,reject)=>{
    const request=https.request({...dest,...identity.tls,agent:false,method:'POST',path:'/workbench/v1',servername:service,
      minVersion:'TLSv1.3',ca:target.cert,rejectUnauthorized:true,
      checkServerIdentity:(host,cert)=>cert.fingerprint256!==target.fingerprint?Error('LAB_PEER'):tls.checkServerIdentity(host,cert),
      signal:signal?AbortSignal.any([signal,deadline]):deadline,
      headers:{'Content-Type':'application/json','Content-Length':bytes.length}},async response=>{
      try {
        const data=await body(response);
        if(response.statusCode!==200)throw Error(publicErrors.has(data.error)?data.error:'LAB_DENIED');
        resolve(data);
      }catch(e){reject(e);}
    });
    request.on('error',reject);
    request.end(bytes);
  });
}

async function serve(identity,{address,port},route){
  if(port!==0)destination({address,port});
  else if(address!=='127.0.0.1')fail();
  // During pairing the client certificate is self-issued. TLS proves possession;
  // the application admits only a pinned fingerprint to the work routes.
  const server=https.createServer({...identity.tls,minVersion:'TLSv1.3',requestCert:true,rejectUnauthorized:false,
    requestTimeout:8000,headersTimeout:5000,handshakeTimeout:5000},async(req,res)=>{
    try{
      if(req.method!=='POST'||req.url!=='/workbench/v1'||req.headers['content-type']!=='application/json')fail();
      const cert=peer(req.socket);
      const {action,payload}=await body(req);
      const result=await route(cert.fingerprint256,action,payload,req.socket.remoteAddress);
      const bytes=Buffer.from(JSON.stringify(result));
      if(bytes.length>maxBody)fail();
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(bytes);
    }catch(error){
      res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({
        error:publicErrors.has(error.message)?error.message:'LAB_DENIED'
      }));
    }
  });
  server.maxConnections=48;
  server.setTimeout(12000);
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,address,resolve));
  const close=()=>{server.close();server.closeAllConnections();};
  close.port=server.address().port;
  return close;
}

module.exports={serve,inspectPeer,send,fpPattern};
