import test from 'node:test';
import assert from 'node:assert/strict';
import { scanSpecialties } from '../src/shared/logIncidentSpecialties.js';

const row=(id,tag,message)=>({id,tag,message,raw:message,deviceId:'A'});
test('ten large-screen domains rank by evidence and keep original clues without promising a diagnosis',async()=>{
  const rows=[
    row(1,'Whiteboard','stroke rendering timeout'),row(2,'InputDispatcher','Input dispatching timed out'),
    row(3,'SurfaceFlinger','presentDisplay failed'),row(4,'rk_hdmirx','HDMI signal lost'),row(5,'AudioFlinger','underrun 5'),
    row(6,'SystemServer','boot phase timeout'),row(7,'PowerManager','wake up failed'),row(8,'Miracast','connection timeout'),
    row(9,'UsbHostManager','device disconnected'),row(10,'Watchdog','WATCHDOG KILLING SYSTEM PROCESS'),
    row(11,'Unknown','error'),row(12,'Whiteboard','stroke rendering timeout'),
  ];
  const report=await scanSpecialties(rows,{model:'IFPD3576_Pro'});
  assert.equal(report.platform,'RK');
  assert.equal(report.groups.length,10);
  assert.equal(report.groups[0].key,'board');
  assert.equal(report.groups[0].count,2);
  assert.ok(report.groups.every(g=>g.count>0 && rows.includes(g.rows[0])));
  assert.ok(report.groups.every(g=>!g.rows.some(e=>e.id===11)));
});

test('healthy tags, mismatched platforms and changed scope never fabricate findings',async()=>{
  const rows=[row(1,'Whiteboard','stroke submitted'),row(2,'SurfaceFlinger','presentDisplay ok'),row(3,'HDMI','state normal')];
  const report=await scanSpecialties(rows,{model:'IFPD_G520'});
  assert.equal(report.groups.filter(group=>group.count).length,0);
  assert.equal(report.platform,'MTK');
  assert.equal((await scanSpecialties([])).platform,'');
  assert.equal((await scanSpecialties([row(1,'vendor','mt8189'),row(2,'system','RK3576')])).platform,'');
  assert.equal(await scanSpecialties(rows,{current:()=>false}),null);
});

test('long runs yield frequently, cap samples and preserve the last signal',async()=>{
  let tasks=0;
  const rows=Array.from({length:5100},(_,i)=>row(i,'SurfaceFlinger','present timeout'));
  const report=await scanSpecialties(rows,{yieldTask:async()=>{tasks++;}});
  assert.ok(tasks>4);
  assert.equal(report.groups[0].count,5100);
  assert.ok(report.groups[0].rows.length<=24);
  assert.equal(report.groups[0].rows.at(-1),rows.at(-1));
});
