const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createSharedAiReview, registerReviewHandlers } = require('../electron/lib/shared-ai-review.cjs');

function sample() {
  const line = { id:'row-1', ref:'L1', raw:'raw fixture - do not persist', source:'file' };
  const log = { id:randomUUID(), savedAt:'2026-11-30T21:00:00.000Z', name:'session', deviceId:'A', source:'file',
    aiTurns:[{header:'[12:00] review',content:'one finding [L1]',evidenceRefs:['L1']}], evidence:[line] };
  const report = {id:randomUUID(),turnId:randomUUID(),name:'report',createdAt:log.savedAt,
    preview:{question:'root cause?',entries:[{id:'E1',title:'test evidence',text:'original text'}]},
    result:{summary:'workspace finding',findings:[{title:'title',detail:'reason',evidenceIds:['E1']}]}};
  const saved = new Map(), reports = new Map([[report.id,report]]), sessions = new Map([[log.id,log]]);
  let model = null, raw = [line];
  const review = () => createSharedAiReview({
    history:{list:async()=>[...reports.values()],load:async id=>reports.get(id)},
    sessions:{list:async()=>({sessions:[...sessions.values()]}),read:async id=>sessions.get(id)},
    pins:{list:async()=>[...saved.values()],put:async item=>saved.set(item.id,structuredClone(item)),remove:async id=>saved.delete(id)},
    source:identity=>identity==='fixture-epoch'?raw:[], model:()=>model,
  });
  return {log,report,saved,reports,sessions,review,line,drop:()=>{raw=[]},setModel:value=>{model=value}};
}
test('AC-12-1: read-only legacy projection deduplicates saves by turn, both viewers resolve the exact same references', async () => {
  const f=sample(), review=f.review();
  const twice={...f.report,id:randomUUID()};
  f.reports.set(twice.id,twice);
  const duplicate={...f.log,id:randomUUID()};
  f.sessions.set(duplicate.id,duplicate);
  const old=structuredClone([f.log,f.report]);
  assert.equal((await review.list()).items.length,2);
  const again=await review.list();
  assert.equal(again.items.length,2);
  const log=again.items.find(item=>item.origin==='logs');
  const result=await review.open({id:log.id,ref:'L1'});
  assert.equal(result.evidence.text,f.line.raw);
  assert.equal(result.record.conclusion,f.log.aiTurns[0].content);
  assert.equal((await review.open({id:f.report.turnId,ref:'E1'})).evidence.text,'original text');
  assert.deepEqual([f.log,f.report],old);
  assert.equal(f.saved.size,0);
  await assert.rejects(review.open({id:'../report'}));
  await assert.rejects(review.open({id:log.id,ref:'E1'}));
});
test('AC-12-2: manual conclusions survive source deletion and a restart, without retaining raw evidence or consent', async () => {
  const f=sample(), review=f.review();
  const log=(await review.list()).items.find(item=>item.origin==='logs');
  await review.save({id:log.id});
  assert.doesNotMatch(JSON.stringify([...f.saved.values()]),/raw fixture|reasoning|authorization|secret/);
  f.sessions.clear();
  const restarted=f.review();
  await restarted.list();
  const detail=await restarted.open({id:log.id});
  assert.equal(detail.record.conclusion,'one finding [L1]');
  assert.equal(detail.missing,true);
  assert.equal(detail.evidence,null);
  await restarted.remove({id:log.id});
  assert.equal(f.saved.size,0);
});
test('AC-12-3: model references exclude secrets; same-ID replay never substitutes another source or model',async()=>{
  const f=sample(), review=f.review();
  const id=randomUUID(), model={source:'chatgpt',providerId:randomUUID(),model:'fixture-model',token:'secret'};
  f.setModel(model);
  review.log({id, sourceIdentity:'fixture-epoch',refs:[{ref:'L1',id:f.line.id}],total:20,bytes:38},'completed answer [L1]', model);
  const live=await review.open({id});
  assert.equal(live.record.range.total,20);
  assert.equal(live.modelStatus,'current');
  assert.equal(live.evidence.text,f.line.raw);
  assert.doesNotMatch(JSON.stringify(live),/secret/);
  f.setModel({unavailable:true});
  assert.equal((await review.open({id})).modelStatus,'unavailable');
  f.drop();
  f.setModel(null);
  const gone=await review.open({id});
  assert.equal(gone.missing,true);
  assert.equal(gone.modelStatus,'changed');
});
test('AC-12-1/3: cross-window navigation queues only a reference; no remote requests, execution or cancellation',async()=>{
  const f=sample(), review=f.review(), handlers=new Map(), events=[];
  review.workspace(f.report,null);
  const window=id=>({isDestroyed:()=>false,webContents:{id,mainFrame:{},send:(channel,data)=>events.push({id,channel,data}),isDestroyed:()=>false}});
  const main=window(1),logs=window(2),event=win=>({sender:win.webContents,senderFrame:win.webContents.mainFrame});
  registerReviewHandlers({handle:(name,fn)=>handlers.set(name,fn)}, {review,main:()=>main,logs:()=>logs,openLogs:()=>logs});
  const call=(method,owner,args)=>handlers.get('ai-review:'+method)(event(owner),args);
  const nav={id:f.report.turnId,ref:'E1'};
  assert.equal((await call('jump',main,{...nav,consent:true})).ok,false);
  assert.equal((await call('jump',main,nav)).ok,true);
  assert.equal(JSON.stringify(events).includes('original text'),false);
  assert.deepEqual((await call('take',logs)).target,nav);
  assert.equal((await call('take',logs)).target,null);
  for (const owner of [main,logs]) assert.equal((await call('open',owner,nav)).evidence.text,'original text');
  assert.equal((await call('open',window(3),nav)).ok,false);
  assert.equal((await handlers.get('ai-review:open')({...event(logs),senderFrame:{}},nav)).ok,false);
  assert.ok(![...handlers.keys()].some(k=>/send|cancel|run|analyze/.test(k)));
});
test('AC-12-1/2: real session worker and atomic local pins retain references, never the original log or credentials', async t => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'review-fixture-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const store = require('../electron/lib/log-sessions.cjs').createSessionStore(path.join(dir,'sessions'));
  const pins = require('../electron/lib/shared-ai-review-store.cjs').createReviewPins(path.join(dir,'pins'));
  const f = sample(), id = randomUUID();
  const log = { ...f.log, entries:[f.line], aiTurns:[{...f.log.aiTurns[0],analysisId:id,analysisRefs:['L1'],reviewStatus:'completed',
    modelRef:{source:'builtin'},reviewRange:{total:100,bytes:123,partial:true}}] };
  const saved = await store.save(log);
  const before = await fs.readFile(path.join(dir,'sessions',saved.id+'.json'),'utf8');
  const init = () => createSharedAiReview({history:{list:async()=>[]},sessions:store,pins,source:()=>[],model:()=>null});
  const first = init();
  assert.equal((await first.list()).items[0].id,id);
  const item = await first.open({id});
  assert.equal(item.record.range.total,100);
  assert.equal(item.evidence.text,f.line.raw);
  await first.save({id});
  const next = init();
  assert.equal((await next.list()).items.length,1);
  assert.equal((await next.open({id})).saved,true);
  assert.doesNotMatch(JSON.stringify(await pins.list()), /raw fixture/);
  assert.equal(await fs.readFile(path.join(dir,'sessions',saved.id+'.json'),'utf8'),before);
  await next.remove({id});
  assert.equal((await pins.list()).length,0);
});
test('AC-12-3: optional CLI management is not loaded by model status, even with an active account',async()=>{
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
  const loaded = [], handlers = new Map(), manager = {exports:{}};
  const owner = {isDestroyed:()=>false,webContents:{mainFrame:{}}};
  const selected = {source:'api',model:'model',providerId:randomUUID(),destination:{name:'fixture'}};
  const mocks = {
    './localization.cjs':{tr:key=>key},'node:path':path,'./ai-tools-store.cjs':{createAiToolsStore:()=>({})},
    './ai-app-selection.cjs':{createAppModelSelection:()=>({getTarget:()=>selected})},'./ai-app-provider.cjs':{},
    './ai-chatgpt-session.cjs':{createChatGptSession:()=>({})},'./ai-tools-file-safety.cjs':{},'./vip.cjs':{},
    './app-context.cjs':{getMainWindow:()=>owner},electron:{app:{getPath:()=>'/fixture'}},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../electron/lib/ai-tools.cjs'),'utf8'),{module:manager,
    require:name=>{loaded.push(name);assert.ok(Object.hasOwn(mocks,name),name);return mocks[name];}});
  manager.exports.register({handle:(key,callback)=>handlers.set(key,callback)});
  assert.equal(manager.exports.getExternalModelSelection().providerId,selected.providerId);
  const blocked=await handlers.get('ai-tools:request')({sender:{}},{});
  assert.equal(blocked.success,false);
  assert.equal(loaded.includes('./ai-tools-controller.cjs'),false);
  assert.equal(loaded.some(name=>/sessions|projects|quota|launcher|ai-tools-config/.test(name)),false);
  assert.equal(manager.exports.getAppModelTarget().model,'model');
});
