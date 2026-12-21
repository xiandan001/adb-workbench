const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createRing,triggers}=require('../electron/lib/flight-recorder.cjs');
const {recordRound}=require('../electron/lib/flight-service.cjs');
test('AC15 committed rounds retain only scoped events and distinguish readback, IP errors and timeouts',()=>{
  const result=[],sink={push:event=>result.push(event)};
  const row={index:37,deviceId:'A',status:'failed',steps:[
    {id:'1',type:'ipControlQuery',status:'failed'},{id:'2',type:'rs232Query',status:'failed'},
    {id:'3',type:'rs232Query',status:'failed'}],transactions:[{stepId:'2',tx:'AA',ack:'AB',status:'timeout'}]};
  recordRound(sink,row,'id',false,'B',true);
  recordRound(sink,row,'id',true,'A',false);
  assert.equal(result.length,0);
  recordRound(sink,row,'id',false,'A',true);
  assert.deepEqual(result.flatMap(item=>item.kind?[item.kind]:[]),['ip-error','rs232-timeout','readback']);
  assert.equal(result.find(item=>item.tx).tx.ack,'AB');
});
async function sample(t,quota=2**20){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'flight-fixture-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let time=0;
  const open=()=>createRing({root,quota,clock:()=>time,wall:()=>1e12+time});
  return {store:await open(),open,at:ms=>{time=ms;}};
}
test('AC15-1 minute 31: late incident, exact round and gaps after stop',async t=>{
  const {at,store,open}=await sample(t);
  const start=31*60000;
  for(let i=-42;i<=15;i++){
    at(start+i*1000);
    store.push(i===0?{source:'protocol',round:37,runId:'case',kind:'rs232-timeout'}:{source:'metric',cpu:20});
    await store.flush();
  }
  const before=store.state().clips[0];
  assert.equal(before.beforeMs,30000);assert.equal(before.afterMs,15000);
  assert.equal(before.round,37);
  const recovered=await open();
  const res=await recovered.read(before.id);
  assert.ok(res.events.some(x=>x.round===37));assert.equal(res.missing,0);
  at(start+20000);store.push({source:'log',kind:'anr'});await store.flush(true);
  assert.equal(store.state().clips[0].afterMs,0);
});
test('AC15 simulated 8 and 48 hour boundary keep independent tasks and do not auto-expire',async t=>{
  const {at,store}=await sample(t);
  for(const hour of [8,48]){
    at(hour*3600000);
    store.push({source:'protocol',runId:String(hour),round:37,kind:'ip-error'});
    await store.flush();
    at(hour*3600000+16000);
    store.push({source:'state'});
    await store.flush();
    assert.equal(store.failed(),false);
    assert.ok(store.state().used<store.state().quota);
    console.log({hour,used:store.state().used,dropped:store.state().dropped});
  }
  assert.deepEqual(store.state().clips.map(c=>c.runId),['48','8']);
});
test('AC15-2 trigger matrix, independent fingerprints and normal sample',async t=>{
  const {store,at}=await sample(t);
  const kinds=['disconnect','reboot','crash','anr','freeze','readback','ip-error','rs232-timeout'];
  for(const kind of kinds)assert.deepEqual(triggers({kind}),[kind]);
  assert.deepEqual(triggers({cpu:1,memory:3,temperature:30}),[]);
  assert.deepEqual(triggers({cpu:95,memory:95,temperature:70,text:'oops'},'oops'),['cpu','memory','temperature','keyword']);
  for(let i=0;i<100;i++){at(i*100);store.push({source:'log',kind:'crash'});}
  store.push({source:'log',kind:'anr'});await store.flush(true);
  assert.equal(store.state().clips.length,2);
  assert.equal(store.state().clips.find(c=>c.kind==='crash').count,100);
});
test('AC15-3 quota cannot delete frozen first evidence, restart recovers interrupted session',async t=>{
  const {store,at,open}=await sample(t,2048);
  store.push({source:'log',kind:'crash'});await store.flush();
  at(1000);
  store.push({source:'log',text:require('node:crypto').randomBytes(4096).toString('hex')});
  await store.flush();
  assert.ok(store.state().error);
  const recovered=await open();
  assert.ok(recovered.state().clips[0].interrupted);
  assert.equal((await recovered.read(recovered.state().clips[0].id)).events[0].kind,'crash');
});
