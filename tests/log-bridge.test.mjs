import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {bridgeScope, issueFromLog} from '../src/shared/logBridge.js';
import {issueRecord} from '../src/shared/deskBook.js';
import {buildRetest,insertScenario,eligibleScenario} from '../src/shared/logRetest.js';
import {createRequire} from 'node:module';
const {createLogBridge}=createRequire(import.meta.url)('../electron/lib/log-bridge.cjs');

const sample={rows:[
  {timestamp:'02-01 12:34:56.012',raw:'E AndroidRuntime FATAL EXCEPTION: main'},
  {raw:'Process: example.app, PID: 12'},
  {raw:'Error: password=privateText'},
],deviceId:'source',sourceLabel:'source.log',answer:'Guess: token=privateText',notes:'open the board'};
const fixture=options=>{
  const messages=[];
  const make=page=>({isDestroyed:()=>false,webContents:{
    mainFrame:{url:'http://localhost:5173/'+page},isDestroyed:()=>false,send:(channel,args)=>messages.push({channel,args}),
  },isMinimized:()=>false,show:()=>{},focus:()=>{}});
  const source=make('log-analyzer.html'),main=make('');
  const ctx={getLogAnalyzerWindow:()=>source,getMainWindow:()=>main,isDev:true};
  const event={sender:source.webContents,senderFrame:source.webContents.mainFrame};
  const handler=createLogBridge({ctx,...options});
  return {call:(args,e=event)=>handler(e,args),event,messages,source};
};

test('log issue is scoped to the originating device, redacted, bounded, and not a confirmed cause',async()=>{
  const f=fixture();
  const result=await f.call({action:'issue',scope:bridgeScope(sample)});
  assert.equal(result.ok,true);
  assert.equal(f.messages.length,1);
  assert.equal(f.messages[0].channel,'logBridge:open');
  const draft=issueFromLog(f.messages[0].args.scope,{project:'Demo',devices:[
    {id:'other',model:'Wrong'}, {id:'source',model:'Panel',systemVersion:'17'}
  ]});
  assert.equal(draft.id,undefined);
  const row=issueRecord(draft);
  assert.equal(row.project,'Demo');
  assert.equal(row.packageName,'example.app');
  assert.equal(row.firmware,'17');
  assert.equal(row.cause,'');
  assert.ok(row.next);
  assert.match(row.observed,/FATAL EXCEPTION/);
  assert.match(row.notes,/Guess/);
  assert.match(row.observed,/Panel/);
  assert.match(row.observed,/12:34:56/);
  assert.match(row.observed,/open the board/);
  assert.doesNotMatch(JSON.stringify(row),/privateText|Wrong/);
});

test('log bridge rejects foreign frames, unknown commands and unsafe source fields',async()=>{
  const f=fixture(), scope=bridgeScope(sample);
  for(const data of [{action:'run',scope},{action:'issue',scope:{...scope,command:'stop'}},
    {action:'issue',scope:{...scope,text:'x'.repeat(65537)}}])assert.equal((await f.call(data)).ok,false);
  assert.equal((await f.call({action:'issue',scope},{...f.event,senderFrame:{}})).ok,false);
  f.source.webContents.mainFrame.url='https://other.invalid/log-analyzer.html';
  assert.equal((await f.call({action:'issue',scope})).ok,false);
  assert.deepEqual(f.messages,[]);
});

test('a saved F8 event pins its middle row; unsaved, missing, and different-device evidence never gets a fake line',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'log-bridge-anchor-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const {createSessionStore}=createRequire(import.meta.url)('../electron/lib/log-sessions.cjs');
  const store=createSessionStore(directory);
  const rows=Array.from({length:800},(_,i)=>({id:'r'+i,raw:i===404?'FATAL EXCEPTION: test password=privateText':'row '+i}));
  const saved=await store.save({entries:rows,source:'realtime',deviceId:'source',name:'test',filter:{},buffers:[],aiTurns:[]});
  const f=fixture({locate:(id,search)=>store.read(id,false,search)});
  const scope=bridgeScope({...sample,rows,anchorIndex:404,sessionId:saved.id});
  assert.ok(scope.partial);
  assert.match(scope.text,/FATAL EXCEPTION/);
  assert.equal((await f.call({action:'issue',scope})).ok,true);
  const record=f.messages[0].args.scope;
  assert.doesNotMatch(JSON.stringify(record),/privateText/);
  assert.equal(record.links[0].line,405);
  assert.equal(issueRecord(issueFromLog(record)).links[0].line,405);
  for(const altered of [{sessionId:''},{deviceId:'other'},{anchor:{id:'r404',raw:'different'}}]){
    assert.equal((await f.call({action:'issue',scope:{...scope,...altered}})).ok,true);
    assert.deepEqual(f.messages.at(-1).args.scope.links,[]);
  }
});

test('source requests accept only a basename and a concrete line, never a file path or editor command',async()=>{
  const f=fixture(), scope=bridgeScope(sample);
  const request=frame=>f.call({action:'source',scope,frame});
  for(const file of ['../Other.java','file://x.ts','C:/App.kt','compile.bat','-flag.kt','.hidden.kt']){
    assert.equal((await request({file,line:4})).ok,false);
  }
  assert.equal((await request({file:'Caller.java',line:0})).ok,false);
  assert.equal((await request({file:'Caller.java',line:99,className:'example.Caller;run'})).ok,false);
  assert.equal((await request({file:'Caller.kt',line:42,className:'example.Caller'})).ok,true);
  assert.deepEqual(f.messages,[{channel:'logBridge:open',args:{action:'source',text:'at example.Caller.frame(Caller.kt:42)'}}]);
});

test('casebook suggestions are verified, local, and rechecked before copying any verification text', async()=>{
  const match={id:crypto.randomUUID(),name:'Stable',revision:2,packageMatch:true,status:'verified',matchTerms:['fatal']};
  const queries=[];
  let verified=true;
  const f=fixture({casebook:{
    async matchCases(query,limit){queries.push(query);assert.equal(limit,3);return [match,{...match,status:'rejected'}];},
    async summary(){return {question:'Old incident',review:{status:verified?'verified':'rejected',rootCause:'old bug',solution:'fix',verification:'repeat three times'}};}
  }});
  const scope=bridgeScope(sample);
  const top=await f.call({action:'matches',scope});
  assert.equal(top.items.length,1);
  assert.equal(queries[0].verifiedOnly,true);
  assert.equal(queries[0].packageName,'example.app');
  assert.deepEqual(f.messages,[]);
  const reference={id:match.id,revision:2};
  const compare=await f.call({action:'compare',scope,reference});
  assert.equal(compare.review.solution,'fix');
  assert.doesNotMatch(compare.current,/privateText/);
  assert.equal((await f.call({action:'issue',scope,reference})).ok,true);
  const issue=issueFromLog(f.messages[0].args.scope);
  assert.equal(issue.cause,'');
  assert.equal(issue.next,'repeat three times');
  assert.equal(issue.links[0].kind,'casebook');
  verified=false;
  assert.equal((await f.call({action:'retest',scope,reference})).ok,false);
  assert.equal((await f.call({action:'issue',scope,reference:{...reference,revision:1}})).ok,false);
  assert.equal(f.messages.length,1);
});

test('retest handoff never passes executable input or runs a task; eligible gestures and protocols are cloned into an editable stress draft',async()=>{
  const f=fixture();
  const scope=bridgeScope({...sample,answer:'injected value'});
  assert.equal((await f.call({action:'retest',scope})).ok,true);
  assert.equal(f.messages.length,1);
  const next=buildRetest(f.messages[0].args.scope,()=>({id:'new',loop:{},report:{},acceptance:{}}),
    type=>({type,id:crypto.randomUUID()}));
  assert.equal(next.mode,'stress');
  assert.equal(next.report.includeAiSummary,false);
  assert.ok(next.report.includePerformance&&next.acceptance.failOnCrash&&next.acceptance.failOnAnr);
  assert.deepEqual(next.steps.map(row=>row.type),['shell','delay','screenshot']);
  assert.equal(next.steps[0].command,'monkey -p example.app 1');
  assert.doesNotMatch(JSON.stringify(next.steps),/injected value/);
  const scenario={id:'a',steps:[{id:'one',type:'swipe',points:[{x:10,y:23}]},{id:'two',type:'rs232Query',rs232CommandId:'lango-043'},
    {id:'three',type:'ipControlQuery',ipCommandId:'lango-043'}]};
  assert.equal(eligibleScenario(next,scenario),true);
  assert.equal(eligibleScenario(next,{...scenario,aiTargetDeviceId:'device'}),false);
  assert.equal(eligibleScenario(next,{...scenario,steps:[{type:'shell'}]}),false);
  const changed=insertScenario(next,scenario);
  assert.deepEqual(changed.map(row=>row.type),['shell','swipe','rs232Query','ipControlQuery','delay','screenshot']);
  assert.notEqual(changed[1].id,'one');
  assert.deepEqual(changed[1].points,scenario.steps[0].points);
  assert.equal(next.steps.length,3);
  assert.equal((await f.call({action:'retest',scope:{...scope,packageName:'app.you;cmd'}})).ok,false);
});
