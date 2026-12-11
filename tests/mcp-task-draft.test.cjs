const test = require('node:test');
const assert = require('node:assert/strict');
const { createDraftTools } = require('../electron/lib/mcp-task-draft.cjs');
const stationId = '00000000-0000-4000-8000-000000000001';
const customId = 'custom-00000000-0000-4000-8000-000000000002';
const config = {baudRate:115200,dataBits:8,stopBits:1,parity:'none',flowControl:'none'};
const port = {path:'COM9',vendorId:'1234',productId:'5678',serialNumber:'private-serial'};
function fixture() {
  let time=1000;
  const station={id:stationId,revision:1,name:'A',deviceId:'',serial:{path:port.path,config,identity:'1234:5678:private-serial'},ip:null};
  const custom={id:customId,category:'custom',name:'Custom check',template:'FE 08 58 42 48 43 4D 44 05 76 CF',note:'',reviewed:true,
    replyCheck:{kind:'range',min:0,max:1}};
  const snapshot={connection:{path:'COM9',sessionId:'serial-1',status:'connected',config},inventory:{observedAt:1000,ports:[port]}};
  const ip={mode:'tcp-client',status:'connected',sessionId:'ip-1',host:'192.0.2.1',port:8192,localPort:44440};
  const api=createDraftTools({now:()=>time,preferences:async()=>({version:1,overrides:[custom],removed:[]}),stations:async()=>[station],serial:()=>snapshot,ip:()=>ip});
  return {api,station,custom,snapshot,ip,advance:n=>{time+=n;}};
}
const table = {name:'Volume cases',mode:'stress',rounds:2,steps:[{medium:'rs232',commandId:'lango-042',
  readback:{queryId:'lango-043',format:'byte',rows:[{parameters:{XX:20},expected:'20'},{parameters:{XX:35},expected:'35'}]}}]};

test('catalog and typed parameter table produce desktop-compatible stages, never a send or a saved script',async()=>{
  const {api}=fixture();
  const catalog=await api.call('protocol_catalog_search',{query:'设置音量'});
  assert.ok(catalog.items.some(x=>x.commandId==='lango-042' && x.parameters[0].key==='XX'));
  const result=await api.call('test_draft_prepare',table);
  assert.equal(result.ok,true); assert.equal(result.executed,false);
  const item=api.readDesktopDraft(result.draftRef);
  assert.equal(item.script.mode,'stress');assert.equal(item.script.steps[0].rs232Readback.rows[1].expected,'35');
  assert.equal(require('../electron/lib/task-rs232.cjs').validateSerialPlan(item.script).commands.length,4);
  assert.ok(!('serialSessionId' in item.script));item.script.steps.length=0;
  assert.equal(api.readDesktopDraft(result.draftRef).script.steps.length,1);
});
test('stress drafts support the common schedule for counted and timed protocol plans, without reserving a port', async()=>{
  const {api, ip}=fixture();
  const steps=[{medium:'rs232',commandId:'lango-005'},{medium:'ip-control',commandId:'lango-005'}];
  const counted=await api.call('test_draft_prepare',{mode:'stress',rounds:101,intervalMs:0,steps});
  assert.equal(counted.ok,true,JSON.stringify(counted));
  assert.equal(counted.rounds,101);assert.equal(counted.intervalMs,0);assert.equal(counted.saved,false);assert.equal(counted.executed,false);
  const timed=await api.call('test_draft_prepare',{mode:'stress',rounds:0,durationMs:120000,intervalMs:61000,steps});
  assert.equal(timed.ok,true,JSON.stringify(timed));
  assert.deepEqual(api.readDesktopDraft(timed.draftRef).script.loop,{count:0,durationMs:120000,intervalMs:61000,continueOnError:false});
  assert.equal(timed.rounds,0);assert.equal(timed.durationMs,120000);assert.equal(timed.intervalMs,61000);
  const checked=await api.call('station_preflight',{draftRef:timed.draftRef});
  assert.equal(checked.status,'PASS');assert.equal(checked.executed,false);assert.equal(checked.runAuthorized,false);
  ip.mode='udp';ip.status='ready';
  assert.ok((await api.call('station_preflight',{draftRef:timed.draftRef})).issues.some(issue=>issue.code==='TASK_IP_UDP_AMBIGUOUS'));
});
test('invalid or replay-only scheduling inputs cannot create a stress draft', async()=>{
  const {api}=fixture();
  for (const patch of [{rounds:10001},{rounds:0},{rounds:1.5},{intervalMs:600001},{durationMs:86400001},{durationMs:null},
    {mode:'replay',rounds:2},{mode:'replay',rounds:1,intervalMs:0},{mode:'replay',rounds:1,durationMs:0}]) {
    assert.equal((await api.call('test_draft_prepare',{...table,...patch})).code,'DRAFT_INVALID_LOOP');
  }
  assert.equal(api.readDesktopDraft(),null);
});
test('cached station identities, limits, UDP ambiguity and expiration fail closed',async()=>{
  const f=fixture(), draft=await f.api.call('test_draft_prepare',table);
  const request={draftRef:draft.draftRef,stationId};
  const ok=await f.api.call('station_preflight',request);
  assert.equal(ok.status,'PASS');assert.ok(ok.targetRef);assert.equal(ok.requiresWriteConfirmation,true);
  f.snapshot.connection.sessionId='changed';
  assert.equal((await f.api.call('station_preflight',{...request,expectedTargetRef:ok.targetRef})).status,'BLOCKED');
  f.advance(60001);
  assert.equal((await f.api.call('station_preflight',request)).status,'UNKNOWN');
  f.snapshot.connection.status='disconnected';
  assert.equal((await f.api.call('station_preflight',request)).status,'BLOCKED');
  const ipDraft=await f.api.call('test_draft_prepare',{steps:[{medium:'ip-control',commandId:'lango-005'}],mode:'stress',rounds:2});
  f.ip.mode='udp';f.ip.status='ready'; assert.equal((await f.api.call('station_preflight',{draftRef:ipDraft.draftRef})).status,'BLOCKED');
  f.advance(16*60000);assert.equal(f.api.readDesktopDraft(),null);
  assert.equal((await f.api.call('station_preflight',request)).ok,false);
});
test('unknown fields, raw frames, invalid readbacks and unsafe imports cannot become tasks',async()=>{
  const {api}=fixture();
  for(const args of [{steps:[{medium:'rs232',commandId:'lango-005',hex:'00'}]},
    {steps:[{medium:'ip-control',commandId:'lango-002'}]},
    {steps:[{medium:'rs232',commandId:'lango-042',parameters:{XX:101}}]},
    {...table,stationSerialConfirmation:'override'}, {...table,steps:[{type:'shell',command:'raw'}]}])
    assert.equal((await api.call('test_draft_prepare',args)).ok,false);
  assert.equal(api.readDesktopDraft(),null);
});
test('only reviewed custom commands can become draft steps; a subsequent edit invalidates its preflight', async()=>{
  const f=fixture(), c=await f.api.call('protocol_catalog_search',{commandId:customId});
  assert.equal(c.customCatalogAvailable,true);assert.equal(c.items[0].rs232Draft,true);
  const r=await f.api.call('test_draft_prepare',{steps:[{medium:'rs232',commandId:customId}]});
  assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.requiresWriteConfirmation,true);
  assert.equal(JSON.stringify(r).includes(f.custom.template.replaceAll(' ','')),false);
  assert.equal(f.api.readDesktopDraft(r.draftRef).script.steps[0].rs232Command.replyCheck.max,1);
  f.custom.reviewed=false;
  assert.equal((await f.api.call('station_preflight',{draftRef:r.draftRef})).issues[0].code,'DRAFT_PROTOCOL_CHANGED');
  const infra=createDraftTools({preferences:async()=>{throw Error('not available');}});
  const builtin=await infra.call('protocol_catalog_search',{commandId:'lango-005'});
  assert.equal(builtin.items.length,1);assert.equal(builtin.customCatalogAvailable,false);
  assert.equal((await infra.call('test_draft_prepare',{steps:[{medium:'rs232',commandId:customId}]})).ok,false);
});
test('TCL drafts use the same parameter limits, length and CRC as the protocol panel',async()=>{
  const {api}=fixture(), {listProtocolCommands,buildProtocolCommand}=await import('../src/shared/rs232Protocol.js');
  const id='tcl-010', params={XX:3}, c=listProtocolCommands().find(x=>x.id===id);
  const result=await api.call('test_draft_prepare',{steps:[{medium:'rs232',commandId:id,parameters:params}]});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(api.readDesktopDraft(result.draftRef).script.steps[0].rs232Command.hex,buildProtocolCommand(c,params).hex.replaceAll(' ',''));
});
test('stopping MCP during a catalog read cannot repopulate old drafts', async()=>{
  let done;
  const api=createDraftTools({preferences:()=>new Promise(resolve=>{done=resolve;})});
  const pending=api.call('test_draft_prepare',table);
  api.clear();done(null);
  assert.equal((await pending).code,'DRAFT_SERVICE_CHANGED');assert.equal(api.readDesktopDraft(),null);
});
test('manual edits and deletions of a built-in never masquerade as its Task Center definition',async()=>{
  const prefs={version:1,overrides:[],removed:['lango-042']};
  const api=createDraftTools({preferences:async()=>prefs,stations:async()=>[],serial:()=>null});
  const a=await api.call('protocol_catalog_search',{commandId:'lango-042'});
  assert.equal(a.items[0].definitionSource,'published-catalog');assert.equal(a.items[0].manualPanelState,'removed');
  const d=await api.call('test_draft_prepare',table);
  assert.equal(d.definitionSources[0].manualPanelState,'removed');
  const checked=await api.call('station_preflight',{draftRef:d.draftRef});
  assert.equal(checked.status,'UNKNOWN');assert.equal(checked.runAuthorized,false);
  assert.deepEqual(checked.definitionSources,d.definitionSources);
});
test('serial station snapshot only reuses a previously requested desktop port inventory',async t=>{
  let enumerations=0, working=true;
  const service=require('../electron/lib/serial-service.cjs').createSerialService({listPorts:async()=>{enumerations++; if(!working)throw Error('fixture');return [port];},createPort:()=>assert.fail('must not open')});
  t.after(()=>service.dispose());
  assert.equal(service.cachedPortInventory(),null);assert.equal(enumerations,0);
  await service.listPorts();const snap=service.cachedPortInventory();snap.ports[0].path='bad';
  assert.equal(service.cachedPortInventory().ports[0].path,'COM9');assert.equal(enumerations,1);
  working=false;await assert.rejects(service.listPorts());assert.equal(service.cachedPortInventory(),null);
});
