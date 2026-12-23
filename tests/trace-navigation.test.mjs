import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
import {alignTrace,replayPosition,traceRangeAt} from '../src/shared/playbackTracks.js';
import {watchIdeVerification} from '../src/shared/ideVerification.js';
import {traceCandidate} from '../src/shared/traceRetest.js';

const session={id:'v',deviceId:'x',startedAt:10000,endedAt:15000,durationLimitMs:30000,videoAnchorMs:200,markers:[]};
const trace={id:'t',deviceId:'x',digest:'abc',targetPid:123,correlation:{offset:5000,uncertainty:25},
  summary:{clock:'device-boot',startMs:6000,endMs:9000}};
const alignment=alignTrace(trace,session);
function renderTrace(name,args) {
  const source=readFileSync(new URL('../src/components/'+name+'.jsx',import.meta.url),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
  const {code}=transformSync(name+'.jsx',source,{jsx:{runtime:'classic'}});
  const nodes=[];
  const render=runInNewContext(code+';'+name,{
    React:{createElement:(type,props,...children)=>{const row={type,props,children};nodes.push(row);return row;}},
    useState:value=>[value,()=>{}],Settings2:'i',Activity:'i',Check:'i',Rocket:'i',Power:'i',MousePointer2:'i',Layers:'i',MemoryStick:'i',ClockAlert:'i',
    cloneElement:(type,props)=>({type,props}),SelectMenu:'menu',ApplicationPicker:'app',PerformanceTrace:'capture',
    RefreshCw:'i',Loader2:'i',Play:'i',FileInput:'i',ChevronDown:'i',Info:'i',CheckCircle2:'i',TriangleAlert:'i',
    tr:(key,x)=>key.replace('{0}',x?.[0]),useLocale(){},isDarkTheme:()=>true,displayDeviceId:item=>item.id,
    isHarmonyDevice:item=>item.id.startsWith('hdc:'),deviceStatusLabel:String
  });
  render(args);
  return (type,label)=>nodes.find(item=>item.type===type&&(!label||item.props?.ariaLabel===label||item.children.includes(label)));
}
test('02 one Android device is selected locally; no carryover of private options or guesses among peers',()=>{
  const a={id:'A',status:'device'},b={id:'B',status:'device'};
  const args={panel:{seconds:300,capture:{ownerId:'B',packageName:'app.old',rolling:true,trigger:true}},deviceNames:{}};
  const selected=renderTrace('PerfettoPage',{...args,devices:[a,{...b,id:'hdc:1'}]})('capture');
  assert.equal(selected.props.deviceId,'A');
  assert.equal(selected.props.panel.capture,undefined);
  assert.equal(selected.props.panel.seconds,10);
  const ambiguous=renderTrace('PerfettoPage',{...args,devices:[a,b]})('capture');
  assert.equal(ambiguous.props.online,false);
});
test('02 actual control transitions: auto to manual, rolling excludes costly options and boot clears overrides',()=>{
  let panel={seconds:10,scene:'frames'};
  const render=()=>renderTrace('PerformanceTraceControls',{panel,deviceId:'A',android:true,online:true,active:false,
    setPanel:value=>{panel=typeof value==='function'?value(panel):value;},theme:{button:{}},setError(){},scenario:{frames:'Frames',boot:'Boot'},
    capacity:{probe:{ready:true,sdk:34,sources:['linux.perf','android.heapprofd'],foregroundPackage:'app.test',recommendedSeconds:30}}});
  const time=()=>render()('menu','追踪时长').props;
  assert.equal(time().value,'auto');
  assert.equal(time().options[0].label,'自动 · 30 s');
  assert.equal(render()('app').props.placeholder,'自动 · app.test');
  time().onChange('20');
  assert.equal(time().value,'20');
  const field=label=>render()('label',label).children[0].props;
  field('滚动缓冲').onChange({target:{checked:true}});
  assert.equal(time().value,'300');
  assert.equal(field('调用栈采样').disabled,true);
  assert.equal(field('联合采证 · 录屏、日志与性能').disabled,true);
  assert.equal(field('异常触发保存').disabled,false);
  assert.equal(render()('button','Frames').props['aria-pressed'],true);
  const boot=render()('button','Boot');
  assert.equal(boot.props['aria-pressed'],false);
  boot.props.onClick();
  assert.equal(render()('button','Boot').props['aria-pressed'],true);
  assert.equal(panel.capture,undefined);
  assert.equal(time().value,'auto');
  assert.equal(render()('app').props.disabled,true);
});
test('24 reply cursor and reverse selection resolve exact boot timestamps independent of 100 ms display buckets',()=>{
  const at=traceRangeAt(trace,session,alignment,1542.125);
  assert.equal(at.startMs,6542.125);
  assert.equal(at.endMs,at.startMs);
  assert.equal(at.uncertainty,25);
  assert.deepEqual(traceRangeAt(trace,session,alignment,2900,1550),{
    id:'t',startMs:6550,endMs:7900,pid:123,manual:false,uncertainty:25});
  const focus={sessionId:'v',traceId:'t',startMs:at.startMs};
  assert.equal(replayPosition(trace,session,alignment,focus),1542.125);
  assert.equal(replayPosition(trace,session,alignment,{...focus,traceId:'other'}),undefined);
});
test('24 no links across missing data, clock or digest mismatches or out-of-range times',()=>{
  assert.equal(traceRangeAt(trace,session,alignment,4500),undefined);
  assert.equal(traceRangeAt(trace,session,null,2000),undefined);
  assert.equal(traceRangeAt(trace,session,{...alignment,digest:'x'},2000),undefined);
  const gap={...session,segments:[{gap:'different',startMs:1100,endMs:1400}]};
  assert.equal(traceRangeAt(trace,gap,alignment,1000,1600),undefined);
});
test('28 IDE reruns the approved trace only after matching build, deployment, launcher and binding',async t=>{
  const binding={id:'D1',generation:1,serverSession:'one',transportId:'4'};
  const args={binding,deviceId:'D1',packageName:'app.test'};
  const source={id:'baseline',digest:'proof',deviceId:'D1',packageName:'app.test',canRetest:true};
  const job={id:'build',deploy:true,deviceId:'D1',packageName:'app.test'};
  const next={id:'new',baselineId:'baseline',deviceId:'D1',packageName:'app.test'};
  const result={packageName:'app.test',activity:'app.test/.Main'};
  const launched={...job,result,stage:'completed',ended:10};
  const calls=[],events=[],messages=[];
  assert.ok(traceCandidate(source,{...binding,status:'device'},args.packageName));
  assert.ok(!traceCandidate(source,{...binding,status:'device'},'app.other'));
  assert.ok(!traceCandidate(source,{...binding,status:'offline'},args.packageName));
  let final,approved=false;
  globalThis.window={dispatchEvent:event=>events.push(event),electronAPI:{
    onWorkbenchActivity:()=>()=>{},deskIde:async()=>({ok:true,job:final}),
    perfTrace:async input=>{calls.push(input);return approved?{ok:true,result:next}:{ok:false,code:'consent'};}
  }};
  t.after(()=>{delete globalThis.window;});
  const run=()=>watchIdeVerification(job,{args,trace:source},{showToast:note=>messages.push(note)});
  for(const patch of [{stage:'failed'},{stage:'cancelled'},{deviceId:'D2'},{result:{...result,noLauncher:true}},
    {result:{...result,activity:'app.other/.Main'}}]){
    final={...launched,...patch};await run();
  }
  assert.equal(calls.length,0);
  final=launched;await run();
  assert.equal(events.length,0);
  approved=true;await run();
  assert.deepEqual(calls.at(-1),{action:'retest',id:'baseline',digest:'proof',deviceId:'D1',packageName:'app.test',binding});
  assert.equal(events.length,1);
  assert.equal(events[0].detail.job,next);
});
