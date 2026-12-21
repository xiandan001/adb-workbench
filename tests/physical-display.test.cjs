const test=require('node:test');
const assert=require('node:assert/strict');
const detector=()=>require('../electron/lib/physical-display.mjs');
const config={x:5,y:10,width:90,height:85,mask:[40,40,12,15],rotation:0,exposure:0,uncertaintyMs:100,dynamic:false,freezeMs:3000};
function sample(kind='normal'){
  const data=new Uint8Array(160*90);
  for(let i=0;i<data.length;i++){
    const x=i%160,y=Math.floor(i/160);
    const level=kind==='black'?1:kind==='dim'?29:kind==='noise'?(x+y)%2*240:140+(x%20);
    data[i]=kind==='occluded'?0:y<6?110:level;
  }
  return data;
}
function run(kind,source='camera',patch={}){
  const {calibrate,observe}=detector();
  const profile=calibrate(source,{...config,...patch},sample());
  let previous;
  for(let i=0;i<=4;i++)previous=observe(profile,{at:i*1000,pixels:sample(kind)},previous);
  return previous;
}
test('AC20-1: camera black with healthy screen suggests physical inspection, capture cannot prove panel',()=>{
  const {jointVerdict}=detector();
  const camera=run('black'),screen=run('normal','screen');
  assert.equal(jointVerdict({camera,screen}),'physical-path');
  assert.equal(jointVerdict({capture:run('normal','capture')}),'unverified');
  assert.equal(jointVerdict({screen}),'unverified');
  assert.equal(jointVerdict({camera,screen:{...screen,at:50000}}),'unaligned');
});
test('AC20-2: freeze requires expected motion and time; occlusion, invalid calibration, loss and masks stay distinct',()=>{
  const {observe,calibrate,maskPixels}=detector();
  assert.equal(run('normal').status,'normal');
  assert.equal(run('normal','camera',{dynamic:true}).status,'freeze');
  assert.equal(run('normal','camera',{dynamic:true,freezeMs:9000}).status,'normal');
  assert.equal(run('occluded').status,'occluded');
  const camera=calibrate('camera',config,sample());
  const shifted=sample();shifted.fill(240,0,160*6);
  assert.equal(observe(camera,{at:10,pixels:shifted}).status,'calibration');
  assert.equal(observe(camera,{at:20,signal:false}).status,'no-signal');
  assert.throws(()=>calibrate('other',config,sample()));
  assert.throws(()=>calibrate('camera',{...config,width:0},sample()));
  const masked=maskPixels(sample(),config);
  assert.equal(masked[0],0);
  assert.equal(masked[45*160+70],0);
  assert.ok(masked[45*160+20]>0);
});
test('AC20-3: labelled synthetic confusion matrix, misses, false alerts and low confidence',()=>{
  const matrix={},falseAlerts=[],misses=[],uncertain=[];
  for(const [label,kind,dynamic] of [['normal','normal',false],['black','black',false],['noise','noise',false],
    ['dim','dim',false],['freeze','normal',true],['occluded','occluded',false]]){
    const result=run(kind,'camera',{dynamic});
    matrix[label]={[result.status]:1};
    if(result.confidence<0.7) uncertain.push(label);
    if(result.status!==label)(label==='normal'?falseAlerts:misses).push(label);
    assert.ok(result.frames>=1);
  }
  console.log(JSON.stringify({matrix,falseAlerts,misses,uncertain,config}));
  assert.deepEqual(falseAlerts,[]);assert.deepEqual(misses,[]);
  assert.ok(uncertain.includes('occluded'));
});

test('authorized frame session rechecks the station, masks sent pixels and invalidates the token on stop',async()=>{
  const {createDisplayService}=require('../electron/lib/physical-display-service.cjs');
  const {triggers}=require('../electron/lib/flight-recorder.cjs');
  let at=1000,closed=0;
  const frames=[];
  const scope={deviceId:'A',sources:['log'],phase:'monitoring',pinned:{generation:1},store:{push:row=>frames.push(row)}};
  const station={id:'bench',revision:1,deviceId:'A'};
  const svc=createDisplayService({current:()=>scope,stations:async()=>[station],check:id=>assert.equal(id,'A'),wall:()=>at,
    adb:()=>assert.fail('screen is not selected'),activity:{begin:()=>42,finish:()=>closed++}});
  const args={action:'open',sources:['camera'],settings:{camera:config},stationId:'bench',continuous:false};
  await assert.rejects(svc.handle(args));
  const {token}=await svc.handle({...args,authorized:true});
  await assert.rejects(svc.handle({action:'screen',token}));
  await svc.handle({action:'calibrate',token,frames:{camera:{pixels:sample()}}});
  const observe=()=>svc.handle({action:'sample',token,frames:{camera:{pixels:sample('black'),at}}});
  for(let i=0;i<4;i++){ await observe();at+=1000; }
  assert.equal(frames.filter(row=>row.png).length,1);
  const alarm=frames.find(row=>row.png);
  console.log(JSON.stringify({synthetic:true,source:alarm.source,profile:JSON.parse(alarm.text).profile,png:alarm.png}));
  assert.deepEqual(triggers(alarm),['display-black']);
  const raw=Buffer.from(alarm.png,'base64');
  assert.equal(raw.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const pixels=require('node:zlib').inflateSync(raw.subarray(41,41+raw.readUInt32BE(33)));
  assert.equal(pixels[45*161+71],0);
  assert.equal(pixels[45*161+21],1);
  station.revision++;
  await assert.rejects(observe());
  await svc.handle({token,action:'stop'});
  await assert.rejects(observe());
  assert.equal(closed,1);
});

test('opening a late permission after panel close immediately releases the camera without sampling',async()=>{
  const {createDisplaySampler}=await import('../src/shared/displaySampler.js');
  const calls=[],gate=Promise.withResolvers();
  let stopped=0;
  const media={getUserMedia:async options=>{assert.equal(options.audio,false);return gate.promise;}};
  const api={flightDisplay:async args=>{calls.push(args.action);return {ok:true,token:'one'};}};
  const sampler=createDisplaySampler({api,media,canvases:{},selection:{authorized:true,sources:['camera'],inputs:{}}});
  const opening=sampler.open();
  await new Promise(resolve=>setImmediate(resolve));
  await sampler.stop();
  gate.resolve({getTracks:()=>[{stop(){stopped++;}}]});
  await opening;
  assert.equal(stopped,1);
  assert.deepEqual(calls,['open','stop']);
});

test('R16 stores source-provenance, masked thumbnail and same-window logs without a false panel PASS',async t=>{
  const path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
  const base=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(base,'awb-display-'));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(root)),base);assert.ok(path.basename(root).startsWith('awb-display-'));await fs.rm(root,{recursive:true,force:true});});
  let at=1000,feed;
  const recorder=require('../electron/lib/flight-service.cjs').recorder({root,wall:()=>at,verify:async()=>({generation:4}),
    check:()=>{},logs:(_id,events)=>{feed=events;return {stop(){}};},stations:async()=>[{id:'bench',revision:1,deviceId:'A'}],
    metrics:async()=>({}),subscribe:()=>{},adb:()=>assert.fail('no device')});
  await recorder.start({deviceId:'A'});
  try {
    const {token}=await recorder.display({action:'open',sources:['capture'],settings:{capture:config},stationId:'bench',continuous:false,authorized:true});
    await recorder.display({action:'calibrate',token,frames:{capture:{pixels:sample()}}});
    feed.onLog({text:'fixture display event'});
    for(let i=0;i<4;i++){
      const result=await recorder.display({token,action:'sample',frames:{capture:{at,pixels:sample('noise')}}});
      assert.equal(result.joint,'unverified');at+=1000;
    }
  } finally {await recorder.stop();}
  const clip=(await recorder.state()).clips.find(row=>row.kind==='display-noise');
  const data=await recorder.read(clip.id);
  const {playback,buildPackage}=require('../electron/lib/unified-playback.cjs');
  assert.ok(playback(data).events.some(row=>row.source==='log' && row.text==='fixture display event'));
  const files=buildPackage(data);
  assert.ok(files.has('capture.jsonl'));
  assert.ok([...files.keys()].some(name=>name.endsWith('.png')));
});
