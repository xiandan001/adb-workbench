const test = require('node:test');
const assert = require('node:assert/strict');
const create = options => require('../electron/lib/station-leases.cjs').createStationLeases(options);
const scope={organization:'tenant',project:'QA',stations:['A'],owner:'lab',role:'executor'};
const draft={organization:scope.organization,project:scope.project,stationId:'A',revision:1,scriptId:'s',approvedBy:scope.owner,runKey:'run1'};
const row = (id,extra={}) => ({taskId:id,stationId:'A',stationRevision:1,targetGeneration:'USB-a:4',resources:['port:COM6'],
  owner:'QA',reason:'sweep',priority:1,...extra});

test('multi-resource acquisition is atomic, queued jobs expose owner and FIFO position; cancellation keeps independent stations running',()=>{
  const q=create(), a=row('a',{resources:['port:COM6','device:B']});
  assert.equal(q.enqueue(a).status,'reserved');
  assert.equal(q.start(a.taskId,a).status,'running');
  const b=q.enqueue(row('b')), c=q.enqueue(row('c'));
  assert.equal(b.status,'queued');assert.equal(b.blockedBy,'QA');assert.equal(b.position,1);assert.equal(c.position,2);
  assert.equal(q.enqueue(row('d',{stationId:'B',resources:['port:COM9']})).status,'reserved');
  assert.equal(q.cancel('b').ok,true);
  assert.equal(q.complete('a',q.snapshot().jobs[0].fence,'completed').ok,true);
  assert.equal(q.snapshot().jobs.find(j=>j.taskId==='c').status,'reserved');
});

test('timestamps, priorities, revisions and reconnect generations are rechecked before consuming a reservation',()=>{
  let time=10;
  const q=create({now:()=>time});
  q.enqueue(row('future',{scheduledAt:100,priority:1}));q.enqueue(row('urgent',{scheduledAt:100,priority:4}));
  assert.equal(q.snapshot().jobs[1].status,'queued');
  time=100;q.tick();
  assert.equal(q.snapshot().jobs[1].status,'reserved');
  assert.equal(q.start('urgent',row('urgent',{targetGeneration:'USB-a:5'})).code,'STALE_BINDING');
  assert.equal(q.start('future',row('future',{stationRevision:2})).code,'STALE_BINDING');
});

test('replay, offline and restart never grant a second execution; uncertain writes require a fenced reconciliation',()=>{
  let state,time=50;
  const options={now:()=>time,ttl:100,persist:value=>state=structuredClone(value)};
  const q=create(options), plan=row('a',{shared:true,organization:scope.organization,project:scope.project});
  q.setOnline(true,scope);
  q.enqueue(plan);
  const grant=q.start('a',plan);assert.equal(grant.ok,true);
  assert.equal(q.start('a',plan).ok,false);
  q.setOnline(false);
  assert.equal(q.snapshot().jobs[0].status,'reconcile');
  q.setOnline(true,scope);
  assert.equal(q.enqueue(row('b')).status,'queued');
  const next=create({...options,initial:state});
  assert.equal(next.snapshot().online,false);
  next.setOnline(true,scope);
  assert.equal(next.start('a',plan).ok,false);
  assert.equal(next.reconcile('a',grant.fence+1,'completed').ok,false);
  assert.equal(next.reconcile('a',grant.fence,'completed').ok,true);
  assert.equal(next.complete('a',grant.fence,'failed').ok,false);
  assert.equal(next.enqueue(plan).status,'completed');
  const second=next.start('b',row('b'));assert.ok(second.fence>grant.fence);
  time+=101;next.tick();assert.equal(next.snapshot().jobs[1].status,'reconcile');
});

test('one station has a separate protected firmware lease; expiry, pause and loss of network never steal a write',()=>{
  let time=5;
  const q=create({now:()=>time,ttl:50});
  const first=row('flash1',{kind:'firmware',resources:['usb:1']});
  q.enqueue(first);const job=q.start('flash1',first);
  assert.equal(job.status,'protected');
  assert.equal(q.enqueue(row('flash2',{kind:'firmware',resources:['usb:2']})).status,'queued');
  time+=100;q.setOnline(false);q.setDispatching(false);q.tick();
  assert.equal(q.snapshot().jobs[0].status,'protected');
  assert.equal(q.cancel('flash1').ok,false);
  assert.equal(q.complete('flash1',job.fence,'completed').ok,true);
  assert.equal(q.snapshot().jobs[1].status,'queued');
});

test('CI draft requires real station preflight, deduplicates by project/run key, and is never an executable authorization',async()=>{
  const q=create({inspectDraft:async req=>req.revision===1?row('fixture'):null});
  q.setOnline(true,scope);
  const request=draft;
  const [a,b]=await Promise.all([q.queueDraft(request),q.queueDraft(request)]);
  assert.equal(a.status,'pending-approval');assert.equal(a.taskId,b.taskId);assert.equal(q.snapshot().jobs.length,1);
  assert.equal(q.start(a.taskId,row(a.taskId)).ok,false);
  assert.equal((await q.queueDraft({...request,revision:2,runKey:'bad'})).ok,false);
});

test('changing organization, project, station grant or executor revokes old shared approvals and queued reservations',async()=>{
  const plan=row('fixture',{scriptId:'s'});
  for(const next of [{...scope,organization:'other'},{...scope,project:'other'},{...scope,stations:['B']},
    {...scope,role:'viewer'},{...scope,role:undefined},{...scope,owner:'other'}]) {
    const q=create({inspectDraft:async()=>plan});
    q.setOnline(true,scope);
    const job=await q.queueDraft(draft);
    assert.equal(q.approve(job.taskId).status,'reserved');
    q.setOnline(true,next);
    assert.equal(q.start(job.taskId,plan).ok,false);
    assert.equal(q.approve(job.taskId).ok,false);
    assert.equal(q.cancel(job.taskId).ok,false);
    assert.equal((await q.queueDraft(draft)).ok,false);
    q.setOnline(true,scope);
    assert.equal(q.start(job.taskId,plan).ok,false,'reconnection must not reuse old approval');
    assert.equal(q.approve(job.taskId).status,'reserved');
  }
});

test('an IPC approval cannot cross a revoke and local snapshots and pushes hide other project jobs',async t=>{
  const { registerStationQueue } = require('../electron/lib/station-queue-ipc.cjs');
  const { pathToFileURL } = require('node:url');
  const frame={url:pathToFileURL(require('node:path').join(__dirname,'dist/index.html')).href};
  const updates=[];
  const sender={mainFrame:frame,isDestroyed:()=>false,send:(_,data)=>updates.push(data)};
  const owner={webContents:sender,isDestroyed:()=>false};
  const handlers={};
  const invoke=(verb,args={})=>handlers['station-queue:'+verb]({sender,senderFrame:frame},args);
  const plan=row('fixture',{scriptId:'s'});
  const q=create({inspectDraft:async()=>plan});
  q.setOnline(true,scope);
  const {taskId}=await q.queueDraft(draft);
  let resolve;
  const taskCenter={inspectQueueDraft:()=>new Promise(done=>{resolve=done;})};
  t.after(registerStationQueue({handle(name,fn){handlers[name]=fn;}},{queue:q,mainWindow:()=>owner,taskCenter,appRoot:__dirname}));
  assert.equal((await invoke('read')).jobs.length,1);
  const old=invoke('approve',{taskId});
  q.setOnline(true,{...scope,project:'other'});
  assert.equal(updates.at(-1).jobs.length,0);
  assert.equal((await invoke('read')).jobs.length,0);
  assert.equal((await invoke('cancel',{taskId})).ok,false);
  q.setOnline(true,scope);
  resolve(plan);
  assert.equal((await old).ok,false);
  assert.equal((await invoke('read')).jobs[0].status,'pending-approval');
});

test('an in-flight preflight cannot enqueue after revoke and reacquire; another tenant may reuse build IDs safely',async()=>{
  let release;
  const q=create({inspectDraft:()=>new Promise(resolve=>{release=resolve;})});
  q.setOnline(true,scope);
  const pending=q.queueDraft(draft);
  q.setOnline(false);q.setOnline(true,scope);release(row('fixture'));
  assert.equal((await pending).ok,false);
  assert.equal(q.snapshot().jobs.length,0);
  const first=q.queueDraft(draft);
  q.setOnline(true,{...scope});
  release(row('fixture'));
  const old=await first;
  assert.equal(old.ok,true,'another valid heartbeat must not invalidate an ongoing preflight');
  q.setOnline(true,{...scope,organization:'other'});
  const second=q.queueDraft({...draft,organization:'other'});
  release(row('fixture'));
  assert.notEqual((await second).taskId,old.taskId);
});

test('only explicitly exclusive offline plans can start and expired acknowledgements cannot overwrite reconciliation',()=>{
  let time=10;
  const q=create({now:()=>time,ttl:100});
  q.setOnline(false);
  assert.equal(q.enqueue(row('offline')).status,'queued');
  assert.equal(q.enqueue(row('shared',{shared:true,allowOffline:true,exclusive:true})).code,'STATION_FORBIDDEN');
  const own=row('local',{allowOffline:true,exclusive:true});
  assert.equal(q.enqueue(own).status,'reserved');
  const grant=q.start('local',own);
  time+=101;
  assert.equal(q.complete('local',grant.fence,'completed').ok,false);
  assert.equal(q.snapshot().jobs.at(-1).status,'reconcile');
  assert.equal(q.reconcile('local',grant.fence,'failed').ok,true);
  assert.equal(q.complete('local',grant.fence,'completed').ok,false);
});

test('a persistence failure rolls back the fence and cannot expose a grant; corrupt duplicate rows are rejected',()=>{
  const q=create({persist:()=>{throw Error('disk full');}});
  assert.equal(q.claim(row('a')).ok,false);
  assert.deepEqual(q.snapshot().jobs,[]);
  const other=create();other.enqueue(row('a'));
  const state=other.snapshot();state.jobs.push(state.jobs[0]);
  assert.throws(()=>create({initial:state}),/QUEUE_CORRUPT/);
});

test('task admission uses one claim for the board, capture device, endpoint, COM and device, and local bypass is rejected',()=>{
  const {taskPlan,createTaskAdmission}=require('../electron/lib/station-admission.cjs');
  const q=create(), gate=createTaskAdmission(q);
  const args={taskId:'test',script:{id:'s'},connection:{path:'COM6',sessionId:'s1'},check:{fingerprint:'test',
    deviceGenerations:[['serial',4]],station:{id:'A',revision:1,captureId:'camera',board:{digest:'abc'}},ipTarget:{host:'192.0.2.4',port:5510}}};
  const plan=taskPlan(args);
  assert.equal(plan.resources.length,5);
  assert.equal(gate.admit(plan).ok,true);
  for (const resource of plan.resources) {
    const trial=row('b',{stationId:'local',resources:[resource]});
    assert.equal(gate.admit(trial).ok,false);
  }
  gate.finish('test','success');
  assert.equal(gate.admit(row('b',{stationId:'local'})).ok,true);
});

test('independent firmware coordinators cannot bypass the station write claim, even for another platform',()=>{
  const {firmwareClaim}=require('../electron/lib/station-admission.cjs');
  const q=create(), first=firmwareClaim(q,'station'), second=firmwareClaim(q,'station');
  const finish=first({id:'a',platform:'rk'});
  assert.equal(second({id:'b',platform:'mtk'}),null);
  finish('failed',true);
  assert.equal(second({id:'c',platform:'mtk'}),null);
  const row=q.snapshot().jobs[0];
  assert.equal(row.status,'reconcile');assert.equal(q.reconcile(row.taskId,row.fence,'failed').ok,true);
  assert.equal(typeof second({id:'d',platform:'mtk'}),'function');
});

test('only the same unresolved local desktop firmware claim can be reconciled once', () => {
  const {firmwareClaim}=require('../electron/lib/station-admission.cjs');
  const q=create(), claim=firmwareClaim(q);
  const finish=claim({id:'a',platform:'mtk'});
  assert.equal(claim.pending(),null);
  finish('failed',true);
  const pending=claim.pending();
  assert.equal(pending.platform,'MTK');
  assert.equal(q.snapshot().jobs[0].status,'reconcile');
  assert.equal(pending.release(),true);
  assert.equal(claim.pending(),null);
  claim({id:'b',platform:'rk'})('failed',true);
  assert.equal(pending.release(),false);
  assert.equal(q.snapshot().jobs.at(-1).status,'reconcile');
  const state=q.snapshot();
  for(const change of [{kind:'task'},{shared:true},{owner:'Other'},{targetGeneration:'c'},{resources:['flash:local','port:COM1']}]) {
    const copy=structuredClone(state);
    Object.assign(copy.jobs.at(-1),change);
    assert.equal(firmwareClaim(create({initial:copy})).pending(),null);
  }
});

test('loss of a shared lease halts future steps exactly once and cannot silently release the holder',()=>{
  const {createTaskAdmission}=require('../electron/lib/station-admission.cjs');
  const q=create(), stops=[], gate=createTaskAdmission(q,id=>stops.push(id));
  const plan=row('shared',{shared:true,organization:scope.organization,project:scope.project});
  q.setOnline(true,scope);
  assert.equal(gate.admit(plan).ok,true);
  assert.equal(gate.current('shared'),true);
  q.setOnline(false);q.setOnline(true);q.setOnline(false);
  assert.deepEqual(stops,['shared']);
  assert.equal(gate.current('shared'),false);
  assert.equal(gate.finish('shared','success').ok,false);
  assert.equal(q.snapshot().jobs[0].status,'reconcile');
  gate.dispose();
});
