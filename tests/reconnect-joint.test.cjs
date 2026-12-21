const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { registerDiscoveredDevices, resolveDeviceRef } = require('../electron/lib/device-registry.cjs');
const { channelProof } = require('../electron/lib/device-channel-link.cjs');
const { inspectStationTargets } = require('../electron/lib/test-stations.cjs');
const { createSerialService } = require('../electron/lib/serial-service.cjs');
const { DEFAULT_CONFIG } = require('../electron/lib/serial-policy.cjs');
const { createStationLeases } = require('../electron/lib/station-leases.cjs');
const { taskPlan } = require('../electron/lib/station-admission.cjs');

test('E02: USB 8 → 9, reused IP, generic serial and recycled COM invalidate one combined operation without replay', async t => {
  const { deviceChannelCards,nextLinkedChannel } = await import('../src/shared/deviceChannels.js');
  const { repairReturnView,reviewTargets } = await import('../src/shared/inlineRepair.js');
  const board = channelProof('boot=ca1d147b-1f6d-4049-b847-6ef97dc7d956\nandroid=7f64a93dec0871ac\nserial=SHFT726861TR');
  const second = channelProof('boot=22a8d353-666b-4ab8-bfd3-580cf436a537\nandroid=f3353ea14ec7ebe9\nserial=SGXP718811TY');
  const usb={id:'0123456789ABCDEF',model:'demo',connectionType:'usb',status:'device',serverSession:8,transportId:'8'};
  const ip={...usb,id:'192.0.2.4:5555',transportId:'5',connectionType:'tcp'};
  const other={...usb,id:'other',transportId:'6'};
  const discover=pairs=>registerDiscoveredDevices('adb',pairs.map(([device])=>device))
    .map((row,i)=>({...row,proof:pairs[i][1]}));
  const before=discover([[usb,board],[ip,board],[other,second]]);
  assert.equal(deviceChannelCards(before).length,2);
  const targets=[usb.id], identity=reviewTargets(targets,before,usb.id);
  const queued=before[0];
  const calls=[];
  class Port extends EventEmitter {
    open(done){this.isOpen=true;done();}
    close(done){this.isOpen=false;this.emit('close');done();}
    write(frame,done){calls.push(frame);done();}
    drain(done){done();}
  }
  const serial=createSerialService({ listPorts:async()=>[], createPort:()=>new Port() });
  t.after(()=>serial.dispose());
  const config={path:'COM6',config:DEFAULT_CONFIG};
  const first=await serial.connect(config);
  const script={id:'inspection',name:'qa',steps:[{type:'rs232Query',rs232CommandId:'lango-005'}]};
  const review=repairReturnView({section:'serial',stepIndex:0,scrollTop:78,stationId:'bench',serialSessionId:first.sessionId,proof:true});
  const q=createStationLeases();
  const plan=(device,serialSession)=>taskPlan({taskId:'joint',script,connection:{path:'COM6',sessionId:serialSession},
    check:{station:{id:'bench',revision:1},deviceGenerations:[[device.id,device.generation]],fingerprint:'confirmed'}});
  q.enqueue(plan(queued,first.sessionId));
  const unplugged=discover([[ip,board],[other,second]]);
  assert.equal(nextLinkedChannel(usb.id,before,unplugged),ip.id);
  assert.throws(()=>resolveDeviceRef(usb.id,{deviceRef:queued,requireBinding:true}),{code:'DEVICE_CHANGED'});
  await serial.disconnect();
  const after=discover([[{...usb,transportId:'9'},second],[{...ip,transportId:'10'},second],[other,second]]);
  assert.notEqual(after[0].generation,queued.generation);
  assert.notEqual(reviewTargets(targets,after,usb.id),identity);
  for (const old of before.slice(0,2)) {
    assert.throws(()=>{const ref=resolveDeviceRef(old.id,{deviceRef:old,requireBinding:true});calls.push(ref);},{code:'DEVICE_CHANGED'});
  }
  const replacement=await serial.connect(config);
  assert.notEqual(replacement.sessionId,first.sessionId);
  const station={deviceId:usb.id,serial:{...config,identity:'1111:2222:a'}};
  const inventory={needsDevice:true,deviceIds:targets,needsSerial:true,station,serial:{...config,sessionId:replacement.sessionId,status:'connected'},
    ports:[{path:'COM6',vendorId:'1111',productId:'2222',serialNumber:'b'}]};
  assert.equal(inspectStationTargets(inventory).issues[0].code,'TASK_STATION_SERIAL_IDENTITY');
  assert.equal(inspectStationTargets({...inventory,station:{...station,serial:{...config,identity:'1111:2222:b'}}}).issues.length,0);
  assert.equal(q.start('joint',plan(after[0],replacement.sessionId)).code,'STALE_BINDING');
  await assert.rejects(serial.protocolSelfCheck(first.sessionId,{protocol:'xbh'}));
  const passive=await serial.protocolSelfCheck(replacement.sessionId,{protocol:'unknown'});
  assert.deepEqual(passive,{mode:'passive',rxBytes:0});
  assert.equal(review.stepIndex,0); assert.equal(review.scrollTop,78);
  assert.ok(!('proof' in review) && !('serialSessionId' in review));
  assert.deepEqual(calls,[]);
});
