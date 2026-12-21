'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createReproductionStore } = require('../electron/lib/reproduction-store.cjs');
const { createHandoffBroker } = require('../electron/lib/ai-analysis-handoff.cjs');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { computeWorkspaceJob } = require('../electron/lib/ai-workspace-compute.cjs');
const { analysisInput } = require('../electron/lib/reproduction-analysis.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'awb-issue-ai-'));
  const store = createReproductionStore(path.join(root, 'sessions'));
  const service = { store, load: store.load };
  const owner = { isDestroyed: () => false };
  const published = [];
  const broker = createHandoffBroker({
    getOwner: () => owner, publish: (_, data) => published.push(data), basket: { append: assert.fail },
    freeze: args => computeWorkspaceJob('freeze', args),
    freezeCarrier: value => computeWorkspaceJob('freeze-preview', { value }),
  });
  async function capture(text, title, retestOf) {
    const id = randomUUID();
    const session = { schemaVersion: 1, id, title, deviceId: 'test-device', status: 'completed',
      startedAt: Date.now(), endedAt: Date.now(), markers: [], warnings: [], ...(retestOf && { retestOf }),
      files: [{ name: 'device.log', label: 'Log', bytes: Buffer.byteLength(text), truncated: false }] };
    await store.create(session);
    await fs.writeFile(await store.filePath(id, 'device.log'), text, { flag:'wx' });
    return { id, kind: 'reproduction', title };
  }
  const payload = { title: 'Test issue', observed: 'test-observation', next: 'next-check' };
  const caseId = randomUUID();
  const workspace = createAiWorkspaceService({
    resolveHandoff: broker.resolveForWorkspace,
    evidence: { collect: assert.fail }, client: assert.fail,
    linkedSources: { service, trace: async () => ({ scene: 'jank', summary: { eventCount: 123, anomalyCounts: { frame: 4 } } }),
      task: async () => ({ text: 'task-summary' }) },
    history: { summary: async id => ({ question: 'earlier-question', result: { summary: 'report-' + id } }) },
    casebook: { summary: async () => ({ question: 'case-question', result: { summary: 'validated-case' } }) },
  });
  t.after(async () => {
    workspace.dispose();
    broker.cleanup();
    await fs.rm(root, { recursive: true, force: true });
  });
  const stage = async links => {
    const { handoffId } = await broker.createInternal(await analysisInput(service, { links, issue:payload }));
    assert.equal(published.at(-1).handoffId, handoffId);
    return broker.get(handoffId);
  };
  const collect = (meta, values = {}) => workspace.call('collect', {
    caseId, question: meta.question, mode: 'analysis', handoffId: meta.handoffId, ...values
  });
  return { stage, collect, capture, service, broker, workspace, caseId };
}

test('linked issue preselects the retest and its own baseline; unavailable items are disclosed, never substituted', async t => {
  const h = await fixture(t);
  const baseline = await h.capture('before-crash', 'Before');
  const other = await h.capture('DO_NOT_INCLUDE', 'Other');
  const current = await h.capture('after-crash', 'After', baseline.id);
  const meta = await h.stage([current, other, baseline, { kind:'artifact', id:'unknown', title:'Package' }]);
  assert.equal(meta.basketItem, undefined);
  assert.deepEqual(meta.materials.map(x => x.selected), [true, true, false, false]);
  assert.match(meta.materials[0].label, /After/);
  assert.match(meta.materials[1].label, /Before/);
  assert.ok(meta.materials[3].reason);
  assert.doesNotMatch(JSON.stringify(meta), /before-crash|after-crash|DO_NOT_INCLUDE/);
  const reply = await h.collect(meta);
  assert.equal(reply.ok, true, reply.error);
  const contents = reply.preview.entries.map(row=>row.text).join('\n');
  assert.match(contents, /before-crash/);
  assert.match(contents, /after-crash/);
  assert.match(contents, /test-observation/);
  assert.doesNotMatch(contents, /DO_NOT_INCLUDE/);
  const adjusted = await h.collect(meta, { materialIndexes:[2] });
  assert.equal(adjusted.ok, true, adjusted.error);
  assert.match(JSON.stringify(adjusted.preview), /DO_NOT_INCLUDE/);
  assert.doesNotMatch(JSON.stringify(adjusted.preview), /after-crash|before-crash/);
  for (const invalid of [[0, 0], [0, 99], [3], ['0'], [], null]) {
    assert.equal((await h.collect(meta,{materialIndexes:invalid})).ok, false);
  }
});

test('trace, history, verified cases and task links work without a reproduction or private raw reports', async t=>{
  const h=await fixture(t);
  const links=['trace','history','casebook','task'].map(kind=>({kind,id:randomUUID(),title:kind}));
  const meta=await h.stage(links);
  assert.equal(meta.materials.filter(row=>row.selected).length,4);
  const preview=await h.collect(meta);
  assert.equal(preview.ok,true,preview.error);
  const text=preview.preview.entries.map(row=>row.text).join('\n');
  assert.match(text,/eventCount.*123/);
  assert.ok(text.includes('report-'+links[1].id));
  assert.match(text,/validated-case/);
  assert.match(text,/task-summary/);
});

test('if a selected capture disappears, collection fails until explicitly removed or restored',async t=>{
  const h=await fixture(t);
  const before=await h.capture('first','First');
  const after=await h.capture('second','Second',before.id);
  const meta=await h.stage([after,before]);
  const file=await h.service.store.filePath(before.id,'device.log',true);
  await fs.unlink(file);
  const missing=await h.collect(meta);
  assert.equal(missing.ok,false);
  assert.doesNotMatch(missing.error,/\.log|awb-issue-ai/);
  assert.equal((await h.collect(meta,{materialIndexes:[0]})).ok,true);
  await fs.writeFile(file,'first',{flag:'wx'});
  assert.equal((await h.collect(meta)).ok,true);
});

test('stored traces and history summaries can be read by ID without sending historical raw evidence',async t=>{
  const { createTraceIpc }=require('../electron/lib/performance-trace-ipc.cjs');
  const { createWorkerReportStore, cleanupWorkspaceProcessor }=require('../electron/lib/ai-workspace-processor.cjs');
  const { freezeEntry }=require('../electron/lib/ai-workspace-evidence.cjs');
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'awb-issue-store-'));
  const service=createTraceIpc({ app:{getPath:()=>root},ctx:{},runAdb:assert.fail,resolveDeviceRef:assert.fail });
  t.after(async()=>{
    await service.cleanup();
    await cleanupWorkspaceProcessor();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  const dir=path.join(root,'performance-monitor','deep-traces');
  await fs.mkdir(dir,{recursive:true});
  const id=randomUUID();
  await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,schemaVersion:1,scene:'ui',startedAt:100,
    status:'completed',summary:{events:[],eventCount:80}}),{flag:'wx'});
  assert.equal((await service.summary(id)).summary.eventCount,80);
  await assert.rejects(service.summary('../escape'));
  const history=createWorkerReportStore({directory:path.join(root,'reports')});
  const entry=freezeEntry({kind:'text',label:'Source',text:'PRIVATE_EVIDENCE'},0,1000);
  const item=await history.save({id:randomUUID(),kind:'analysis',createdAt:new Date(1000).toISOString(),
    preview:{id:randomUUID(),question:'original',entries:[entry]},
    result:{summary:'EARLIER_RESULT',findings:[],hypotheses:[],nextSteps:[],limitations:[]},usage:null},'Test report');
  const result=await history.summary(item.id);
  assert.equal(result.result.summary,'EARLIER_RESULT');
  assert.equal(result.question,'original');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_EVIDENCE/);
});


test('full reproduction logs keep original line references, redact before preview and can resume after cancellation',async t=>{
  const { runWorkspaceJob, cleanupWorkspaceProcessor, createWorkerCheckpoints } = require('../electron/lib/ai-workspace-processor.cjs');
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'awb-repro-full-'));
  const previous=process.env.VEYLO_AI_TEST_MATERIALS;
  process.env.VEYLO_AI_TEST_MATERIALS=root;
  let workspace;
  t.after(async()=>{
    workspace?.dispose();
    await cleanupWorkspaceProcessor();
    if(previous===undefined)delete process.env.VEYLO_AI_TEST_MATERIALS;
    else process.env.VEYLO_AI_TEST_MATERIALS=previous;
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  const h=await fixture(t);
  const n=22000;
  const row=i=>i===1?'HEAD':i===n?'END':i===n/2?'MIDDLE':i===3?'-----BEGIN PRIVATE KEY-----'
    :i===4?'PRIVATE_QA_SECRET':i===5?'-----END PRIVATE KEY-----':('日志行 '+i+' '+'.'.repeat(1024));
  const link=await h.capture(Array.from({length:n},(_,i)=>row(i+1)).join('\r\n'),'Large');
  const { handoffId }=await h.broker.createInternal(await analysisInput(h.service,{id:link.id}));
  const grants=[],sent=[],errors=[];
  let interrupt=true;
  function open(){
    const checkpoints=createWorkerCheckpoints({directory:path.join(root,'ai-analysis-resume'),safeStorage:{
      isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v,'hex'),decryptString:v=>v.toString('hex')
    }});
    workspace=createAiWorkspaceService({
      resolveHandoff:h.broker.resolveForWorkspace,
      processor:runWorkspaceJob,linkedSources:{service:h.service},checkpoints,
      client:assert.fail,membership:async()=>({activated:true,scope:'vip'}),
      withAnalysis:({onApproved},run)=>{grants.push(1);onApproved();return run();},
      batchClient:async(requests,{onAnswer})=>{
        const replies=[];
        for(const [index,request] of requests.entries()){
          if(interrupt&&sent.length>=2){
            await workspace.call('cancel',{caseId});
            return requests.map(()=>({ok:false,code:'cancelled'}));
          }
          if(request.userContent.includes('PRIVATE_QA_SECRET'))errors.push('leaked');
          const data=JSON.parse(request.userContent);
          for(const entry of data.evidence||[]){
            if(entry.source!=='log')continue;
            for(const item of entry.text.split('\n')){
              const pos=sent.length+1;
              const expected=pos>=3&&pos<=5?'[REDACTED]':row(pos);
              if(item!=='[L'+pos+'] '+expected)errors.push(pos);
              sent.push(pos);
            }
          }
          const answer={ok:true,text:JSON.stringify({summary:'Check',findings:[],hypotheses:[],nextSteps:[],limitations:[]})};
          await onAnswer(index,answer);replies.push(answer);
        }
        return replies;
      }
    });
  }
  const caseId=randomUUID(),request={caseId,question:'Check',mode:'analysis',handoffId};
  open();
  const tail=await workspace.call('collect',{...request,materialScope:'recent'});
  assert.ok(tail.ok,tail.error);
  const excerpt=tail.preview.entries.find(row=>row.source==='log');
  assert.equal(excerpt.originalLineCount,n);
  assert.equal(excerpt.selectedLineCount,n);
  assert.equal(excerpt.truncated,true);
  assert.match(tail.preview.handoff.title,/500\/22000/);
  const full=await workspace.call('collect',request);
  assert.ok(full.ok,full.error);
  assert.match(full.preview.handoff.title,/22000\/22000/);
  assert.ok(full.materialBudget.batched.bytes>20*1024**2);
  const log=full.preview.entries.find(row=>row.source==='log');
  assert.equal(log.truncated,false);
  assert.ok(Buffer.byteLength(JSON.stringify(full.preview))<128*1024);
  for(const line of [1,n/2,n]){
    const part=await workspace.call('materialPart',{binding:log.provenance.binding,line});
    assert.equal(part.ok,true,part.error);
    assert.ok(part.part.text.includes('[L'+line+'] '+row(line)));
    assert.doesNotMatch(part.part.text,/PRIVATE_QA_SECRET/);
  }
  const args={caseId,previewId:full.preview.id};
  assert.equal((await workspace.call('analyze',args)).ok,false);
  assert.equal(grants.length,0);
  const cancelled=await workspace.call('analyze',{...args,consent:true});
  assert.ok(cancelled.cancelled,cancelled.error);
  assert.equal(grants.length,1);
  const [item]=(await workspace.call('resumeList')).items;
  assert.ok(item.completed>0);
  interrupt=false;
  workspace.dispose();await cleanupWorkspaceProcessor();open();
  const resumed=await workspace.call('resumeLoad',{caseId,id:item.id});
  assert.ok(resumed.ok,resumed.error);
  const result=await workspace.call('analyze',{caseId,previewId:resumed.preview.id,consent:true});
  assert.ok(result.ok,result.error);
  assert.equal(grants.length,2);
  assert.equal(errors.length,0);
  assert.equal(sent.length,n);
  assert.equal((await workspace.call('resumeList')).items.length,0);
});

const vm = require('node:vm');

test('the issue action forwards scoped links even without a reproduction; selection is sent as indices only',async()=>{
  const file=filename=>require('node:fs').readFileSync(path.join(__dirname,'../src/components/'+filename),'utf8');
  const build=(source,start,end,context)=>{
    const code=source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
    return vm.runInNewContext('('+code.split('=').slice(1).join('=').trim().replace(/;$/,'')+')',context);
  };
  const calls=[];
  const draft={title:'QA note',links:[{kind:'trace',id:randomUUID(),title:'Trace'},{kind:'history',id:randomUUID(),title:'Report'}]};
  const handler=build(file('DeskIssue.jsx'),'const analyze=','return <', {
    draft, source:undefined,run:assert.fail,showToast:assert.fail,pending:()=>{},lock:{current:false},
    window:{electronAPI:{reproductionAnalyze:async value=>{calls.push(value);return {ok:true};}}}
  });
  await handler();
  assert.equal(calls[0].issue.title,draft.title);
  assert.deepEqual(structuredClone(calls[0].links),draft.links);
  const request=build(file('AiWorkspaceController.js'),'const collectRequest =','const acceptPreview =',{
    mode:'analysis',selectedWorkspaceBasketItems:()=>[],
  })({caseId:randomUUID(),text:'',question:'QA',sourceIds:[],handoffId:randomUUID(),
    handoff:{materials:[{selected:true,id:'secret'},{selected:false},{selected:true}]}});
  assert.deepEqual(Array.from(request.materialIndexes),[0,2]);
  assert.doesNotMatch(JSON.stringify(request),/secret/);
});
