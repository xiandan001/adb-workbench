import test from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode-generator';
import {createConnectionTracker,labelContents} from '../src/shared/deviceLedger.js';
import {environmentFields,profileDiff,diffSnapshots,describeHealth} from '../src/shared/deviceStudio.js';
import {inspectPixels,compareLayout} from '../src/shared/deviceVision.js';
import {createStudio} from '../electron/lib/device-studio.cjs';
import {publicLayout} from '../electron/lib/device-studio-probe.cjs';

const a={id:'test-A',model:'fixture',transport:'adb',transportId:'1',generation:1,serverSession:'local',status:'device',
  proof:{assetKey:'asset:'+'a'.repeat(64),version:'1'}};
const b={...a,id:'test-B',transportId:'2',proof:{assetKey:'asset:'+'b'.repeat(64),version:'2'}};

test('P08 identical display models stay separate; delayed proof and repeated generation do not invent disconnects',async()=>{
  const rows=[];
  const update=createConnectionTracker((asset,type,{patch})=>rows.push([asset,type,patch?.build]));
  await update([a,b],1000);
  await update([{...a,proof:null},b],4000);
  await update([{...a,status:'unconfirmed'},b],6000);
  await update([a,b],7500);
  assert.deepEqual(rows,[[a.proof.assetKey,'connect','1'],[b.proof.assetKey,'connect','2']]);
  const replug={...a,transportId:'5',generation:3,proof:{...a.proof,version:'3'}};
  await update([replug,b],8200);
  await update([b],9500);
  await update([replug,b],12000);
  assert.deepEqual(rows.slice(2),[[a.proof.assetKey,'channels','3'],[a.proof.assetKey,'disconnect',undefined],[a.proof.assetKey,'connect','3']]);
});

test('P09 missing values, isolated spikes and widely separated samples do not create a sustained warning',()=>{
  const samples=[0,1,2,3].map(i=>({metrics:{cpu:85,memory:null,temperature:null,storage:null},at:i*12000}));
  assert.deepEqual(describeHealth(samples),[]);
  samples[3].metrics.cpu=99;
  assert.deepEqual(describeHealth(samples),[]);
  samples.forEach((s,i)=>{s.metrics.cpu=91;s.metrics.memory=40+i*3;});
  assert.equal(describeHealth(samples).length,2);
  samples[3].at=270000;
  assert.deepEqual(describeHealth(samples),[]);
  assert.equal(describeHealth([{metrics:{storage:98,thermal:93,temperature:47},wifiDbm:-87,incidents:{crash:1,anr:0}}],4).length,6);
});

test('P10 stale targets stop independently; prior approval cannot follow a replacement channel',async()=>{
  const commands=[];
  let stale=false;
  const api=createStudio({
    resolve:(_id,{deviceRef})=>{if(stale&&deviceRef===b)throw Error();return deviceRef;},
    adb:async(args,opts)=>{commands.push([args,opts.deviceRef]);return {ok:true};},
    capture:async ref=>{if(ref===b)stale=true;return {width:400,height:800};},
    membership:()=>({activated:true}),approve:()=>true,
  });
  const result=await api.apply({targets:[a,b],action:{type:'tap',points:[.5,.3]}},()=>true);
  assert.equal(commands.length,1);
  assert.equal(commands[0][1],a);
  assert.deepEqual(commands[0][0].slice(-2),['200','240']);
  assert.equal(result.results[0].ok,true);
  assert.equal(result.results[1].code,'CHANGED');
});

test('P12 copied template is an explicit allowlist with no identifiers, accounts, secrets or process data',()=>{
  const input={platform:'android',info:{model:'same',board:'series',product:'panel',serial:'secret',credentials:'secret'},
    settings:{font_scale:1.1,screen_brightness:224,adb_enabled:1,saved_account:'secret',password:'secret'},
    packages:[['org.demo.fixture','27','secret']],metrics:{session:{private:'secret'}},proof:a.proof};
  const safe=environmentFields(input);
  assert.deepEqual(safe,{platform:'android',info:{model:'same',board:'series',product:'panel'},
    settings:{font_scale:1.1,screen_brightness:224},packages:[['org.demo.fixture','27']]});
  const changed={...safe,info:{...safe.info,board:'other'},settings:{font_scale:1.2}};
  const result=profileDiff(safe,changed);
  assert.equal(result.compatible,false);
  assert.equal(result.fields.some(row=>row.writable),false);
  assert.equal(profileDiff(safe,{...changed,info:safe.info}).fields.filter(row=>row.writable).length,1);
});

test('P18 cross-version records retain zero values and flag unavailable services and package versions',()=>{
  const before={info:{build:'yesterday'},metrics:{cpu:0},services:['one'],packages:[['app','1'],['other','2']]};
  const after={info:{build:'today'},metrics:{cpu:null},services:[],packages:[['app',''],['extra','2']]};
  const rows=diffSnapshots(before,after);
  const cpu=rows.find(row=>row.group==='metrics');
  assert.equal(cpu.before,0);assert.equal(cpu.unknown,true);
  assert.equal(rows.find(row=>row.group==='services').unknown,true);
  assert.equal(rows.find(row=>row.label==='app').unknown,true);
  assert.equal(rows.find(row=>row.group==='system').unknown,false);
});

test('P30 normalized geometry works across sizes and languages, with missing, truncated, moved and ambiguous controls',()=>{
  const xml=(text,bounds)=>'<node resource-id="fixture:id/name" text="'+text+'" bounds="'+bounds+'"/>';
  const first=publicLayout(xml('中英测试','[0,0][100,50]'),200,100);
  const same=publicLayout(xml('Settings','[0,0][200,100]'),400,200);
  assert.deepEqual(compareLayout(first,same),[]);
  const altered=publicLayout(xml('設定…','[80,0][280,100]'),400,200);
  assert.deepEqual(compareLayout(first,altered).map(row=>row.code),['moved','truncated']);
  assert.deepEqual(compareLayout(first,[...same,...altered]),[]);
  assert.equal(compareLayout(first,[{id:'changed'}])[0].code,'missing');
  const before=new Uint8ClampedArray(16*8*4),after=before.slice();after.fill(255,0,16*4);
  assert.equal(inspectPixels(before,after,16,8,[{left:0,top:0,right:1,bottom:.125}]).count,0);
  assert.equal(inspectPixels(before,after,16,8).count,16);
});

test('P33 assets omit private remarks by default; opt-in code stays offline and bounded with Unicode metadata',()=>{
  const profile={model:'QA',owner:'TEAM-HIDDEN',holder:'USER-HIDDEN',location:'LAB-HIDDEN',build:'DEMO',label:'屏幕 A'};
  const events=[{type:'repair',note:'MAINT-HIDDEN',at:1}];
  const make=include=>labelContents(profile,events,include,'Asset: A1',String);
  assert.doesNotMatch(make(false),/HIDDEN/);
  assert.match(make(true),/USER-HIDDEN/);
  assert.match(make(true),/MAINT-HIDDEN/);
  profile.model='🙂'.repeat(1000);
  QRCode.stringToBytes=QRCode.stringToBytesFuncs['UTF-8'];
  const qr=QRCode(0,'M');
  qr.addData(make(true));qr.make();
  assert.ok(qr.getModuleCount()>0);
  assert.ok(Buffer.byteLength(make(true))<=2110);
});
