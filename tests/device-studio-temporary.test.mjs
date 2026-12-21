import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as studio from '../src/shared/deviceStudio.js';

const source = fs.readFileSync(new URL('../src/components/device-studio/Compare.jsx',import.meta.url),'utf8');
const {sourceChoices,readChoice}=new Function('tr','formatDateTime','isReadable','labelFor','targetKey','listStudioData','requestReading',
  source.slice(source.indexOf('function sourceChoices'),source.indexOf('export function Compare'))+';return {sourceChoices,readChoice};')(
  s=>s, String, studio.isReadable, studio.labelFor, studio.targetKey, assert.fail, assert.fail);
const row = {id:'QA',transport:'adb',status:'device',generation:1,transportId:'3',serverSession:'a'};
const first = {at:10,platform:'android',metrics:{cpu:0}}, second = {at:20,platform:'android',metrics:{cpu:42}};

test('one device, no archive: both in-memory samples are selectable and do not trigger a device or disk read',async()=>{
  const pair={key:studio.targetKey(row),baseline:first,latest:second};
  const choices=sourceChoices([row],{},null,pair);
  const temporary=choices.filter(item=>item.sample);
  assert.equal(temporary.length,2);
  assert.deepEqual(await Promise.all(temporary.map(readChoice)),[first,second]);
  assert.equal(sourceChoices([{...row,generation:2}],{},null,pair).some(item=>item.sample),false);
});

test('single-device UI guides both captures, auto-compares and repins without archive reads or writes',async()=>{
  const { transformSync }=await import('rolldown/utils');
  const code=transformSync('view.jsx',source.slice(source.indexOf('function sourceChoices'),source.indexOf('export function Templates')).replace('export function Compare','function Compare'),{
    jsx:{runtime:'classic',pragma:'jsx'}
  }).code;
  const view=new Function('tr','formatDateTime','isReadable','labelFor','targetKey','listStudioData','requestReading',
    'React','useMemo','useLocale','useState','jsx','ChoiceMenu','ArrowRight','diffSnapshots',code+';return Compare;')(
    s=>s,String,studio.isReadable,studio.labelFor,studio.targetKey,assert.fail,assert.fail,{Fragment:'fragment'},
    fn=>fn(),()=>{},value=>[value,()=>{}],(type,props,...children)=>({type,props,children}),'select','icon',studio.diffSnapshots);
  const panel=fs.readFileSync(new URL('../src/components/device-studio/Panel.jsx',import.meta.url),'utf8');
  const take=panel.slice(panel.indexOf('  const capture ='),panel.indexOf('  const apply ='));
  const token=studio.targetKey(row);
  let samples={},reads=0;
  const read=async()=>({...([first,second,first][reads++]),ok:true});
  const capture=new Function('run','live','row','requestReading','setSamples','devices','targetKey','isReadable',
    'token','asset','sessionSample','recordLedger',take+';return capture;')(fn=>fn(),true,row,read,fn=>{samples=fn(samples);},
    [row],studio.targetKey,studio.isReadable,token,'',studio.sessionSample,assert.fail);
  const nodes=item=>Array.isArray(item)?item.flatMap(nodes):item?.type?[item,...nodes(item.children)]:[item];
  const render=()=>nodes(view({row,devices:[row],names:{},live:true,pair:samples[token],capture,
    pin:()=>{samples[token]=studio.sessionSample(samples[token],row,samples[token].latest,true);}}));
  const click=label=>render().find(n=>n?.type==='button'&&n.children.includes(label)).props.onClick();
  assert.ok(render().includes('先采集基准快照，操作设备后再采集一次。'));
  assert.match(render().find(n=>n?.type==='button'&&n.children.includes('采集基准快照')).props.className,/\bwb-primary\b/);
  await click('采集基准快照');
  assert.ok(render().includes('基准已固定。操作设备后再采集一次，即可查看变化。'));
  await click('采集并对比');
  assert.match(render().find(n=>n?.type==='input'&&n.props.type==='text').props.className,/\bwb-field\b/);
  const cells=()=>render().filter(n=>n?.type==='td').map(n=>n.children[0]);
  assert.deepEqual(cells().slice(0,3),['CPU %',0,42]);
  await click('将最新快照设为基准');
  assert.deepEqual(cells(),[]);
  await click('采集并对比');
  assert.deepEqual(cells().slice(0,3),['CPU %',42,0]);
  assert.equal(reads,3);
});

test('capturing again preserves a pinned baseline until repinned, and never inherits another connection',()=>{
  const a=studio.sessionSample(null,row,first);
  const b=studio.sessionSample(a,row,second);
  assert.equal(a.baseline,first);assert.equal(b.baseline,first);assert.equal(b.latest,second);
  const c=studio.sessionSample(b,row,second,true);
  assert.equal(c.baseline,second);
  for(const patch of [{id:'B'},{generation:2},{transportId:'4'},{serverSession:'b'}]){
    assert.equal(studio.sessionSample(b,{...row,...patch},second).baseline,second);
  }
});
