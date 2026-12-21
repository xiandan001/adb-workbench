const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {inspect}=require('../electron/lib/reproduction-insights.cjs');

const sample={cpu:{},memory:{},disk:[],battery:{present:false,temperature:null},thermal:{hottest:73.1,sensors:[{name:'CPU',value:73.1}]}};
const battery={...sample,battery:{present:true,temperature:48},thermal:{hottest:66}};

test('thermal-only 73.1 C is preserved; battery and thermal peaks cannot replace one another',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'repro-temp-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const name='performance.jsonl', filename=path.join(root,name);
  const measure=async samples=>{
    await fs.writeFile(filename,samples.map((snapshot,i)=>JSON.stringify({snapshot,offsetMs:i*5000})).join('\n'));
    return (await inspect({[name]:filename})).metrics;
  };
  const reading=await measure([sample]);
  assert.equal(reading.temperature,undefined);
  assert.equal(reading.thermal.peak,73.1);
  assert.equal(reading.thermal.source,'thermal');
  assert.equal(reading.thermal.sensor,'CPU');
  assert.equal(reading.thermal.unit,'°C');
  const combo=await measure([sample,battery]);
  assert.equal(combo.temperature.peak,48);
  assert.equal(combo.temperature.source,'battery');
  assert.equal(combo.thermal.peak,73.1);
  assert.deepEqual(await measure([{battery:{temperature:null},thermal:{}}]),{});
});

for(const name of ['monitor','worker'])test(name+' only tests battery temperature against the battery threshold',async()=>{
  const source=await fs.readFile(require.resolve('../electron/lib/performance-'+name+'.cjs'),'utf8');
  const fn=key=>source.match(new RegExp('function '+key+'\\([^]*?\\n\\}'))[0];
  const warnings=new Function('tr',fn('buildWarnings')+(name==='monitor'?fn('getBatteryTemperature'):'')+';return buildWarnings;')(s=>s);
  assert.deepEqual(warnings(sample,{batteryTemp:45}),[]);
  assert.deepEqual(warnings(battery,{batteryTemp:45}).map(row=>row.type),['batteryTemp']);
});
