const {test}=require('node:test');
const assert=require('node:assert/strict');
const {X509Certificate}=require('node:crypto');
const https=require('node:https');
const {mobileGrant,openMobile}=require('../electron/lib/lab-mobile.cjs');
const {mobileIdentity}=require('../electron/lib/lab-identity.cjs');

function fixture() {
  let time=0;
  const values={peers:[{peerId:'sensitive-identity',status:'running',online:true,stationName:'private',
    progress:{completed:5,total:12},scripts:['private'],address:'10.0.0.1'}],
    jobs:[{peerId:'sensitive-identity',id:'private-job',status:'queued'}]};
  const cancelled=[];
  const options={now:()=>time,snapshot:()=>values,cancel:id=>cancelled.push(id)};
  return {grant:mobileGrant(options),cancelled,options,values,advance:ms=>{time+=ms;}};
}

test('mobile viewer requires one-time code, host approval and exact token/address',()=>{
  const {grant,advance}=fixture();
  const pin=grant.state().code;
  const {token,match}=grant.pair(pin,'a');
  assert.equal(grant.state().pending.match,match);
  assert.throws(()=>grant.pair(pin,'b'));
  assert.throws(()=>grant.approve({id:'bogus'}));
  assert.deepEqual(grant.read(token,'a'),{pending:true});
  grant.approve({id:grant.state().pending.id});
  assert.throws(()=>grant.read(token,'b'));
  assert.throws(()=>grant.read('e'.repeat(64),'a'));
  const value=grant.read(token,'a');
  assert.deepEqual(value,{rows:[{index:1,state:'running',completed:5,total:12,waiting:1}]});
  assert.throws(()=>grant.cancelPending(token,'a','private-job'));
  advance(1800000);
  assert.equal(grant.state(),null);
  assert.throws(()=>grant.read(token,'a'));
});

test('mobile request rates and expiry fail closed; revocation and stale handles block cancellation',()=>{
  const {grant,values,cancelled}=fixture(), remote='a';
  const {token}=grant.pair(grant.state().code,remote);
  grant.approve({id:grant.state().pending.id,allowCancel:true});
  const row=()=>grant.read(token,remote).rows[0];
  const original=row().handle;
  values.jobs.push({...values.jobs[0],id:'extra'});
  assert.equal(row().handle,undefined);
  assert.throws(()=>grant.cancelPending(token,remote,original));
  values.jobs.pop();
  const second=row().handle;
  values.jobs[0].status='running';
  assert.throws(()=>grant.cancelPending(token,remote,second));
  values.jobs[0].status='queued';
  grant.cancelPending(token,remote,row().handle);
  assert.deepEqual(cancelled,['private-job']);
  grant.close();
  assert.throws(()=>grant.read(token,remote));
  const next=fixture();
  for(let i=0;i<8;i++)assert.throws(()=>next.grant.pair('000000000000',remote));
  assert.equal(next.grant.state(),null);
  const expired=fixture();expired.advance(120001);
  assert.equal(expired.grant.state(),null);
});

test('pause-only phone cannot cancel, affect running tasks or act after revocation',()=>{
  const {options,values}=fixture();
  const paused=[];
  const grant=mobileGrant({...options,pause:(id,enabled,valid)=>paused.push({id,enabled,valid})});
  const {token}=grant.pair(grant.state().code,'a');
  grant.approve({id:grant.state().pending.id,allowPause:true});
  const read=()=>grant.read(token,'a').rows[0];
  assert.equal(read().handle,undefined);
  values.jobs[0].status='scheduled';values.jobs[0].undelivered=true;
  const {handle}=read();assert.ok(handle);
  assert.throws(()=>grant.cancelPending(token,'a',handle));
  grant.pausePending(token,'a',handle);
  assert.equal(paused[0].id,'private-job');
  assert.equal(paused[0].valid(),true);
  values.jobs[0].status='running';
  assert.equal(read().handle,undefined);
  assert.throws(()=>grant.pausePending(token,'a',handle));
  grant.close();assert.equal(paused[0].valid(),false);
});

test('phone endpoint is isolated, TLS-only, same-origin and never reveals data before approval',async t=>{
  const leaf=new X509Certificate((await mobileIdentity('127.0.0.1')).cert);
  assert.equal(leaf.checkIP('127.0.0.1'),'127.0.0.1');
  await assert.rejects(mobileIdentity('0.0.0.0'));
  const {options}=fixture();
  const server=await openMobile('127.0.0.1',options);
  t.after(()=>server.close());
  const {origin,fingerprint,code}=server.view();
  function request(path,headers={},method='POST'){
    return new Promise((resolve,reject)=>{
      const req=https.request(origin+path,{agent:false,method,rejectUnauthorized:false,minVersion:'TLSv1.3',
        headers:{origin,...headers}},res=>{
        const chunks=[];
        res.on('data',chunk=>chunks.push(chunk));
        res.on('end',()=>resolve({code:res.statusCode,body:Buffer.concat(chunks).toString(),headers:res.headers}));
      });
      req.on('socket',socket=>socket.once('secureConnect',()=>assert.equal(socket.getPeerCertificate().fingerprint256,fingerprint)));
      req.on('error',reject);req.end();
    });
  }
  const page=await request('/',{},'GET');
  assert.equal(page.code,200);
  assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
  assert.ok(!page.body.includes(code));
  const source=page.body.match(/<script [^>]*>(.+)<\/script>/s)[1];
  assert.doesNotThrow(()=>new (require('node:vm').Script)(source));
  assert.equal((await request('/join',{origin:'https://example.invalid','x-lab-code':code})).code,403);
  assert.equal((await request('/workbench/v1')).code,403);
  assert.equal((await request('/status')).code,403);
  const joined=await request('/join',{'x-lab-code':code});
  const headers={'x-lab-session':JSON.parse(joined.body).token};
  assert.deepEqual(JSON.parse((await request('/status',headers)).body),{pending:true});
  server.approve({id:server.view().pending.id});
  const result=await request('/status',headers);
  assert.equal(result.code,200);
  assert.doesNotMatch(result.body,/private|sensitive|10\.0\.0\.1/);
  assert.equal((await request('/cancel',headers)).code,403);
});
