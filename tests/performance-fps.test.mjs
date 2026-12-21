import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {measureForeground,measuredFps,displayRefreshRate} from '../electron/lib/performance-fps.mjs';
import {inspect} from '../electron/lib/reproduction-insights.cjs';
import {createEvidenceTimeline} from '../electron/lib/evidence-timeline.cjs';
import {sessionClock,channelReader} from '../src/shared/playbackTracks.js';

const gfx=(total,pid=42,since=10)=>[
  'Graphics info for pid '+pid+' [com.demo]',
  'Stats since: '+since+'ns',
  'Total frames rendered: '+total,
  'Janky frames: 1',
  'Flags,IntendedVsync,FrameInterval,',
  '0,20000,16666667,',
  '---PROFILEDATA---'
].join('\n');
const old={fps:{foreground:{fps:60,state:'low_frequency',frames:0},surfaceFlinger:{fps:60,state:'refresh_rate',refreshRate:60}}};

test('bound snapshot worker separates capture baselines and never promotes display Hz to composition FPS',async()=>{
  const file=new URL('../electron/lib/performance-worker.cjs',import.meta.url);
  const actual=createRequire(file),port=new EventEmitter();
  let at=0,total=0;
  const execFile=(_command,args,_opts,done)=>{
    assert.deepEqual(Array.from(args.slice(0,2)),['-t','5']);
    const output=args.includes('window')?'mCurrentFocus=Window{a u0 com.demo/.Main}':
      args.includes('gfxinfo')?gfx(total):args.includes('SurfaceFlinger')?'16666667\n':'';
    queueMicrotask(()=>done(null,output,''));
    return {};
  };
  runInNewContext(await readFile(file,'utf8'),{require(name){
    if(name==='worker_threads')return {parentPort:port};
    if(name==='child_process')return {execFile};
    if(name==='./performance-fps.mjs')return {measureForeground:(...args)=>measureForeground(...args,at)};
    return actual(name);
  }});
  const read=async(captureId,generation=1)=>{
    at+=5000;total+=150;
    const response=Promise.withResolvers();
    port.postMessage=response.resolve;
    port.emit('message',{action:'snapshot',id:at,deviceId:'board',captureId,deviceRef:{transport:'adb',transportId:'5',generation}});
    const result=await response.promise;
    assert.ok(result.ok,result.error);
    return result.snapshot.fps;
  };
  const first=await read('one');
  assert.equal(first.foreground.fps,null);
  assert.equal(first.surfaceFlinger.fps,null);
  assert.equal(first.surfaceFlinger.refreshRate,60);
  assert.equal((await read('one')).foreground.fps,30);
  assert.equal((await read('two')).foreground.fps,null);
  assert.equal((await read('two',2)).foreground.fps,null);
});

test('gfxinfo uses frame deltas over actual elapsed time, not the nominal frame period',()=>{
  const counters=new Map();
  const read=(at,dump,scope='capture/1/com.demo')=>measureForeground(counters,'board',scope,dump,at);
  const initial=read(1500,gfx(900));
  assert.equal(initial.targetFps,60);
  assert.equal(initial.fps,null);
  assert.equal(read(6500,gfx(900)).fps,null);
  const active=read(12750,gfx(1050));
  assert.equal(active.frames,150);
  assert.equal(active.fps,24);
  assert.equal(measuredFps(active),24);
  assert.equal(read(15000,gfx(2)).fps,null);
  assert.equal(read(20000,gfx(500,43)).fps,null);
  assert.equal(read(25000,gfx(600,43,20)).fps,null);
  assert.equal(read(30000,gfx(700,43,20),'capture/2/com.demo').fps,null);
  assert.equal(read(35000,'not available').fps,null);
  assert.equal(read(40000,gfx(900)).fps,null);
  assert.equal(read(40000,gfx(920)).fps,null);
});

test('historical targets never enter the measured minimum; surface refresh stays in Hz',async t=>{
  assert.equal(measuredFps(old.fps.foreground),null);
  assert.equal(measuredFps(old.fps.surfaceFlinger),null);
  assert.equal(measuredFps({fps:60,frames:0}),null);
  assert.equal(displayRefreshRate(old.fps.surfaceFlinger),60);
  const root=await mkdtemp(join(tmpdir(),'repro-fps-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'performance.jsonl');
  const analyze=async snapshots=>{
    await writeFile(path,snapshots.map((snapshot,n)=>JSON.stringify({snapshot,offsetMs:n*5000})).join('\n'));
    return (await inspect({'performance.jsonl':path})).metrics;
  };
  const original=await analyze([old]);
  assert.equal(original.fps,undefined);
  assert.equal(original.refreshRate.peak,60);
  assert.equal(original.refreshRate.unit,'Hz');
  const measured=await analyze([old,{fps:{foreground:{fps:72,frames:360,state:'active'}}}]);
  assert.equal(measured.fps.n,1);
  assert.equal(measured.fps.peak,72);
  assert.equal(measured.fps.offsetMs,5000);
});

test('import and regression cannot use legacy placeholders as a 60 FPS baseline',async()=>{
  const current={fps:{foreground:{state:'active',fps:30,frames:150}}};
  const data=[old,current].map(snapshot=>JSON.stringify({snapshot})).join('\n');
  const {events}=await createEvidenceTimeline({type:'reproduction',info:{markers:[],files:[{name:'performance.jsonl'}]},
    entries:new Map([['evidence/performance.jsonl',{kind:'text',bytes:data.length}]]),readText:async()=>data});
  assert.deepEqual(events.map(item=>item.metrics.fps),[null,30]);
  const file=new URL('../electron/lib/regression-report.cjs',import.meta.url);
  const actual=createRequire(file);
  const context={module:{exports:{}},require(name){
    if(name==='./baseline-index.cjs')return {createBaselineIndex:()=>({})};
    if(['./localization.cjs','./performance-fps.mjs'].includes(name))return actual(name);
    return {};
  }};
  runInNewContext(await readFile(file,'utf8'),context);
  const diff=context.comparePerformance(old,current);
  assert.equal(diff.metrics[0].before,null);
  assert.equal(diff.metrics[0].after,30);
  assert.equal(diff.warnings.length,0);
  assert.equal(context.comparePerformance(current,old).metrics.length,0);
});

test('performance reports and the fallback reader do not count display refresh as composition FPS',async()=>{
  const file=new URL('../electron/lib/performance-monitor.cjs',import.meta.url);
  const actual=createRequire(file);
  const context={module:{exports:{}},require(name){
    if(['./localization.cjs','./performance-fps.mjs'].includes(name))return actual(name);
    return {};
  }};
  runInNewContext(await readFile(file,'utf8'),context);
  const report=context.buildPerformanceReport('board',[old],{ok:false,skipped:true});
  assert.match(report,/60.0 Hz/);
  assert.doesNotMatch(report,/60.0 FPS/);
  const latency=text=>context.parseSurfaceLatency('board','com.demo','16666667\n'+text);
  assert.equal(latency('1 1000000 3').fps,null);
  assert.equal(latency('1 1000000 3\n2 9223372036854775807 4').fps,null);
  assert.equal(latency('2 2000000 4\n3 42000000 5').fps,25);
});

test('replay shows nested measured FPS, keeps five-second samples and drops them across gaps',()=>{
  const clock=sessionClock({startedAt:1000,endedAt:18000,markers:[],segments:[{startMs:0,endMs:6500,gap:'disconnected'},{startMs:8000}]});
  const reader=channelReader({name:'performance.jsonl'},clock);
  const data=[{offsetMs:0,snapshot:old},{offsetMs:5300,snapshot:{fps:{foreground:{state:'active',fps:30,frames:150}}}}];
  reader.feed(new TextEncoder().encode(data.map(row=>JSON.stringify(row)).join('\n')),true);
  const line=reader.track.at(5200).current.text;
  assert.match(line,/60 Hz/);
  assert.doesNotMatch(line,/FPS/);
  assert.match(reader.track.at(6300).current.text,/FPS 30/);
  assert.equal(reader.track.at(6500).current,null);
  assert.equal(reader.track.at(8100).current,null);
});
