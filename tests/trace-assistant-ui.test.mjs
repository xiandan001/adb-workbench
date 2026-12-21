import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
import {queryEvidence} from '../src/shared/traceAssistantEvidence.js';
import {askTrace,prepareTraceQuestion} from '../src/shared/traceAssistantChat.js';

const jsx=readFileSync(new URL('../src/components/TraceAssistant.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
const {code}=transformSync('TraceAssistant.jsx',jsx,{jsx:{runtime:'classic'}});
const flush=()=>new Promise(resolve=>setImmediate(resolve));

function panel(){
  const calls=[],slots=[];
  let cursor,controls;
  const slot=initial=>{
    const index=cursor++;
    if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;
    return index;
  };
  const api={
    perfTrace:async request=>{
      calls.push(request.action);
      return {ok:true,result:{rows:[{id:3,start_ms:12,duration_ms:2,pid:101,tid:101,label:'private'}]}};
    },
    aiWorkspaceCollect:async request=>{calls.push(request);return {ok:true,preview:{id:'frozen'}};},
    aiWorkspaceAnalyze:async request=>{calls.push(request);return {ok:true,turn:{id:'turn-a',result:{summary:'ok'}}};},
    onAiWorkspaceStream:()=>()=>{},
    aiWorkspaceClose:async()=>{},
  };
  const runtime={
    window:{electronAPI:api},crypto,AbortController,queryEvidence,askTrace,prepareTraceQuestion,
    tr:key=>key,useLocale:()=>{},useEffect:()=>{},
    useState(initial){
      const i=slot(initial);
      return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];
    },
    useRef(initial){return slots[slot({current:initial})];},
    React:{Fragment:'fragment',createElement:(name,props,...children)=>{
      const item={name,props:props||{},children};controls.push(item);return item;
    }},
  };
  for(const name of ['ArrowUp','ChevronRight','Crosshair','RotateCcw','Search','Sparkles','Square','TraceAssistantProject','AiWorkspaceLive'])
    runtime[name]=name;
  const render=runInNewContext(code+'\nConversation',runtime);
  const draw=(startMs=10,active=true)=>{
    controls=[];cursor=0;
    render({report:{id:'demo'},selection:{startMs,endMs:20,pid:101},active});
  };
  const find=name=>controls.find(item=>item.name===name||item.children.includes(name));
  return {draw,find,calls};
}

test('hidden assistant defers project work; local hints never send until preview click, and changing range invalidates the preview',async()=>{
  const {draw,find,calls}=panel();
  draw(10,false);
  assert.equal(find('TraceAssistantProject'),undefined);
  draw();
  assert.ok(find('TraceAssistantProject'));
  await find('主线程在等什么？').props.onClick();
  await flush();
  draw();
  assert.deepEqual(calls,['query']);
  assert.ok(find('预览并发送'));
  draw(11);
  assert.equal(find('预览并发送'),undefined);
  draw();
  await find('预览并发送').props.onClick();
  await flush();
  draw();
  assert.equal(calls[1].question,'主线程在等什么？');
  assert.doesNotMatch(calls[1].text,/private/);
  assert.equal(calls[2].previewId,'frozen');
  assert.equal(find('textarea').props.placeholder,'继续追问');
  find('textarea').props.onChange({target:{value:'more'}});
  draw();
  find('form').props.onSubmit({preventDefault(){}});
  await flush();
  draw();
  await find('预览并发送').props.onClick();
  assert.equal(calls[4].contextRef.turnId,'turn-a');
});
