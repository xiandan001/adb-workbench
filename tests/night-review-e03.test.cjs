const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events'), {randomUUID}=require('node:crypto');
const {createRing}=require('../electron/lib/flight-recorder.cjs');
const {recordRound}=require('../electron/lib/flight-service.cjs');
const {playback,buildPackage}=require('../electron/lib/unified-playback.cjs');
const {registerEvidenceReview,getActiveEvidenceReview}=require('../electron/lib/evidence-review.cjs');
const {exportArtifact}=require('../electron/lib/artifact-export.cjs');
const {createSharedAiReview}=require('../electron/lib/shared-ai-review.cjs');
const {fixture}=require('./helpers/mcp-scoped-fixture.cjs');
const {evidenceIssues}=require('../electron/lib/comparable-baseline.mjs');
const {decide}=require('../electron/lib/quality-trends.cjs');

test('E03 offline: archived ACK without final data on minute 31/round 37, frozen trace, ZIP, shared first log, one MCP read, no device operations',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'e03-flight-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=31*60000;
  const root=path.join(dir,'ring'),at=ms=>{now=31*60000+ms;};
  const ring=await createRing({root,clock:()=>now,wall:()=>1e12+now,owner:'fixture'});
  // Legacy synthetic records must remain distinguishable from hardware evidence.
  const first={simulated:true,commandId:'tcl-012',protocol:'tcl',status:'final-timeout',
    tx:'AA0676001642',ack:'AB050ADF4E',rx:null,elapsedMs:5001};
  for(let i=-33;i<=15;i++){
    at(i*1000);
    ring.push({source:'metric',cpu:20});
    if(i===-1||i===1)ring.push({source:'log',text:'E Net: dropped timeout ptr=0x'+(i===1?'fff12345':'fff12346')+' password=fixtureSECRET'});
    if(i===0)recordRound(ring,{index:37,targetIndex:0,status:'failed',deviceId:'A',steps:[
      {id:'poll',type:'rs232Query',status:'failed',label:'read',error:'timeout'}],
      transactions:[{...first,medium:'rs232',stepId:'poll'}]},'task-037-1',true,'A',true);
    await ring.flush();
  }
  const clip=ring.state().clips[0];
  assert.deepEqual([clip.kind,clip.beforeMs,clip.afterMs,clip.round],['rs232-timeout',30000,15000,37]);
  const recovered=await createRing({root}),data=await recovered.read(clip.id),timeline=playback(data);
  const tx=timeline.events.find(row=>row.source==='protocol');
  assert.equal(tx.offsetMs,30000);assert.equal(tx.tx.ack,first.ack);assert.equal(tx.tx.rx,null);
  assert.ok(timeline.missing.includes('screen'));
  const logs=timeline.events.filter(row=>row.source==='log').map(row=>({id:row.proofRef,source:'file',raw:row.text,tag:'Net',level:'E'}));
  const {createLogViewIndex}=await import('../src/shared/logWorkbenchModel.js');
  const index=createLogViewIndex();index.sync({reset:true,upsertRows:logs});const {issues}=index.query();
  assert.equal(issues[0].count,2);assert.equal(issues[0].representativeId,logs[0].id);
  const shared=createSharedAiReview({source:key=>key===clip.id?logs:[],model:()=>null});
  const analysisId=randomUUID();
  shared.log({id:analysisId,sourceIdentity:clip.id,refs:[{id:logs[0].id,ref:'L1'}]},'Offline fixture [L1]',null);
  assert.equal((await shared.open({id:analysisId})).evidence.rowId,logs[0].id);
  const store=path.join(dir,'export'),file=path.join(dir,'flight.zip');await fs.mkdir(store);
  for (const [name,bytes] of buildPackage(data))await fs.writeFile(path.join(store,name),bytes);
  await exportArtifact({type:'flight',rootPath:store,title:'e03'},file);
  const handlers=new Map(),sender=new EventEmitter(),frame={};sender.mainFrame=frame;
  const owner={webContents:sender,isDestroyed:()=>false};
  registerEvidenceReview({handle:(name,fn)=>handlers.set(name,fn)},{getMainWindow:()=>owner,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[file]})}});
  t.after(()=>sender.emit('destroyed'));
  const opened=await handlers.get('artifacts:openEvidencePackage')({sender,senderFrame:frame});
  assert.equal(opened.ok,true,opened.error);
  const source=getActiveEvidenceReview(),event=source.metadata.timeline.events.find(row=>row.proofRef===tx.proofRef);
  assert.ok(event);
  const raw=await source.readEventSource(event,event.references[0]);
  assert.ok(raw.text.includes('tcl-012'));
  const mcp=await fixture(t);await mcp.start();
  const sid=(await mcp.post('initialize',{},'review')).sid;
  const reply=(await mcp.post('tools/call',{name:'workbench_review',arguments:{area:'evidence',round:37}},'review',sid)).result.structuredContent;
  t.diagnostic(JSON.stringify({clip:[clip.beforeMs,clip.afterMs],proofRef:tx.proofRef,analysisId,reply,actions:mcp.actions()}));
  assert.equal(reply.outcome,'incomplete');
  assert.equal(reply.event.proofRef,tx.proofRef);
  assert.equal(reply.event.simulated,true);
  assert.equal(reply.event.protocol.commandId,first.commandId);
  assert.equal(reply.event.protocol.ack,first.ack);
  assert.equal(reply.event.protocol.rx,null);
  assert.ok(reply.missing.includes('final_rx'));
  assert.doesNotMatch(JSON.stringify(reply),/fixtureSECRET|[A-Za-z]:\\/);
  assert.equal(mcp.actions(),0);
  const issuesAfter=evidenceIssues({simulated:true,stressSummary:{evidence:{version:1,rows:1,byTarget:[1],issues:[]}},comparisonContext:{version:1}});
  assert.ok(issuesAfter.some(value=>value.includes('模拟')));
  assert.equal(decide({success:1,actual:1,failed:0,cancelled:0,uncovered:0,issues:issuesAfter},
    {revision:1,minSamples:1,minRate:99}).decision,'review');
});
