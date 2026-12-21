import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {mobilePage} from '../electron/lib/lab-mobile-page.cjs';
import {boardLayout,boardPage,boardRows} from '../src/shared/labBoard.js';

test('the live board rendering prioritizes the failure and keeps the actual station label, IP and owner out of markup',()=>{
  const source=readFileSync(new URL('../src/components/LabMonitor.jsx',import.meta.url),'utf8')
    .replace(/^import .+;\r?\n/gm,'').replace('export default function','function');
  const {code}=transformSync('LabMonitor.jsx',source,{jsx:{runtime:'classic'}});
  const sandbox={React,useState:React.useState,useEffect:React.useEffect,tr:text=>text,boardLayout,boardPage,boardRows,
    window:{innerWidth:1280,innerHeight:720,matchMedia:()=>({matches:false})}};
  runInNewContext(code+'\nglobalThis.component=Board;',sandbox);
  const peers=Array.from({length:20},(_,index)=>({
    peerId:'person-'+index,stationName:'private-lab',stationId:index,address:'10.0.0.1',status:'idle',online:true}));
  const reports=[{station:19,at:12,owner:'sensitive',status:'failed',counts:{failed:1}}];
  const html=renderToStaticMarkup(React.createElement(sandbox.component,{peers,reports,jobs:[]}));
  assert.doesNotMatch(html,/person-|private-lab|sensitive|10\.0\.0\.1/);
  assert.match(html,/暂停轮播/);
  assert.ok(html.indexOf('工位 20')<html.indexOf('工位 01'));
});

test('phone script binds approval, shows scoped actions, alerts once per transition and clears on disconnect',async()=>{
  function element(tag){
    return {tag,children:[],setAttribute(k,v){this[k]=v;},append(...rows){this.children.push(...rows);},
      after(row){this.next=row;},replaceChildren(...rows){this.children=rows;}};
  }
  const nodes=Object.fromEntries(['form','input','button','p','main','aside','h1'].map(tag=>[tag,element(tag)]));
  const document={createElement:element,querySelector:key=>nodes[key]};
  let poll,hide,phase='running',offline=false;
  const calls=[],buzz=[];
  const window={setTimeout:fn=>{poll=fn;},addEventListener:(_,fn)=>{hide=fn;},confirm:()=>true,
    navigator:{vibrate:pattern=>buzz.push(pattern)},
    fetch:async(path,request)=>{
      calls.push(path);
      if(offline)throw Error('offline');
      if(path==='/join'){
        assert.equal(request.headers['X-Lab-Code'],'111222333444');
        return {ok:true,json:async()=>({token:'ephemeral',match:'123456'})};
      }
      assert.equal(request.headers['X-Lab-Session'],'ephemeral');
      return {ok:true,json:async()=>({rows:[{state:phase,index:1,total:10,completed:5,waiting:1,handle:'opaque',allowPause:true}]})};
    }};
  const source=mobilePage('test').match(/<script [^>]*>(.+)<\/script>/s)[1];
  runInNewContext(source,{window,document});
  nodes.input.value='111222333444';
  await nodes.form.onsubmit({preventDefault(){}});
  assert.equal(nodes.input.value,'');
  assert.equal(nodes.form.hidden,true);
  nodes.aside.next.onclick();
  phase='failed';
  await poll();await poll();
  assert.equal(buzz.length,2);
  assert.match(nodes.aside.textContent,/失败/);
  const controls=nodes.main.children[0].children.filter(row=>row.tag==='button');
  assert.equal(controls.length,1);
  await controls[0].onclick();
  assert.equal(calls.at(-1),'/pause');
  offline=true;
  await poll();
  assert.equal(nodes.main.children.length,0);
  hide();
  assert.equal(nodes.aside.next.hidden,true);
});
