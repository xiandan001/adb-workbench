import {test} from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync,sign } from 'node:crypto';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import { issueRecord,linkToIssue,exportIssue,importIssue,captureOwners } from '../src/shared/deskBook.js';
import { addUiConditions } from '../src/shared/recordingAssist.js';
import { inspectExtension } from '../src/shared/deskExtension.js';
import { summarize } from '../src/shared/desktopVitals.js';
import { createResourceQueue } from '../electron/lib/workbench-resources.cjs';
import { playbackMarker } from '../electron/lib/reproduction-neighborhood.cjs';
import {classify,register,consumeDrop} from '../electron/lib/workbench-drop.cjs';

test('handoff preserves evidence identity, ignores commands and cannot overwrite the source',()=>{
  const issue=issueRecord({title:' navigation ',phase:'new',secret:'password',links:[]});
  const row={destination:{kind:'reproduction',id:'23',action:'erase'},title:'sample'};
  const linked=linkToIssue(linkToIssue(issue,row),row);
  const copy=importIssue(exportIssue(linked));
  assert.notEqual(copy.id,issue.id);
  assert.equal(copy.title,'navigation');assert.equal(copy.phase,'new','a reference is not confirmation');
  assert.deepEqual(copy.links,[{kind:'reproduction',title:'sample',id:'23',createdAt:''}]);
  assert.equal(copy.secret,undefined);
  assert.throws(()=>linkToIssue(issue,{destination:{kind:'shell',id:'cmd'}}));
});
test('capture ownership follows the originating issue and never depends on the latest edit',()=>{
  const session={id:'second',deviceId:'A',retestOf:'first',status:'recording'};
  const base={deviceId:'A',links:[{kind:'reproduction',id:'first'}]};
  const one={...base,id:'1'},two={...base,id:'2'},list=[two,one];
  assert.deepEqual(captureOwners(list,session,'1'),[one]);
  assert.deepEqual(captureOwners(list,session),[two,one]);
  assert.deepEqual(captureOwners([one],session),[one]);
  assert.throws(()=>captureOwners(list,session,'gone'),/issue-target/);
  assert.throws(()=>captureOwners(list,{...session,deviceId:'B'},'1'),/issue-target/);
  for(const phase of ['new','not-reproduced','reproduced','not-seen','review','retest','closed']){
    const linked=linkToIssue({...one,phase},{destination:{kind:'reproduction',id:session.id}});
    assert.equal(linked.phase,phase);
    assert.deepEqual(captureOwners([two,linked],session),[linked]);
  }
});
test('one-click waits only change recognizable steps and never duplicate on retry',()=>{
  const steps=[{type:'tap',text:'Settings',x:2,y:3,xpath:'stale'},{type:'swipe'},{type:'tap',x:1,y:1}];
  const out=addUiConditions(steps);
  assert.equal(out.changes,1);
  assert.equal(out.steps[0].type,'waitText');
  assert.equal(out.steps[1].requireUnique,true);assert.equal(out.steps[1].xpath,undefined);
  assert.deepEqual(addUiConditions(out.steps).steps,out.steps);
  assert.equal(steps[0].xpath,'stale');
});
test('video alignment prefers monotonic start and can use old marker data',()=>{
  const s={selection:{video:true},durationLimitMs:60000,markers:[{offsetMs:820,videoOffsetMs:700}],startedAt:100};
  assert.equal(playbackMarker(s,500).offsetMs,620);
  assert.equal(playbackMarker({...s,videoAnchorMs:40},500).offsetMs,540);
  assert.equal(playbackMarker(s,70000),null);
  assert.equal(playbackMarker({...s,markers:[]},5),null);
  assert.equal(playbackMarker(s,NaN),null);
});
test('extension verifies author key and disallows arbitrary channels even on valid signatures',async()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const bundle=action=>{
    const payload=JSON.stringify({api:1,publisher:'Dev',name:'Tools',version:'1',actions:[action]});
    return JSON.stringify({publicKey:publicKey.export({format:'jwk'}).x.replaceAll('-','+').replaceAll('_','/'),
      signature:sign(null,Buffer.from(payload),privateKey).toString('base64'),payload});
  };
  const valid=bundle({title:'Go',page:'tasks'});
  assert.equal((await inspectExtension(valid)).actions[0].page,'tasks');
  await assert.rejects(inspectExtension(valid.replace('Tools','Other')));
  await assert.rejects(inspectExtension(bundle({title:'Go',page:'tasks',command:'x'})));
  await assert.rejects(inspectExtension(bundle({title:'Go',page:'shell'})));
});
test('background work leaves room for input, cancels stale work and serializes keys',async()=>{
  const {schedule,stats}=createResourceQueue({slots:2});
  const {promise,resolve}=Promise.withResolvers();
  const blocked=schedule('report',()=>promise,{key:'a'});
  const abort=new AbortController();
  const dropped=schedule('index',()=>assert.fail('ran cancelled job'),{signal:abort.signal});
  const second=schedule('interactive',()=>2,{key:'a'});
  assert.equal(await schedule('interactive',()=>1),1);
  assert.equal(stats().waiting,2);abort.abort();
  await assert.rejects(dropped,{name:'AbortError'});
  resolve();await blocked;assert.equal(await second,2);
  assert.equal(stats().cancelled,1);
  assert.deepEqual(summarize(Array.from({length:100},(_,i)=>i+1)),{count:100,p95:95,peak:100});
});
test('drop grants validate origin, file type, frame, and can only be consumed once',async t=>{
  assert.equal(classify('flash.xml'),'mtk');
  assert.equal(classify('TEST.PFTRACE'),'trace');
  assert.equal(classify('folder.apk',true),'transfer');
  const dir=await mkdtemp(path.join(tmpdir(),'test-desk-drop-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const file=path.join(dir,'File.log');await writeFile(file,'test');
  const frame={},webContents={mainFrame:frame,isDestroyed:()=>false};
  const event={sender:webContents,senderFrame:frame};
  let invoke;
  register({handle:(key,fn)=>{invoke=fn;}},{getMainWindow:()=>({isDestroyed:()=>false,webContents})});
  assert.deepEqual(await invoke({...event,senderFrame:{}},[file]),[]);
  const [grant]=await invoke(event,[file]);
  assert.equal(grant.file,undefined);
  assert.throws(()=>consumeDrop(event,grant.token,'trace'));
  assert.throws(()=>consumeDrop({...event,senderFrame:{}},grant.token,'log'));
  assert.equal(consumeDrop(event,grant.token,'log'),file);
  assert.throws(()=>consumeDrop(event,grant.token,'log'));
});
