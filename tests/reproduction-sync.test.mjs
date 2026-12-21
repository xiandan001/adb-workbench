import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {sampleClock,calibrate,playbackChunk} from '../electron/lib/reproduction-clock.cjs';
import {sessionClock,alignTrace,channelReader,createTrack} from '../src/shared/playbackTracks.js';

const session={status:'completed',startedAt:10000,endedAt:15000,durationLimitMs:30000,deviceId:'a',
  markers:[{at:12000,offsetMs:2000,videoOffsetMs:1500}]};
test('paired boot samples bound transport delay and reject drift or reboot',async()=>{
  const bootId=randomUUID(),wall=[9000,9040],mono=[1,41];
  const first=await sampleClock(()=> '9.00 8.73\n'+bootId,()=>wall.shift(),()=>mono.shift());
  assert.deepEqual(first,{bootId,offset:20,uncertainty:30,boot:9000});
  const last={...first,boot:19000,offset:40};
  assert.deepEqual(calibrate(first,last),{offset:30,uncertainty:41});
  assert.equal(calibrate(first,{...last,bootId:randomUUID()}),undefined);
  assert.equal(calibrate(first,{...last,offset:1200}),undefined);
  assert.equal(await sampleClock(()=> 'permission denied'),undefined);
});
test('trace auto-links only matching devices and clocks; manual anchors are digest-bound',()=>{
  const report={deviceId:'a',digest:'abc',correlation:{offset:5000,uncertainty:25},summary:{clock:'device-boot',startMs:6000,endMs:9000}};
  assert.equal(alignTrace(report,session).offset,-5000);
  assert.equal(alignTrace({...report,deviceId:'b'},session),undefined);
  const imported={...report,source:'import'};
  assert.equal(alignTrace(imported,session),undefined);
  assert.equal(alignTrace(imported,session,{digest:'other',offset:900}),undefined);
  assert.equal(alignTrace(imported,session,{digest:'abc',offset:900}).manual,true);
  assert.equal(alignTrace(report,{...session,startedAt:30000}),undefined);
  assert.equal(alignTrace(report,{...session,markers:[{at:0,offsetMs:0}]}),undefined);
  assert.equal(sessionClock(session).videoAnchor,500);
});
test('chunked event index carries UTF-8 across records, exposes gaps and moves in both directions',()=>{
  const file={name:'device-timeline.jsonl',label:'log'};
  const clock=sessionClock(session);
  const reader=channelReader(file,clock);
  const message=(ms,text)=>JSON.stringify({sourceTime:'host-receipt',at:session.startedAt+ms,offsetMs:ms,text});
  const bytes=new TextEncoder().encode([message(1210,'日志'),message(1400,'abc'),message(1410,'last'),'broken'].join('\n'));
  for(let i=0;i<bytes.length;i++)reader.feed(bytes.slice(i,i+1),i===bytes.length-1);
  assert.equal(reader.track.at(1200).next,1210);
  assert.equal(reader.track.at(1300).current.text,'日志');
  assert.equal(reader.track.at(1410).previous,1210);
  assert.equal(reader.track.at(1410).current.collapsed,1);
  assert.equal(reader.track.at(5000).current,null);
  assert.equal(reader.track.at(5000).partial,true);
  const trace=createTrack('trace','perfetto');
  trace.add(100,'slice',2500);
  assert.equal(trace.at(2500).current.text,'slice');
  assert.equal(trace.at(2700).current,null);
});
test('shortened track labels do not claim a gap; damaged input still does',()=>{
  const track=createTrack('device-timeline.jsonl','device');
  track.add(120,'a'.repeat(4096));
  assert.equal(track.at(120).current.previewShortened,true);
  assert.equal(track.at(120).current.text.length,280);
  assert.equal(track.at(120).partial,false);
  track.add(340,'short');
  assert.equal(track.at(340).current.previewShortened,false);
  track.gap();
  assert.equal(track.at(340).partial,true);
});
test('playback chunks are bounded and refuse active sessions, unknown files, changed copies and recordings',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-frames-')),path=join(dir,'timeline');
  const bytes=Buffer.alloc(400000);
  await writeFile(path,bytes);
  t.after(async()=>{await unlink(path);await rmdir(dir);});
  const store={filePath:async()=>path},name='device-timeline.jsonl';
  const manifest={...session,files:[{name,bytes:bytes.length},{name:'video.mp4',bytes:bytes.length}]};
  assert.equal((await playbackChunk(store,manifest,name,0)).bytes.length,262144);
  assert.equal((await playbackChunk(store,manifest,name,262144)).bytes.length,137856);
  for(const candidate of ['video.mp4','other.jsonl'])await assert.rejects(playbackChunk(store,manifest,candidate,0));
  await assert.rejects(playbackChunk(store,{...manifest,status:'recording'},name,0));
  await writeFile(path,'changed');
  await assert.rejects(playbackChunk(store,manifest,name,0));
});
