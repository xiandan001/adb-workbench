const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {field,packet}=require('./helpers/perfetto-sample.cjs');
const {connect}=require('../electron/lib/trace-processor-rpc.cjs');
const {stagesSql}=require('../electron/lib/trace-insights-scenes.cjs');
const exe='build/perfetto/trace_processor_shell.exe';
test('large panel: app, hardware composer, vendor sidebar and boot markers remain distinguishable',{skip:process.platform!=='win32'||!fs.existsSync(exe)},async t=>{
  const tp=connect(exe);t.after(()=>tp.close());
  const join=(...args)=>Buffer.concat(args);
  const process=(pid,name)=>field(1,join(field(1,pid),field(3,name)));
  const f=(time,pid,value)=>packet(time,1,join(field(1,0),field(2,join(field(1,time*1e6),field(2,pid),field(3,field(2,value))))));
  const actions=[[11,'InkStroke.draw'],[12,'SideBar.show'],[13,'BootAnimation'],[14,'presentDisplay'],[11,'Whiteboard.erase'],[11,'normalWork']];
  await tp.call(1,join(packet(1,2,join(process(11,'com.xbh.whiteboard'),process(12,'com.xbh.systemui'),process(13,'system_server'),process(14,'surfaceflinger'))),
    ...actions.flatMap(([pid,name],i)=>[f(100+i*100,pid,'B|'+pid+'|'+name),f(145+i*100,pid,'E')])));
  await tp.call(2);
  const {rows}=await tp.call(3,stagesSql({packageName:'com.xbh.whiteboard'}));
  assert.deepEqual(rows.map(r=>r.type).sort(),['boot','hwc','systemUi','whiteboard','whiteboard']);
});
