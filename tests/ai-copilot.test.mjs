import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { transformSync } from 'rolldown/utils';

const source=readFileSync(new URL('../src/components/AiCopilot.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
const {code}=transformSync('AiCopilot.jsx',source,{jsx:{runtime:'classic'}});

function mount() {
  let cursor=0,controls=[],selected='',reads=0;
  const slots=[], listeners={}, calls=[], opened=[];
  const next=initial=>{const n=cursor++;if(!(n in slots))slots[n]=initial;return n;};
  const document={
    querySelector:()=>null, activeElement:null,
    getSelection:()=>({isCollapsed:!selected,rangeCount:1,
      getRangeAt:()=>({commonAncestorContainer:{nodeType:1,closest:()=>null},getBoundingClientRect:()=>({bottom:20,right:80})}),
      toString:()=>{reads++;return selected;},
    }),
  };
  const invoke=method=>async args=>{
    calls.push({method,args});
    if(method==='collect')return {ok:true,preview:{id:'preview'}};
    if(method==='analyze')return {ok:true,turn:{id:'turn',preview:{question:'question'},result:{summary:'summary',nextSteps:[]}},recentItem:{id:'saved'}};
    return {ok:true};
  };
  const window={innerWidth:1280,innerHeight:800,
    addEventListener:(key,callback)=>{listeners[key]=callback;},removeEventListener:key=>{delete listeners[key];},
    electronAPI:{aiWorkspaceCollect:invoke('collect'),aiWorkspaceAnalyze:invoke('analyze'),aiWorkspaceClose:invoke('close')},
  };
  const runtime={
    window, document, crypto:{randomUUID}, tr:key=>key, useLocale(){},
    useState(value){const n=next(value);return [slots[n],v=>{slots[n]=typeof v==='function'?v(slots[n]):v;}];},
    useRef(value){return slots[next({current:value})];},
    useEffect(fn,deps){
      const n=next(null);
      if(!slots[n]||deps.some((x,i)=>x!==slots[n].deps[i])){
        slots[n]?.cleanup?.();
        slots[n]={deps,cleanup:fn()};
      }
    },
    createWorkspaceStream(){return {id:'stream',close(){}};},
    React:{Fragment:'fragment',createElement:(name,props,...children)=>{
      const item={name,props:props||{},children};
      controls.push(item);
      return item;
    }},
  };
  for(const name of ['ArrowUpRight','Loader2','Pin','PinOff','Send','Sparkles','Square','X','AiWorkspaceLive'])runtime[name]=name;
  const render=runInNewContext(code+'\nAiCopilot',runtime);
  const draw=()=>{
    controls=[];cursor=0;
    render({activeTab:'analysis',theme:{button:{secondary:'',primary:''}},onOpenWorkspace:item=>opened.push(item)});
  };
  const find=key=>controls.find(item=>item.name===key||item.children.includes(key)||item.props['aria-label']===key);
  const choose=text=>{
    selected=text;
    listeners.pointerup({button:0,target:{closest:()=>null}});
    draw();
  };
  draw();
  return {document,choose,draw,find,calls,opened,get reads(){return reads;}};
}

test('selection invitation is local, excludes private inputs and reads text only after explicit capture',()=>{
  const app=mount();
  app.document.activeElement={tagName:'INPUT',closest:()=>true};
  app.choose('private');
  assert.equal(app.find('button'),undefined);
  app.document.activeElement=null;
  app.choose('a diagnostic');
  assert.equal(app.reads,0);
  app.find('询问 AI').props.onClick();
  app.draw();
  assert.equal(app.reads,1);
  assert.equal(app.find('pre').children[0],'a diagnostic');
  assert.equal(app.calls.length,0);
});

test('two captured selections use the workspace review flow; follow-up and full history preserve the same turn',async()=>{
  const app=mount();
  app.choose('A');app.find('询问 AI').props.onClick();app.draw();
  app.choose('B');app.find('对比此选段').props.onClick();app.draw();
  const submit=async()=>{
    app.find('form').props.onSubmit({preventDefault(){}});
    await new Promise(resolve=>setImmediate(resolve));
    app.draw();
  };
  await submit();
  assert.equal(app.calls[0].args.text,'A\n\n---\n\nB');
  assert.equal(app.calls[1].args.previewId,'preview');
  app.find('textarea').props.onChange({target:{value:'continue'}});
  app.draw();
  await submit();
  assert.equal(app.calls[2].args.contextRef.turnId,'turn');
  assert.equal(app.calls[2].args.text,undefined);
  assert.equal(app.calls[2].args.caseId,app.calls[0].args.caseId);
  await app.find('查看完整报告').props.onClick();
  assert.equal(app.opened[0].historyId,'saved');
  assert.equal(app.calls.at(-1).method,'close');
});
