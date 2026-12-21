const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { stationTemplate, parseTemplate, mappingIssues } = require('../electron/station-template.js');
const { createStationStore, inspectStationTargets } = require('../electron/lib/test-stations.cjs');
const { createWorksetStore } = require('../electron/lib/workbench-worksets.cjs');
const config = {baudRate:115200,dataBits:8,stopBits:1,parity:'none',flowControl:'none'};
const old = {name:'sample',deviceId:'SECRET_SN',serial:{path:'COM6',config},ip:null};
const ports = [{path:'COM11',serialNumber:'private',vendorId:'aaaa',productId:'bbbb'}];

test('AC-05-1 a portable template has no local target and can be remapped',()=>{
  const raw=JSON.stringify(stationTemplate({...old,role:'display',protocol:'tcl',ip:{mode:'udp',host:'192.0.2.1',port:80}}));
  assert.doesNotMatch(raw,/SECRET_SN|COM6|192\.0|:80\b|private/);
  const tmpl=parseTemplate(raw);
  assert.equal(tmpl.protocol,'tcl');
  assert.deepEqual(mappingIssues(tmpl,{}),['device','serial','ip']);
  const local={...old,deviceId:'OTHER',serial:{path:'COM11',config},ip:{mode:'udp'}};
  assert.deepEqual(mappingIssues(tmpl,local),['ip']);
  assert.deepEqual(mappingIssues(tmpl,{...local,ip:{mode:'udp',host:'192.0.2.2',port:8080}}),[]);
  assert.throws(()=>parseTemplate('{"schemaVersion":1,"secret":"not portable"}'));
  assert.throws(()=>parseTemplate(JSON.stringify({...tmpl,serial:{...config,path:'COM6'}})));
  assert.throws(()=>parseTemplate(JSON.stringify({...tmpl,role:'COM6'})));
});

test('AC-05-2 unsupported platform and ambiguous adapter cannot be declared ready',()=>{
  const template=stationTemplate(old);
  assert.ok(mappingIssues(template,{...old,deviceId:'hdc:Board'}).includes('device'));
  const station={...old,template,serial:{config,path:'COM11',identity:'aaaa:bbbb:private'}};
  const r=inspectStationTargets({station,needsSerial:true,ports:[...ports,{...ports[0],path:'COM12'}],serial:{config,path:'COM11',status:'connected',sessionId:'s'}});
  assert.ok(r.issues.some(i=>i.code==='TASK_STATION_SERIAL_CONFIRM'));
});
test('AC-05-2 station policy mismatch blocks the task before writing to a serial port', async()=>{
  const {inspectStationReview}=require('../electron/lib/task-preflight.cjs');
  const options={stationId:'41000000-0000-4000-8000-000000000000',deviceIds:[],
    steps:[{type:'rs232Query',rs232CommandId:'lango-005'}]};
  const station={...old,template:stationTemplate({...old,protocol:'tcl'})};
  const result=await inspectStationReview(options,{getStation:()=>station,getStationPorts:()=>ports,getSerialConnection:()=>null});
  assert.ok(result.issues.some(i=>i.code==='TASK_STATION_PROTOCOL'));
});
test('AC-05-3 migrate only on confirmed save; worksets reference a revision, not hardware',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'test-template-'));
  t.after(async()=>{
    if(path.dirname(directory)===path.resolve(os.tmpdir())&&path.basename(directory).startsWith('test-template-'))await fs.rm(directory,{recursive:true,force:true});
  });
  const repo=createStationStore({directory,listPorts:async()=>ports});
  const [a]=await repo.save({...old,serial:null});
  const file=path.join(directory,'test-stations.json');
  const before=await fs.readFile(file,'utf8');
  await assert.rejects(repo.save({...old,serial:null,template:stationTemplate(old)}));
  assert.equal(before,await fs.readFile(file,'utf8'));
  const [b]=await repo.save({...old,name:'new',serial:{path:'COM11',config},template:stationTemplate(old)});
  assert.equal(b.template.platform,'android');
  assert.equal(b.serial.path,'COM11');
  assert.equal(await fs.readFile(file+'.v1.bak','utf8'),before);
  await assert.rejects(repo.save({...old,serial:null,id:a.id,revision:9}));
  const worksets=createWorksetStore({directory});
  const ref={id:b.id,revision:b.revision};
  const payload={name:'local',page:'tasks',deviceId:'',packageName:'',stationRef:ref};
  await worksets.save(payload);
  assert.deepEqual((await worksets.read()).items[0].stationRef,ref);
  await assert.rejects(async()=>worksets.save({...payload,stationRef:{...ref,secret:'foo'}}));
});
