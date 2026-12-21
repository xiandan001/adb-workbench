const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

function preload(){
  let api,click,clock=100;
  vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'),'utf8'),{
    require:()=>({contextBridge:{exposeInMainWorld:(key,value)=>{if(key==='electronAPI')api=value;}},
      ipcRenderer:{invoke:(...args)=>args,on(){}}}),
    process:{argv:[]},performance:{now:()=>clock},
    document:{addEventListener:(type,handle)=>{if(type==='click')click=handle;}},
  });
  const dataset={firmwareStart:'mtk',firmwareId:'x',firmwareMode:'download-only',firmwareBoard:'board',firmwareFile:'flash.xml'};
  const press=(isTrusted=true,disabled=false)=>click({isTrusted,target:{closest:()=>({isConnected:true,disabled,dataset})}});
  const arm=patch=>api.firmwareDirectArm('mtk',{firmwareId:'x',mode:'download-only',coldStart:true,...patch},dataset);
  return {api,dataset,press,arm,expire:()=>{clock+=61000;}};
}

test('local firmware gesture is trusted, bound to the selected file and mode, expiring and single-use',()=>{
  const {dataset,press,arm,expire}=preload();
  assert.equal(arm().length,3);
  press(false);assert.equal(arm().length,3);
  press(true,true);assert.equal(arm().length,3);
  press();assert.equal(arm({mode:'firmware-upgrade'}).length,3);
  press();assert.equal(arm({firmwareId:'other'}).length,3);
  press();assert.equal(arm({coldStart:false}).length,3);
  press();expire();assert.equal(arm().length,3);
  press();assert.equal(arm()[3].board,'board');
  assert.equal(arm().length,3);
  dataset.firmwareMode='format-all-download';
  press();assert.equal(arm({mode:'format-all-download'}).length,3);
});

test('a trusted start only grants the selected batch size, never an upgrade from single to batch',()=>{
  const {dataset,press,arm,expire}=preload();
  press();assert.equal(arm({batchSize:2}).length,3);
  dataset.firmwareCount='2';
  press();assert.equal(arm().length,3);
  press();assert.equal(arm({batchSize:3}).length,3);
  assert.equal(arm({batchSize:2}).length,3,'mismatch consumes the gesture');
  press();assert.equal(arm({batchSize:'2'}).length,3);
  press();expire();assert.equal(arm({batchSize:2}).length,3);
  press(false);assert.equal(arm({batchSize:2}).length,3);
  press();dataset.firmwareCount='99';
  assert.equal(arm({batchSize:99}).length,3,'the count is captured at click time');
  press();
  const click=arm({batchSize:99})[3];
  assert.equal(click.batchSize,99);
  assert.equal(click.previousJobId,undefined);
  assert.equal(arm({batchSize:99}).length,3);
  for(const count of ['0','1','2.5','100','invalid']){
    dataset.firmwareCount=count;
    press();assert.equal(arm({batchSize:Number(count)}).length,3);
  }
  dataset.firmwareCount='2';
  dataset.firmwareMode='format-all-download';
  press();assert.equal(arm({mode:'format-all-download',batchSize:2}).length,3);
});

test('a changeover click cannot be forged, rebound to another job or replayed',()=>{
  const {api,dataset,press,arm}=preload();
  const previousJobId='11111111-1111-4111-8111-111111111111';
  const other='22222222-2222-4222-8222-222222222222';
  const change={batchSize:3,previousJobId};
  dataset.firmwareCount='3';
  press();assert.equal(arm(change).length,3,'a first-unit click is not a changeover');
  dataset.previousJobId=previousJobId;
  press();assert.equal(arm({batchSize:3}).length,3);
  press();assert.equal(arm({...change,previousJobId:other}).length,3);
  press();assert.equal(arm({...change,batchSize:4}).length,3);
  press();assert.equal(arm({...change,firmwareId:'other'}).length,3);
  press();assert.equal(arm({...change,mode:'firmware-upgrade'}).length,3);
  press();assert.equal(arm({...change,coldStart:false}).length,3);
  press();dataset.previousJobId=other;
  assert.equal(arm({...change,previousJobId:other}).length,3);
  dataset.previousJobId=previousJobId;
  press();press(false);assert.equal(arm(change).length,3);
  press();
  const [channel,platform,,click]=arm(change);
  assert.equal(channel,'firmware:direct:arm');
  assert.equal(platform,'mtk');
  assert.equal(click.previousJobId,previousJobId);
  assert.equal(click.batchSize,3);
  assert.equal(arm(change).length,3);
  assert.deepEqual(api.firmwareStopBatch('mtk',previousJobId),['firmware:direct:stop-batch','mtk',previousJobId]);
});
