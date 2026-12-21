import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import { analyzeApk, apkDiff } from '../src/shared/studioApk.js';
import { avcReader } from '../src/shared/studioAvc.js';
import { inspectPixels, compareLayout } from '../src/shared/deviceVision.js';
import { createConnectionTracker } from '../src/shared/deviceLedger.js';
import { profileDiff, diffSnapshots, describeHealth, requestReading, stableKey } from '../src/shared/deviceStudio.js';

const row={id:'example',transport:'adb',generation:2,transportId:'1',serverSession:'session',status:'device',
  proof:{assetKey:'asset:'+'a'.repeat(64),version:'1'}};

test('history uses unique proof, deduplicates USB + TCP, and throttles periodic writes',async()=>{
  const rows=[],observe=createConnectionTracker(async(...args)=>rows.push(args));
  const second={...row,id:'endpoint',transportId:'2'};
  await observe([{...row,proof:null}],0);
  await observe([row,second],100);
  await observe([{...row,channels:[row,second]}],1000);
  await observe([row],2000);
  await observe([row],4000);
  await observe([row],64000);
  await observe([],68000);
  assert.deepEqual(rows.map(item=>item[1]),['connect','channels','heartbeat','disconnect']);
  assert.equal(stableKey({...row,linkState:'conflict'}),'');
  assert.equal(stableKey({...row,proof:{assetKey:'bogus'}}),'');
});

test('health, metadata, package changes and safe template comparison keep unavailable values distinct',()=>{
  const samples=[0,1,2,3].map(n=>({metrics:{cpu:90,memory:65+3*n},at:12000*n}));
  assert.equal(describeHealth(samples).length,2);
  const a={platform:'android',info:{product:'p',model:'X'},metrics:{cpu:null},settings:{font_scale:1},
    packages:[['a','1'],['b','2']],services:['blue']};
  const b={...a,metrics:{cpu:0},settings:{font_scale:1.2},packages:[['a','2']],services:['green']};
  const changes=diffSnapshots(a,b);
  assert.equal(changes.filter(entry=>entry.group==='packages').length,2);
  assert.equal(changes.filter(entry=>entry.group==='services').length,2);
  assert.equal(changes.find(entry=>entry.group==='metrics').unknown,true);
  assert.equal(profileDiff(a,b).fields[0].writable,true);
  assert.equal(profileDiff(a,{...b,platform:'harmony'}).fields[0].writable,false);
  assert.equal(profileDiff(a,{...b,info:{product:'other'}}).fields[0].writable,false);
});
test('visible card probes coalesce and bound aggregate concurrency',async()=>{
  const before=globalThis.window;
  let count=0,active=0,peak=0;
  globalThis.window={electronAPI:{studioProbe:async()=>{
    count++;active++;peak=Math.max(active,peak);
    await new Promise(resolve=>setTimeout(resolve,4));active--;return {ok:true};
  }}};
  try{
    const ids=Array.from({length:12},(_,i)=>({...row,id:String(i)}));
    const pending=ids.flatMap(item=>[requestReading(item,'metrics'),requestReading(item,'metrics')]);
    const skipped=requestReading(row,'metrics',()=>false);
    assert.ok((await pending[0]).ok);
    await Promise.all(pending);
    assert.equal(count,12);assert.equal(peak,3);assert.equal((await skipped).cancelled,true);
  }finally{globalThis.window=before;}
});
test('pixel masks suppress animation, while changed and black regions remain discoverable',()=>{
  const full=new Uint8ClampedArray(8*8*4).fill(255), test=full.slice();
  test.fill(0,0,8*4);
  const result=inspectPixels(full,test,8,8);
  assert.equal(result.count,8);
  assert.ok(result.regions.length);
  const masked=inspectPixels(full,test,8,8,[{left:0,right:1,top:0,bottom:1/8}]);
  assert.equal(masked.count,0);assert.equal(masked.total,56);
  assert.equal(inspectPixels(full,test.fill(0),8,8).black,true);
  assert.throws(()=>inspectPixels(full,test,90000,90000));
  const base=[{id:'a',length:2,x:.4,y:.6},{id:'b'}];
  assert.deepEqual(compareLayout(base,[{id:'a',length:0,x:.5,y:.6,truncated:true}]).map(row=>row.code),
    ['moved','truncated','empty','missing']);
  assert.equal(compareLayout(undefined,base),null);
});
test('Annex B parser handles fragmented start codes and retains intra-frame slices',()=>{
  const stream=new Uint8Array([0,0,0,1,0x67,0x42,0,0x1f, 0,0,1,0x68,10, 0,0,0,1,0x65,128, 0,0,1,0x65,64,
    0,0,1,0x41,128, 0,0,1,0x41,128, 0,0,1,0x41,128]);
  for(let length=1;length<=stream.length;length++){
    const units=[],push=avcReader(unit=>units.push(unit));
    for(let start=0;start<stream.length;start+=length)push(stream.slice(start,start+length));
    assert.equal(units.length,2);
    assert.equal(units[0].codec,'avc1.42001f');
    assert.equal(units[0].key,true);assert.equal(units[1].key,false);
    assert.equal(units[0].data.length,24);
  }
});
function binaryManifest(){
  const values=['manifest','package','com.lab.fixture','versionCode','uses-permission','name','android.permission.CAMERA'];
  const bytes=Buffer.alloc(1024);
  let pos=0;
  const word=value=>{bytes.writeUInt16LE(value,pos);pos+=2;};
  const dword=value=>{bytes.writeUInt32LE(value>>>0,pos);pos+=4;};
  word(3);word(8);dword(0);
  const strings=values.map(s=>Buffer.from([s.length,s.length,...Buffer.from(s),0]));
  const length=strings.reduce((sum,b)=>sum+b.length,0);
  const start=28+4*values.length,size=start+length;
  word(1);word(28);dword(size);dword(values.length);dword(0);dword(256);dword(start);dword(0);
  let offset=0;
  for(const str of strings){dword(offset);offset+=str.length;}
  for(const str of strings){str.copy(bytes,pos);pos+=str.length;}
  function node(id,attrs){
    word(attrs?0x102:0x103);word(16);dword(attrs?36+20*attrs.length:24);
    dword(1);dword(-1);dword(-1);dword(id);
    if(!attrs)return;
    word(20);word(20);word(attrs.length);word(0);dword(0);
    for(const [key,value,type=3] of attrs){
      dword(-1);dword(key);dword(-1);dword((type<<24)+8);dword(value);
    }
  }
  node(0,[[1,2],[3,45,16]]);node(4,[[5,6]]);node(4);node(0);
  bytes.writeUInt32LE(pos,4);
  return bytes.slice(0,pos);
}
test('ZIP analysis reads binary manifest, permissions, ABI and per-file size differences without inflating assets',async()=>{
  const raw={'AndroidManifest.xml':binaryManifest(),'classes.dex':new Uint8Array(123),'lib/arm64-v8a/libcore.so':new Uint8Array(700)};
  const a=await analyzeApk(new Blob([zipSync(raw)]));
  assert.equal(a.packageName,'com.lab.fixture');
  assert.equal(a.versionCode,'45');
  assert.deepEqual(a.permissions,['android.permission.CAMERA']);
  assert.deepEqual(a.abis,['arm64-v8a']);
  assert.match(a.xml,/uses-permission/);
  const b=await analyzeApk(new Blob([zipSync({...raw,'classes.dex':new Uint8Array(456),'assets/doc':new Uint8Array(2)})]));
  assert.deepEqual(apkDiff(a,b).map(r=>r.change).sort(),['added','changed']);
  await assert.rejects(analyzeApk(new Blob([zipSync({'bad.file':new Uint8Array(1)})])));
  await assert.rejects(analyzeApk(new Blob([zipSync({'AndroidManifest.xml':new Uint8Array(4)})])));
});
