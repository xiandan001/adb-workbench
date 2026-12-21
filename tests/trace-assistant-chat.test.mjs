import test from 'node:test';
import assert from 'node:assert/strict';
import {askTrace,prepareTraceQuestion} from '../src/shared/traceAssistantChat.js';

function fixture(){
  const log=[];
  let emit,closed=0;
  const api={
    onAiWorkspaceStream(handler){emit=handler;return ()=>{closed++;};},
    async aiWorkspaceCollect(request){
      log.push(request);
      return {ok:true,preview:{id:'frozen'}};
    },
    async aiWorkspaceAnalyze(request){
      log.push(request);
      emit({...request,operation:'analyze',text:'partial',caseId:'other'});
      emit({...request,operation:'analyze',text:'in progress'});
      return {ok:true,turn:{id:'done',result:{summary:'verified',nextSteps:[]}},recentItem:{id:'recent'}};
    },
    async aiWorkspaceCancel(request){log.push({cancel:request});},
  };
  return {api,log,closed:()=>closed};
}
const previewFor=(startMs,question='What blocked the thread?')=>prepareTraceQuestion(question,{
  scope:{startMs,endMs:startMs+5},groups:[{kind:'states',available:true,limited:false,
    rows:[{numeric:{startMs,pid:123,state:'R'},local:{label:'private-service',thread:'secret'}}]}]});

test('question preview is local, streaming is scoped and only approved numeric evidence crosses into AI',async()=>{
  const {api,log,closed}=fixture();
  const preview=previewFor(12);
  assert.equal(log.length,0);
  const received=[];
  const reply=await askTrace(api,{caseId:'case',preview,signal:new AbortController().signal,
    onStream:stream=>stream.subscribe(()=>received.push(stream.read()))});
  assert.deepEqual(received,['in progress']);
  assert.equal(reply.result.summary,'verified');
  assert.equal(reply.historyId,'recent');
  assert.equal(closed(),1);
  assert.equal(log[1].consent,true);
  assert.equal(log[1].previewId,'frozen');
  assert.doesNotMatch(JSON.stringify(log),/secret|private-service|partial/);
});

test('continuations retain only the last verified turn and add new evidence on a changed time range',async()=>{
  const {api,log}=fixture();
  const args={caseId:'case',signal:new AbortController().signal,onStream:()=>{}};
  const prior=await askTrace(api,{...args,preview:previewFor(12)});
  await askTrace(api,{...args,prior,preview:previewFor(12,'why?')});
  assert.deepEqual(log[2].contextRef,{caseId:'case',turnId:'done'});
  assert.equal(log[2].text,undefined);
  await askTrace(api,{...args,prior,preview:previewFor(55,'And here?')});
  assert.equal(JSON.parse(log[4].text).scope.startMs,55);
  await askTrace(api,{...args,caseId:'other',prior,preview:previewFor(12)});
  assert.equal(log[6].contextRef,undefined);
  assert.ok(log[6].text);
});

test('aborting collection cancels the AI case, prevents analysis and removes stream listeners',async()=>{
  const {api,log,closed}=fixture();
  const controller=new AbortController();
  api.aiWorkspaceCollect=async()=>{controller.abort();return {ok:true,preview:{id:'frozen'}};};
  await assert.rejects(askTrace(api,{caseId:'case',signal:controller.signal,onStream:()=>{},preview:previewFor(10)}),{name:'AbortError'});
  assert.deepEqual(log,[{cancel:{caseId:'case'}}]);
  assert.equal(closed(),1);
});
