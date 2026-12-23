import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';

test('split drag only persists on release; arrows, restore and cancellation keep the correct scope',()=>{
  const src=readFileSync(new URL('../src/components/SerialDivider.jsx',import.meta.url),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
  const storage=new Map();
  const area={getBoundingClientRect:()=>({left:100,width:1000}),style:{setProperty(_,v){area.width=v;}}};
  const handle={parentElement:area,setPointerCapture(){}};
  let scheduled,refIndex=0;
  const render=runInNewContext(transformSync('s.jsx',src,{jsx:{runtime:'classic',pragma:'jsx'}}).code+';SerialDivider',{
    jsx:(_tag,props)=>props,tr:x=>x,useLocale() {},useLayoutEffect:f=>f(),useState:f=>[f(),()=>{}],
    useRef:()=>({current:++refIndex%2?handle:null}),localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    requestAnimationFrame:f=>{scheduled=f;return 1;},cancelAnimationFrame:()=>{scheduled=null;}
  });
  const renderMain=()=>render({mode:'rs232'});
  const divider=renderMain();
  assert.equal(area.width,'34%');
  const e={button:0,pointerId:2,currentTarget:handle,clientX:555};
  divider.onPointerDown(e);divider.onPointerMove(e);scheduled();
  assert.equal(area.width,'46%');assert.equal(storage.size,0);
  divider.onPointerCancel(e);assert.equal(area.width,'34%');
  divider.onPointerDown(e);divider.onPointerMove(e);divider.onPointerUp({...e,type:'pointerup'});
  assert.equal(renderMain()['aria-valuenow'],46);
  assert.equal(render({mode:'ip-control'})['aria-valuenow'],34);
  renderMain().onKeyDown({key:'ArrowRight',preventDefault(){}});
  assert.equal(renderMain()['aria-valuenow'],48);
  renderMain().onDoubleClick();assert.equal(renderMain()['aria-valuenow'],34);
});
