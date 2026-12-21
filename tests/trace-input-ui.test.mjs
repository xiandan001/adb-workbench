import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
import * as labels from '../src/shared/traceLabels.js';

const source=readFileSync(new URL('../src/components/TraceEvidence.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replaceAll('export function ','function ');
const {code}=transformSync('TraceEvidence.jsx',source,{jsx:{runtime:'classic'}});
const context={
  ...labels,useState:value=>[value,()=>{}],useLocale:()=>{},tr:key=>key,formatNumber:String,
  Search:'svg',ChevronRight:'svg',LocateFixed:'svg',Sparkles:'svg',
  React:{Fragment:'fragment',createElement:(name,props,...children)=>
    typeof name==='function'?name(props):children.flat(Infinity).filter(value=>value!=null&&typeof value!=='boolean').join('')},
};
const render=runInNewContext(code+'\nSections',context);
function display(metrics,row){
  const input={id:'input',status:'partial',metrics,truncated:true,rows:[row]};
  return render({analysis:{sections:[input],range:{startMs:0,endMs:100}},section:'input'});
}

test('full dispatch statistics label ACK explicitly and do not invent a display latency',()=>{
  const result=display({count:286,ackCount:286,ackP50Ms:.892,ackP95Ms:2.594,ackMaxMs:7.621,
    displayCount:0,estimatedCount:0},{durationMs:7.621,handlingMs:5.989});
  assert.match(result,/触摸响应286/);
  assert.match(result,/分发至确认 P952\.594 ms/);
  assert.match(result,/分发至确认 · 7\.621 ms/);
  assert.match(result,/缺少触摸至显示的有效样本/);
  assert.doesNotMatch(result,/触摸至显示峰值|触摸至显示 ·|估计值/);
});

test('a matched speculative display frame is visibly estimated and preserves its distinct ACK time',()=>{
  const result=display({count:1,ackCount:1,displayCount:1,estimatedCount:1,displayMaxMs:51.007},
    {durationMs:3.423,endToEndMs:51.007,speculative:1});
  assert.match(result,/触摸至显示 · 51\.007 ms · 估计值/);
  assert.match(result,/分发至确认3\.423 ms/);
  assert.match(result,/部分显示帧为推测匹配/);
  assert.doesNotMatch(result,/缺少触摸至显示/);
});
