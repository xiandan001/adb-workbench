import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {transformSync} from 'rolldown/utils';
import {createElement,Fragment} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const src=fs.readFileSync(new URL('../src/components/ReproductionInsights.jsx',import.meta.url),'utf8');
const code=transformSync('view.jsx',src.slice(src.indexOf('const explain='),src.indexOf('export default function')),{
  jsx:{runtime:'classic',pragma:'jsx'}
}).code;
const {CaptureGaps,Compare,CaptureMetrics,CaptureTarget}=new Function('tr','jsx',code+';return {CaptureGaps,Compare,CaptureMetrics,CaptureTarget};')((s,a={})=>s.replace('{0}',a[0]),createElement);
const draw=(component,props)=>renderToStaticMarkup(createElement(component,props));

test('nonfatal findings show host receipt offsets in the summary and the evidence, without fabricating missing times',()=>{
  const view=transformSync('view.jsx',src.slice(src.indexOf('const explain=')).replace(/^export (default )?/gm,''),{
    jsx:{runtime:'classic',pragma:'jsx',pragmaFrag:'Fragment'}
  }).code;
  const finding={kind:'exception',context:[],line:3232,count:1,example:'java.lang.RuntimeException',offsetMs:12340};
  const now={file:'device.log',lines:3233,findings:[finding,{...finding,line:3233,offsetMs:null}],groups:2};
  let first=true;
  const hooks={jsx:createElement,Fragment,tr:text=>text,useLocale(){},useEffect(){},
    useState:value=>[first?(first=false,{now}):value],Activity:()=>null,Sparkles:()=>null};
  const component=new Function(...Object.keys(hooks),view+';return ReproductionInsights;')(...Object.values(hooks));
  const html=draw(component,{session:{automatic:true},theme:{}});
  assert.match(html,/L3232 · <span[^>]*>本机接收时间 \+12\.34 s/);
  assert.equal(html.match(/本机接收时间 \+12\.34 s/g)?.length,2);
  assert.match(html,/本机接收时间 未记录/);
});

test('display refresh in Hz is not a substitute for a measured foreground frame rate',()=>{
  const refreshRate={peak:60,unit:'Hz'};
  const show=metrics=>draw(CaptureMetrics,{now:{metrics},theme:{}});
  const view=show({refreshRate});
  assert.match(view,/屏幕刷新率 · 峰值/);
  assert.match(view,/60 Hz/);
  assert.match(view,/未测得前台帧率/);
  assert.doesNotMatch(view,/60 FPS/);
  assert.match(show({refreshRate,fps:{peak:28}}),/28 FPS/);
});

test('battery, named thermal zone, absent metric and incompatible sensors stay distinct',()=>{
  const zone=(sensor,peak)=>({unit:'°C',source:'thermal',sensor,peak});
  const now={metrics:{temperature:{unit:'°C',source:'battery',peak:37},thermal:zone('CPU',73.1)}};
  const previous={metrics:{thermal:zone('GPU',82)}};
  const view=draw(CaptureMetrics,{now,previous,theme:{}});
  assert.match(view,/热区温度 · 峰值 · CPU/);assert.match(view,/73.1 °C/);
  assert.match(view,/电池温度 · 峰值/);assert.match(view,/37 °C/);assert.doesNotMatch(view,/82 →/);
  assert.match(draw(CaptureMetrics,{now:{metrics:{}},theme:{}}),/温度缺测/);
});

test('capture reports the target, version and observed foreground separately, including old manifests',()=>{
  const show=conditions=>draw(CaptureTarget,{session:{selection:{performance:true},conditions}});
  const conditions={packageName:'com.demo',appVersion:'12',foregroundPackage:'com.demo',foregroundMismatch:'com.other'};
  const view=show(conditions);
  assert.match(view,/目标应用 · com.demo/);
  assert.match(view,/应用版本 · 12/);
  assert.match(view,/最近采样前台 · com.demo/);
  assert.match(view,/采样时前台曾为 com.other，与目标应用不符/);
  assert.match(show({packageName:'com.demo'}),/应用版本 · 未验证/);
  assert.equal(show(undefined),'');
});

test('retest displays actual firmware and app versions, gaps, and avoids false equivalence',()=>{
  const sample={lines:12,counts:{crash:1},elapsedMs:12000};
  const before={firmware:'v1',packageName:'com.a',appVersion:'12'};
  const after={...before,firmware:'v2',appVersion:'13'};
  const comparison={before,after,identity:'same',comparable:true};
  const view=draw(Compare,{now:sample,previous:sample,comparison});
  assert.match(view,/v1 → v2/);assert.match(view,/12 → 13/);
  const unknown=draw(Compare,{now:sample,previous:{...sample,comparable:false},comparison:{...comparison,comparable:false,identity:'unknown'}});
  assert.match(unknown,/不作直接对比/);assert.doesNotMatch(unknown,/1 → 1/);
  const gap=draw(CaptureGaps,{session:{startedAt:0,endedAt:15000,segments:[{startMs:0,endMs:5000,gap:'unknown'},{startMs:9000}]}});
  assert.match(gap,/5.0 s – 9.0 s/);
  assert.match(gap,/身份未核实/);
});
