import test from 'node:test';
import assert from 'node:assert/strict';
import { performanceTraceContext } from '../src/shared/performanceTraceContext.js';
import { bringAiContext } from '../src/shared/aiHandoff.js';
import { createHandoffBroker } from '../electron/lib/ai-analysis-handoff.cjs';
import { runWorkspaceJob, cleanupWorkspaceProcessor } from '../electron/lib/ai-workspace-processor.cjs';

const drop={kind:'drop',startMs:120,endMs:167,durationMs:47,pid:31,thread:'private-app',label:'private-marker',offset:512};
const report={scene:'frames',deviceId:'private-id',seconds:10,bytes:1000,reason:'incomplete',path:'private-path',
  summary:{eventCount:42,events:[drop,{kind:'memory',deltaKiB:812}],clock:'device-boot',
    clipped:true,limited:true,recoveredLineEndings:true,unverified:['cpu-delay','private-data']}};

test('whole-trace questions use explicit bounds, relative time and aggregate counts, not a missing selection',()=>{
  const summary={...report.summary,clipped:false,startMs:600203797.428,endMs:600204946.584,
    events:[{...drop,startMs:600203897.428,endMs:600203944.428}],eventCount:889,
    stats:[{kind:'drop',count:131,peakMs:47,offset:512,label:'private-marker'},{kind:'private-title',count:30}]};
  const {view}=performanceTraceContext({...report,reason:undefined,summary},null,'掉帧','采集完成');
  const meta=JSON.parse(view.text.split('\n')[1]);
  assert.equal(meta.scope,'summary');
  assert.equal(meta.offsetUnit,'byte');
  assert.equal(meta.offsetTarget,'packet');
  assert.deepEqual(meta.range,{startMs:summary.startMs,endMs:summary.endMs,relativeStartMs:0,relativeEndMs:1149.156});
  assert.equal(meta.eventCount,889);
  assert.equal(meta.included,1);
  assert.equal(view.truncated,false);
  assert.doesNotMatch(view.question,/优先关注选中区间/);
  assert.match(view.text,/"stat":\{"kind":"drop","count":131,"peakMs":47/);
  assert.match(view.text,/"relativeStartMs":100,"relativeEndMs":147/);
  assert.doesNotMatch(view.text,/private-/);
});

test('focus analysis bounds are clipped to the trace, use only overlapping events and local statistics',()=>{
  const summary={...report.summary,startMs:100,endMs:500,eventCount:889,stats:[{kind:'io',count:16}]};
  const selection={focus:drop,events:[drop,{...drop,startMs:400,endMs:447,offset:4201}],
    stats:[{kind:'drop',count:1,peakMs:47}],eventCount:1,unverified:['frame']};
  const {view}=performanceTraceContext({...report,summary},selection,'掉帧','部分可用');
  const meta=JSON.parse(view.text.split('\n')[1]);
  assert.deepEqual(meta.range,{startMs:100,endMs:267,relativeStartMs:0,relativeEndMs:167});
  assert.equal(meta.traceRange.endMs,500);
  assert.deepEqual(meta.unverified,['frame']);
  assert.equal(meta.eventCount,1);
  assert.equal(meta.included,1);
  assert.doesNotMatch(view.text,/4201|889|"kind":"io"/);
  assert.match(view.text,/原始跟踪有缺口/);
});

test('Perfetto handoff freezes a bounded, sanitized report for preview only, without device or file references',async t=>{
  const published=[],owner={isDestroyed:()=>false};
  const broker=createHandoffBroker({getOwner:()=>owner,readReference:assert.fail,
    freeze:(args,options)=>runWorkspaceJob('freeze',args,options),
    publish:(_window,event)=>published.push(event.handoffId)});
  t.after(()=>{broker.cleanup();cleanupWorkspaceProcessor();});
  const context=performanceTraceContext(report,null,'掉帧','部分可用');
  assert.doesNotMatch(JSON.stringify(context),/private-/);
  const {handoffId}=await bringAiContext(context,{aiHandoffCreate:async data=>({ok:true,...await broker.createFromRenderer(data)})});
  assert.deepEqual(published,[handoffId]);
  const entry=await broker.resolveForWorkspace(handoffId);
  assert.equal(entry.origin,'perfetto');
  assert.equal(entry.provenance.trust,'renderer-view');
  assert.equal(entry.entries[0].targetKey,null);
  assert.equal(entry.truncated,true);
  for(const metric of ['"durationMs":47','"deltaKiB":812','"offset":512','"clipped":true','cpu-delay']){
    assert.ok(entry.entries[0].text.includes(metric),metric);
  }
});

test('a selected interval uses the focus and nearby events only; failed captures ask for recovery, not a diagnosis',()=>{
  const {view}=performanceTraceContext(report,{focus:drop,events:[drop]},'掉帧','部分可用');
  assert.match(view.title,/±100 ms/);
  assert.match(view.text,/"focus":\{"kind":"drop"/);
  assert.doesNotMatch(view.text,/812|private-/);
  const failed=performanceTraceContext({...report,summary:null,reason:'unreadable_trace'},null,'掉帧','解析失败').view;
  assert.match(failed.question,/重采/);
  assert.match(failed.text,/unreadable_trace/);
  assert.doesNotMatch(failed.text,/durationMs|private-/);
});
