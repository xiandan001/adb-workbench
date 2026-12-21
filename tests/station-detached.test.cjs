const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const { createStationLeases } = require('../electron/lib/station-leases.cjs');
const { registerStationQueue } = require('../electron/lib/station-queue-ipc.cjs');

const old={role:'executor',organization:'private-org',project:'private-project',stations:['private-station'],owner:'private-owner'};
const request={organization:old.organization,project:old.project,stationId:old.stations[0],revision:1,runKey:'private-key',approvedBy:old.owner,scriptId:'private-script'};
const plan={stationId:request.stationId,stationRevision:1,scriptId:request.scriptId,targetGeneration:1,resources:['port:COM_TEST_ONLY']};
const local={...plan,stationId:'local',taskId:'new',owner:'local',reason:'new'};

async function setup(t,kind='task') {
  const handlers={},updates=[],prompts=[];
  const activePlan={...plan,kind};
  const queue=createStationLeases({inspectDraft:async()=>activePlan});
  queue.setOnline(true,old);
  const {taskId}=await queue.queueDraft(request);
  queue.approve(taskId);
  const granted=queue.start(taskId,activePlan);
  queue.setOnline(false);
  const current={...old,owner:'new-owner'};
  queue.setOnline(true,current);
  const frame={url:pathToFileURL(join(__dirname,'dist/index.html')).href};
  const sender={mainFrame:frame,isDestroyed:()=>false,send:(name,args)=>updates.push(args)};
  const owner={webContents:sender,isDestroyed:()=>false};
  const state={running:false,answer:()=>({response:0})};
  const ask=options=>{prompts.push(options);return state.answer();};
  const taskCenter={isQueueTaskRunning:()=>state.running,readTaskRecord:()=>assert.fail('never read another project report')};
  t.after(registerStationQueue({handle(name,fn){handlers[name]=fn;}},{queue,mainWindow:()=>owner,appRoot:__dirname,ask,taskCenter}));
  const invoke=(verb,payload,senderFrame=frame)=>handlers['station-queue:'+verb]({sender,senderFrame},payload);
  const review=({revision}=queue.snapshot(),caller)=>invoke('reconcile',{detached:true,revision},caller);
  return {queue,state,taskId,granted,review,invoke,updates,prompts,current};
}

test('unpairing while running: anonymous release needs local owner confirmation, no previous identifiers',async t=>{
  const h=await setup(t);
  const first=await h.invoke('read');
  assert.equal(first.detachedCount,1);
  assert.deepEqual(first.jobs,[]);
  assert.equal(h.queue.claim(local).code,'RESOURCE_BUSY');
  assert.equal((await h.review(first,{})).ok,false);
  assert.equal((await h.invoke('reconcile',{detached:true,revision:first.revision,taskId:h.taskId})).ok,false);
  assert.equal(h.prompts.length,0);
  await h.review(first);
  assert.equal(h.prompts[0].defaultId,0);
  assert.equal(h.queue.claim(local).code,'RESOURCE_BUSY');
  h.state.answer=()=>({response:1});
  const released=await h.review(first);
  assert.equal(released.ok,true);
  assert.equal(released.detachedCount,0);
  const rendered=JSON.stringify([first,released,h.updates,h.prompts]);
  assert.doesNotMatch(rendered,/private-|COM_TEST_ONLY|runRef|binding|fence|fingerprint/);
  assert.ok(!rendered.includes(h.taskId));
  assert.equal(h.queue.snapshot().jobs[0].status,'stale');
  assert.equal(h.queue.claim(local).ok,true);
  assert.equal((await h.review(first)).ok,false);
});

test('never releases a live task or an approval that crossed authorization or snapshot changes',async t=>{
  const h=await setup(t);
  h.state.running=true;
  assert.equal((await h.review()).ok,false);
  assert.equal(h.prompts.length,0);
  h.state.running=false;
  h.state.answer=()=>{ h.state.running=true;return {response:1}; };
  assert.equal((await h.review()).ok,false);
  h.state.running=false;
  h.state.answer=()=>{ h.queue.setOnline(true,old);return {response:1}; };
  assert.equal((await h.review()).ok,false);
  assert.equal((await h.invoke('read')).detachedCount,0);
  h.queue.setOnline(true,h.current);
  h.state.answer=()=>{ h.queue.setDispatching(false);return {response:1}; };
  assert.equal((await h.review()).ok,false);
  assert.equal(h.queue.snapshot().jobs[0].status,'reconcile');
});

test('detached firmware writes remain protected even if their final outcome is unknown',async t=>{
  const h=await setup(t,'firmware');
  h.state.answer=()=>({response:1});
  assert.equal(h.granted.status,'protected');
  assert.equal((await h.invoke('read')).detachedCount,0);
  assert.equal((await h.review()).ok,false);
  assert.equal(h.queue.uncertain(h.taskId,h.granted.fence).ok,true);
  assert.equal((await h.invoke('read')).detachedCount,0);
  assert.equal((await h.review()).ok,false);
  assert.equal(h.prompts.length,0);
  assert.equal(h.queue.snapshot().jobs[0].status,'reconcile');
});
