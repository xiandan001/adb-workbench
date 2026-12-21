import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createReproductionStore} from '../electron/lib/reproduction-store.cjs';
import {createReceipt,MAX_TIMELINE_BYTES,BLOCK_BYTES} from '../electron/lib/reproduction-receipt.cjs';
import {readMarkerNeighborhood} from '../electron/lib/reproduction-neighborhood.cjs';
import {inspect} from '../electron/lib/reproduction-insights.cjs';
import {playbackChunk} from '../electron/lib/reproduction-clock.cjs';
import {channelReader,sessionClock} from '../src/shared/playbackTracks.js';

const log='device.log',timeline='device-timeline.jsonl',epoch=1760000000000;
async function fixture(t,data,markerMs){
  const root=await fs.mkdtemp(join(tmpdir(),'awb-receipts-'));
  const store=createReproductionStore(join(root,'sessions')),id=randomUUID();
  const marker={id:randomUUID(),at:epoch+markerMs,offsetMs:markerMs,videoOffsetMs:markerMs,note:'late'};
  const session={schemaVersion:1,id,status:'completed',deviceId:'fixture',title:'synthetic',markers:[marker],
    startedAt:epoch,endedAt:epoch+300000,durationLimitMs:300000,selection:{video:true},warnings:[],files:[]};
  const dir=await store.create(session);
  const paths={[log]:join(dir,log),[timeline]:join(dir,timeline)};
  t.after(async()=>{
    for(const name of [timeline,log,'manifest.json'])await fs.rm(join(dir,name),{force:true});
    await fs.rmdir(dir);await fs.rmdir(store.root);await fs.rmdir(root);
  });
  await fs.writeFile(paths[log],data,{flag:'wx'});
  let tick=0;
  const sink=createReceipt({now:()=>epoch+tick,offset:()=>tick,appendJsonl:(block,max)=>store.appendJsonl(id,timeline,block,max)});
  const file={name:timeline,label:'timeline'};
  session.files=[file,{name:log,label:'raw',bytes:data.length,truncated:false}];
  return {paths,store,session,file,
    write(bytes,ms){tick=ms;sink.write(bytes);},
    async end(){Object.assign(file,await sink.end());await store.save(session);},
    nearby:async()=>(await readMarkerNeighborhood(store,session,marker.id)).sources.find(s=>s.name===timeline)};
}

for(const chunk of [100,16384])test('five minutes of 100 KiB/s keep the last exception aligned: '+chunk+' byte chunks',async t=>{
  const rate=100*1024,stamp=298000;
  const line=text=>('08-03 08:15:00.000 1234 5678 '+text).padEnd(99,'x')+'\n';
  const raw=Buffer.alloc(rate*300,line('I Demo: '));
  raw.write(line('E Late: Permission Denial: last'),rate*298);
  const h=await fixture(t,raw,stamp);
  for(let pos=0;pos<raw.length;pos+=chunk){
    const block=raw.subarray(pos,pos+chunk);
    h.write(block,Math.floor((pos+block.length)*1000/rate));
  }
  await h.end();
  assert.equal(h.file.truncated,false);
  assert.ok(h.file.bytes<MAX_TIMELINE_BYTES);
  const review=await inspect(h.paths);
  assert.equal(review.lines,raw.length/100);
  assert.deepEqual(review.incomplete,[]);
  const hit=review.findings[0];
  assert.equal(hit.tag,'Late');
  assert.ok(hit.offsetMs>=stamp&&hit.offsetMs<=stamp+160);
  const near=await h.nearby();
  assert.ok(near.entries.some(row=>row.text.includes('Permission Denial: last')));
  assert.ok(near.scannedBytes<MAX_TIMELINE_BYTES);
  const reader=channelReader(h.file,sessionClock(h.session));
  for(let start=0;start<h.file.bytes;){
    const {bytes}=await playbackChunk(h.store,h.session,timeline,start);
    start+=bytes.length;reader.feed(bytes,start===h.file.bytes);
  }
  assert.match(reader.track.at(hit.offsetMs).current.text,/Permission Denial: last/);
  assert.equal(reader.track.at(300000).current.ms,300000);
});

test('indexed UTF-8 fragments, raw mismatches and truncated receipts never retime later lines',async t=>{
  const data=Buffer.from('测试 Permission Denial: first\r\nPermission Denial: second\nPermission Denial: last\n');
  const second=data.indexOf('\n')+1,third=data.indexOf('\n',second)+1;
  const h=await fixture(t,data,31000);
  h.write(data.subarray(0,1),0);
  h.write(data.subarray(1,second),200);
  h.write(data.subarray(second,third),15000);
  h.write(data.subarray(third),31000);
  await h.end();
  const times=async()=>(await inspect(h.paths)).findings.map(item=>item.offsetMs);
  assert.deepEqual(await times(),[200,15000,31000]);
  const rows=(await fs.readFile(h.paths[timeline],'utf8')).trimEnd().split('\n');
  assert.equal(rows.map(row=>JSON.parse(row).text).join(''),data.toString());
  const near=await readMarkerNeighborhood(h.store,h.session,null,200);
  assert.match(near.sources.find(item=>item.name===timeline).entries[0].text,/^测试/);
  const changed=Buffer.from(data);
  changed[third+changed.subarray(third).indexOf('last')]=76;
  await fs.writeFile(h.paths[log],changed);
  assert.deepEqual(await times(),[200,15000,null]);
  assert.equal((await h.nearby()).malformed,1);
  await fs.writeFile(h.paths[log],data);
  await fs.writeFile(h.paths[timeline],rows[0]);
  assert.deepEqual(await times(),[200,null,null]);
  assert.deepEqual((await inspect(h.paths)).incomplete,[timeline]);
});

test('a raw block boundary never corrupts an independently read multi-byte character',async t=>{
  const data=Buffer.from('a'.repeat(BLOCK_BYTES-2)+'🟢测试');
  const h=await fixture(t,data,4200);
  h.write(data,4200);
  await h.end();
  const near=await h.nearby();
  assert.ok(near.entries.some(entry=>entry.text==='🟢测试'));
  assert.deepEqual((await inspect(h.paths)).incomplete,[]);
});
