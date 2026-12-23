const test = require('node:test'), assert = require('node:assert/strict');
const {fixture} = require('./helpers/mcp-scoped-fixture.cjs');
const questions = require('./fixtures/mcp-review-questions.json');
const panel = require('../electron/lib/mcp-protocol-panel.cjs');

async function setup(t) {
  const state = {selectedId:'', live:true, version:0, code:'410', noPanel:false, noPackage:false};
  const runs = ['task-100-1','task-100-2'].map(id=>({id,status:'failed',mode:'stress',targets:[{targetIndex:0,label:'secret-host'}],
    summary:{failedRounds:9,totalRounds:100},failures:Array.from({length:9},(_,i)=>({stepId:'s1',targetIndex:0,round:37+i,status:'failed'})),
    transactions:Array.from({length:9},(_,i)=>({stepId:'s1',targetIndex:0,medium:'rs232',commandId:'power',round:37+i,status:i===8?'timeout':'pass',caseStatus:'fail',
      role:'readback',expected:'20',actual:i===8?null:String(410+i),tx:'AA01',ack:'AB02',rx:i===8?null:'FF02'})),
    support:async()=>({ logs:['error at step','error at step'],screenshots:[{stepIndex:2,round:37}] }),isCurrent:()=>state.live}));
  const snapshots = ['file','realtime'].map(source=>({source,identity:'fixture',entries:Array.from({length:160},(_,index)=>({
    source,level:'E',tag:'Test',pid:10,id:source+'-'+index,deviceId:'secret-host',raw:'connect failed #'+(410+index%8)+' password=fixtureSECRET ptr=0x'+(0xf0000000+index).toString(16)}))}));
  const readPanel=()=>state.noPanel?null:{sessionId:'desktop',rows:[{transaction:{id:11,commandId:'power',status:'matched',writeState:'written',protocol:'tcl',
    replyCheck:{status:'fail',kind:'range',min:1,max:30,actualValue:Number(state.code)}},tx:{id:31,hex:'AA01'},ack:{id:32,hex:'AB02'},rx:{id:33,hex:'FF02'}}]};
  const evidence = require('../electron/lib/mcp-evidence-review.cjs');
  const events = Array.from({length:8},(_,i)=>({eventRef:'event-'+i,round:37+i,kind:'failure',source:'serial',anomaly:true,offsetMs:100+i,linkedSources:1,label:'readback failed',timing:'host-relative'}));
  const f = await fixture(t,{
    './task-center.cjs':{listAgentCandidates:()=>({selectedId:state.selectedId,items:runs.map(({id,status})=>({id,status}))}),loadAgentRunReview:id=>runs.find(r=>r.id===id)},
    './log-analyzer.cjs':{getLogStore:()=>Object.fromEntries(snapshots.map(s=>[s.source,s.entries])),getLogcatProc:()=>null,getCurrentLogSource:()=>null,
      getAnalysisSnapshots:()=>snapshots.map(s=>({...s,identity:String(state.version)}))},
    './mcp-protocol-panel.cjs':{...panel,call:(name,args)=>panel.call(name,args,readPanel)},
    './mcp-evidence-review.cjs':{...evidence,isCurrent:()=>!state.noPackage,call:async(name,args)=>{
      if(state.noPackage) return {ok:false,code:'EVIDENCE_NO_OPEN_PACKAGE'};
      if(name==='evidence_timeline') return {ok:true,packageRef:'package-a',events,firstAnomalyRef:events[0].eventRef};
      const event=events.find(e=>e.eventRef===args.eventRef);
      return {ok:true,packageRef:'package-a',event,sources:[{member:'event.log',lines:[{line:event.round,text:'log code #'+(373+event.round)}]}]};
    }},
  });
  await f.start();
  const sids = {};
  async function call(name,args,scope='review') {
    sids[scope] ||= (await f.post('initialize',{},scope)).sid;
    const response = await f.post('tools/call',{name,arguments:args},scope,sids[scope]);
    assert.ok(response.result,JSON.stringify(response.error));
    return JSON.parse(response.result.content[0].text);
  }
  return {f,state,call,ask:args=>call('workbench_review',args)};
}

test('AC-14-1/2: explicit saved run, scoped evidence, ambiguity, ACK-only and expiration never change target',async t=>{
  const {f,state,ask,call}=await setup(t);
  const ambiguous=await ask({area:'run',round:37});
  assert.equal(ambiguous.outcome,'clarify');assert.equal(ambiguous.candidates.length,2);
  assert.ok(!JSON.stringify(ambiguous).includes('secret-host'));
  state.selectedId='task-100-2';
  const selected=await ask({area:'run',round:37});
  assert.equal(selected.runId,'task-100-2');
  const explicit=await ask({taskId:'task-100-1',round:37});
  assert.equal(explicit.runId,'task-100-1');
  assert.deepEqual([explicit.round,explicit.transactions[0].expected,explicit.transactions[0].actual],[37,'20','410']);
  assert.equal(explicit.transactions[0].reasonCode,'READBACK_VALUE_MISMATCH');
  assert.equal(explicit.logs.length,1);
  assert.equal(explicit.screenshots.length,1);
  const ref={reviewRef:explicit.reviewRef,evidenceRef:explicit.transactions[0].evidenceRef};
  assert.equal((await call('evidence_context',ref)).rx,'FF02');
  assert.equal((await ask(ref)).runId,'task-100-1');
  assert.equal((await ask({...ref,taskId:'task-100-2'})).ok,false);
  const ack=await ask({taskId:'task-100-1',round:45});
  assert.equal(ack.transactions[0].ack,'AB02');assert.equal(ack.transactions[0].rx,null);
  assert.ok(ack.missing.includes('final_rx'));
  const log=await ask({area:'logs',source:'file',query:'#410'});
  assert.equal(log.groups[0].count,20);
  assert.ok(!JSON.stringify(log).includes('fixtureSECRET'));
  assert.ok((await ask({logRef:log.groups[0].logRef})).ok);
  state.version++;
  assert.equal((await ask({logRef:log.groups[0].logRef})).ok,false);
  state.live=false;
  assert.equal((await ask(ref)).ok,false);
  assert.equal((await ask({path:'/private'})).ok,false);
  assert.equal(f.actions(),0);
});

test('AC-14-1: retain only target-and-round matched errors and resolvable PNG coordinates; never embed file bytes or accept a client path',async t=>{
  const path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
  const {readAgentRoundSupport}=require('../electron/lib/mcp-run-context.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'run-context-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const png=path.join(root,'proof.png');
  await fs.writeFile(png,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0s0AAAAASUVORK5CYII=','base64'));
  const steps=[{id:'error',type:'assertText',status:'failed',index:0,roundIndex:37,error:'failed device-secret'},
    {id:'screen',type:'screenshot',index:1,roundIndex:37,artifact:png}];
  const task={id:'task-555-1',mode:'stress',artifactDir:root,deviceRuns:[{deviceId:'device-secret',steps}],
    logs:[{deviceId:'device-secret',roundIndex:38,message:'error of another round'},{deviceId:'B',roundIndex:37,message:'error of another device'}]};
  const archive={round:async()=>[{targetIndex:0,index:37,steps}]};
  const result=await readAgentRoundSupport(task,archive,37,0);
  assert.deepEqual(result.screenshots,[{targetIndex:0,round:37,stepIndex:1}]);
  assert.doesNotMatch(JSON.stringify(result),/iVBOR|another|proof.png|device-secret/);
  steps.push({id:'other',type:'screenshot',index:2,roundIndex:37,artifact:png});
  assert.deepEqual((await readAgentRoundSupport(task,archive,37,0)).screenshots,[]);
});

test('AC-14-3: limit large stored evidence, reject ambiguous sources and invalid cross-session references',async t=>{
  const {f,ask}=await setup(t);
  const first=await ask({area:'run',taskId:'task-100-1',round:37});
  const other=(await f.post('initialize',{},'review')).sid;
  const invalid=(await f.post('tools/call',{name:'workbench_review',arguments:{reviewRef:first.reviewRef}},'review',other)).result;
  assert.equal(invalid.structuredContent.ok,false);
  assert.equal((await ask({area:'run',medium:'rs232'})).ok,false);
  assert.equal((await ask({area:'logs',source:'file',query:'wrong',logRef:'no-ref'})).ok,false);
  const {createWorkbenchReview}=require('../electron/lib/mcp-workbench-review.cjs');
  const wide=createWorkbenchReview({panel:{call:async()=>({ok:true,transactions:[{tx:'AA'.repeat(8000),rx:'FF'.repeat(8000),expected:'20',actual:'12'}]})}});
  assert.deepEqual(wide.tools[0].inputSchema.properties.source.enum,['file','realtime']);
  for(const source of ['simulated','file','realtime']) {
    const rejected=await wide.call('workbench_review',{area:'panel',medium:'rs232',source});
    assert.equal(rejected.code,'REVIEW_INVALID_ARGUMENT');
  }
  const reply=await wide.call('workbench_review',{area:'panel',medium:'rs232'});
  assert.equal(reply.truncated,true);
  assert.ok(Buffer.byteLength(JSON.stringify(reply))<8192);
  assert.equal(f.actions(),0);
});

test('AC-14-3: M5 40 fixed questions x 3, JSON body UTF-8 input estimate, same localhost transport, no external model',async t=>{
  const {f,state,ask,call}=await setup(t);
  assert.equal(questions.length,40);
  const tokens = value => Math.ceil(Buffer.byteLength(JSON.stringify(value))/3);
  const median = rows => {const sorted=[...rows].sort((a,b)=>a-b);return (sorted[sorted.length/2-1]+sorted[sorted.length/2])/2;};
  for(let round=1;round<=3;round++){
    const before=[],after=[];let answers=0,gaps=0,totalCalls=0;
    for (const [i,{q,args,expect}] of questions.entries()){
      state.code=expect;state.noPanel=i===33;state.noPackage=i===37;
      const calls=[];
      const old=async(name,input)=>{
        const result=await call(name,input,'full');calls.push({name,input,result});return result;
      };
      if(args.area==='panel' && args.medium) await old('protocol_panel_review',{medium:args.medium});
      if(args.area==='run' && args.taskId){
        const run=await old('test_run_review',{taskId:args.taskId,round:args.round});
        const tx=run.failures[0].transactionRefs[0];
        await old('protocol_transaction_review',{reviewRef:run.reviewRef,transactionRef:tx});
      }
      if(args.area==='evidence'){
        const timeline=await old('evidence_timeline',{});
        const event=timeline.events?.find(row=>row.round===args.round);
        if(event)await old('evidence_event_context',{packageRef:timeline.packageRef,eventRef:event.eventRef});
      }
      if(args.area==='logs' && args.source){
        const opts={source:args.source,filter:{text:args.query}};
        const stats=await old('log_stats',opts);
        if(stats.total)await old('log_filter',{...opts,limit:20});
      }
      const response=await ask(args);
      assert.ok(Buffer.byteLength(JSON.stringify(response))<=8192);
      if(expect){
        const value=args.area==='panel'||args.area==='run'?response.transactions?.[0]?.actual:args.area==='logs'?response.groups?.[0]?.first:response.excerpts?.[0]?.text;
        assert.ok(String(value).includes(expect),JSON.stringify({q,response}));
        assert.equal(response.outcome,'reviewed');answers++;
      } else {assert.ok(['clarify','incomplete'].includes(response.outcome),JSON.stringify({q,response}));gaps++;}
      totalCalls+=calls.length;
      before.push(tokens({q,calls}));after.push(tokens({q,calls:[{name:'workbench_review',input:args,result:response}]}));
      if(round===1)t.diagnostic(JSON.stringify({i:i+1,before:calls.map(c=>c.name),after:['workbench_review'],outcome:response.outcome,input:[before.at(-1),after.at(-1)]}));
    }
    const savings=1-median(after)/median(before);
    t.diagnostic(JSON.stringify({round,answers,gaps,totalCalls,afterCalls:40,before:median(before),after:median(after),savings,actions:f.actions()}));
    assert.equal(answers,32);assert.equal(gaps,8);assert.equal(f.actions(),0);
    assert.ok(savings>=0.30);
  }
});
