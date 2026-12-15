import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createElement, Fragment, isValidElement } from 'react';
import { transformSync } from 'rolldown/utils';

test('pasted event references select the real row and original reference only in the currently open package', () => {
  const file = new URL('../src/components/EvidenceTimeline.jsx', import.meta.url);
  const source = readFileSync(file,'utf8').replace(/^import .+;\r?\n/gm,'').replace('export default function','function');
  const jsx = transformSync('EvidenceTimeline.jsx',source,{jsx:{runtime:'classic',pragma:'createElement',pragmaFrag:'Fragment'}}).code;
  let cursor=0;const state=[], selected=[];
  const component=runInNewContext(jsx+'\nEvidenceTimeline',{createElement,Fragment, SelectMenu:'SelectMenu', useId:()=> 'evidence-source', useLocale(){},useEffect(){},useRef:()=>({current:null}),
    useState(initial){ const i=cursor++; if (!(i in state)) state[i]=initial; return [state[i],value=>{state[i]=value;}]; },
    tr:value=>value, ...Object.fromEntries(['Clock3','FileText','Flag','Play'].map(key=>[key,key]))});
  const original={id:'event-0',eventRef:'ep-first',kind:'log',source:'logs',references:[{name:'evidence/device-timeline.jsonl',line:14}]};
  let timeline={events:[original],unaligned:[]};
  const flatten=n=>!isValidElement(n)?[]:[n,...[n.props.children].flat(Infinity).flatMap(flatten)];
  function render(){cursor=0;return flatten(component({timeline,onSelect:e=>selected.push(e)}));}
  const paste=value=>render().find(n=>n.type==='input').props.onChange({target:{value}});
  const submit=()=>render().find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
  paste(' ep-first ');submit();assert.equal(selected[0],original);assert.equal(selected[0].references[0].line,14);
  timeline={events:[{...original,eventRef:'ep-second'}],unaligned:[]};
  submit(); assert.equal(selected.length,1); assert.ok(render().some(el=>el.props.role==='status'));
});
