const test = require('node:test'), assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { readFileSync } = require('node:fs');
const vm = require('node:vm'), path = require('node:path');
const { EventEmitter } = require('node:events');
const localization = require('../electron/lib/localization.cjs');
const guidedTools = [
  'test_run_review','protocol_transaction_review','evidence_context','protocol_panel_review','evidence_timeline',
  'evidence_event_context','protocol_catalog_search','test_draft_prepare','station_preflight','firmware_status',
];
const focusedTools = {
  panel:['protocol_panel_review'],
  runs:['test_run_review','protocol_transaction_review','evidence_context'],
  evidence:['evidence_timeline','evidence_event_context'],
  draft:['protocol_catalog_search','test_draft_prepare','station_preflight'],
  logs:['log_sources','log_get','log_filter','log_stats'],
  firmware:['firmware_status','firmware_prepare','firmware_flash'],
};

async function fixture(t, loadRun=()=>null, extraModules={}, firmwareSnapshot) {
  const filename=path.resolve(__dirname,'../electron/lib/mcp-server.cjs'), load=createRequire(filename);
  let active=true, unrelatedCalls=0;
  const blocked=new Proxy({}, {get() {unrelatedCalls++;throw Error('no device, log or AI calls');}});
  const module={exports:{}}, mocks={
    './app-context.cjs':{},'./localization.cjs':localization,'./version.cjs':{getAppVersion:()=>'fixture'},
    './membership-entitlements.cjs':{canUseMembershipFeature:s=>s?.activated===true},
    './vip.cjs':{getStatusAsync:async()=>({activated:active})},'./task-center.cjs':{loadAgentRunReview:loadRun},
    './package-manager.cjs':blocked,'./performance-monitor.cjs':blocked,'./inspection.cjs':blocked,
    './log-analyzer.cjs':blocked,'./ai-analyze.cjs':{aiKeys:{}},'./ai-outbound-transport.cjs':blocked,
    './firmware-mcp-local.cjs':{workerToken:()=>null,callFirmwareStation:()=>assert.fail('Firmware station not configured')},
    ...extraModules,
  };
  const hooks=`\nmodule.exports.listenFixture = () => { mcpEnabled=true; const s=startMcpHttpServer(); mcpServerInstance=s; return s; };`;
  vm.runInNewContext(readFileSync(filename,'utf8')+hooks,{module,Buffer,URL,JSON,AbortController,setTimeout,clearTimeout,
    setInterval,clearInterval,console,require:key=>Object.hasOwn(mocks,key)?mocks[key]:load(key)}, {filename});
  const api=module.exports;
  if (firmwareSnapshot) api.setFirmwareSnapshot(firmwareSnapshot);
  const server=api.listenFixture();
  const closed=new Promise(resolve=>server.once('close',resolve));
  // The real app starts the listener from a locale-scoped IPC handler.
  await localization.withLocale('en-US',()=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)));
  t.after(()=>api.closeMcpServer());
  const base='http://127.0.0.1:'+server.address().port;
  const request=(httpMethod,method,params,sid,extra={},route='/mcp')=>new Promise((resolve,reject)=>{
    const req=require('node:http').request(base+route,{method:httpMethod,headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',
      ...(sid&&{'Mcp-Session-Id':sid}),...extra}},res=>{
      let body='';res.setEncoding('utf8');res.on('error',reject);res.on('data',data=>{body+=data;});
      res.on('end',()=>resolve({status:res.statusCode,body:body&&JSON.parse(body),sid:res.headers['mcp-session-id'],bytes:Buffer.byteLength(body)}));
    });
    req.on('error',reject);
    req.end(httpMethod==='POST'?JSON.stringify({jsonrpc:'2.0',id:1,method,params}):undefined);
  });
  return {post:(...args)=>request('POST',...args),deleteSession:(sid,route)=>request('DELETE',null,null,sid,{},route),
    closed,stop:()=>api.closeMcpServer(),setInactive:()=>{active=false;},unrelatedCalls:()=>unrelatedCalls};
}

async function openEvidenceFixture(t,filename) {
  // Simulate selection of an already validated package through the desktop's ownership-scoped IPC.
  const { registerEvidenceReview }=require('../electron/lib/evidence-review.cjs');
  const sender=new EventEmitter(),frame={},handlers=new Map();sender.mainFrame=frame;
  const owner={webContents:sender,isDestroyed:()=>false},event={sender,senderFrame:frame};
  const eventRef='ep-aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
  const member={name:'evidence/failure.log',line:2};
  let reads=0;
  registerEvidenceReview({handle:(key,handler)=>handlers.set(key,handler)},{
    getMainWindow:()=>owner,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[filename]})},
    openReview:async()=>({
      metadata:{id:'bbbbbbbb-0000-4000-8000-bbbbbbbbbbbb',title:'Synthetic evidence',type:'task',exportedAt:'2026-12-08T00:00:00.000Z',
        files:[member],timeline:{firstAnomalyId:'first',unaligned:[],events:[{id:'first',eventRef,kind:'failure',source:'serial',
          label:'Missing reply',offsetMs:125,timing:'host-relative',anomaly:true,references:[member]}]}},
      verify:async()=>{},close:async()=>{},
      readEventSource:async(_row,ref)=>{
        reads++;assert.equal(ref,member);
        return {text:'Timeout waiting for final data password=fixtureSECRET',startLine:2};
      },
    }),
  });
  const close=()=>sender.emit('destroyed');
  t.after(close);
  assert.equal((await handlers.get('artifacts:openEvidencePackage')(event)).ok,true);
  return {eventRef,close,reads:()=>reads};
}

test('only /mcp serves the review tools; membership, content type, Host and Origin still guard calls', async t=>{
  const f=await fixture(t);
  assert.equal((await f.post('initialize',{},null,{},'/mcp/review')).status,404);
  assert.equal((await f.post('tools/list',{},null,{Origin:'https://unrelated.invalid'})).status,403);
  assert.equal((await f.post('tools/list',{},null,{Origin:'null'})).status,403);
  assert.equal((await f.post('tools/list',{},null,{Host:'unrelated.invalid'})).status,403);
  assert.equal((await f.post('tools/list',{},null,{'Content-Type':'text/plain'})).status,415);
  const list=(await f.post('tools/list',{})).body.result.tools;
  for(const name of ['device_list','test_run_review','protocol_transaction_review','evidence_context','protocol_panel_review','evidence_timeline','evidence_event_context','protocol_catalog_search','test_draft_prepare','station_preflight'])assert.equal(list.filter(x=>x.name===name).length,1);
  assert.equal(new Set(list.map(x=>x.name)).size,list.length);
  for(const tool of list.filter(x=>guidedTools.includes(x.name))) {
    const denied=(await f.post('tools/call',{name:tool.name,arguments:{unexpectedPath:'not a capability'}})).body.result;
    assert.equal(denied.isError,true,tool.name);
  }
  const noPackage=(await f.post('tools/call',{name:'evidence_timeline',arguments:{}})).body.result;
  assert.equal(JSON.parse(noPackage.content[0].text).code,'EVIDENCE_NO_OPEN_PACKAGE');
  assert.equal((await f.post('tools/call',{name:'test_run_review'})).body.result.isError,true);
  const old=await f.post('initialize',{protocolVersion:'2025-03-26'},null);
  assert.equal(old.body.result.protocolVersion,'2025-03-26');
  const result=(await f.post('tools/call',{name:'test_run_review'},old.sid)).body.result;
  assert.ok(!Object.hasOwn(result,'structuredContent'));assert.equal(JSON.parse(result.content[0].text).code,'REVIEW_SOURCE_UNAVAILABLE');
  f.setInactive();
  assert.equal((await f.post('tools/call',{name:'test_run_review'})).status,403);
  assert.equal(f.unrelatedCalls(),0);
});

test('one listener serves translated MCP tools and recovery steps in the current desktop language', async t=>{
  const before=localization.getLocale();
  t.after(()=>localization.setLocale(before));
  localization.setLocale('zh-CN');
  const f=await fixture(t);
  const init=await f.post('initialize',{protocolVersion:'2025-06-18'});
  assert.equal(init.status,200);
  for(const name of ['test_run_review','protocol_panel_review','evidence_timeline','protocol_catalog_search','station_preflight']) {
    assert.ok(init.body.result.instructions.includes(name),name);
  }
  assert.match(init.body.result.instructions,/\p{Script=Han}/u);
  const tools=async()=>new Map((await f.post('tools/list',{},init.sid)).body.result.tools.map(x=>[x.name,x]));
  const zh=await tools();
  for(const name of guidedTools) {
    assert.match(zh.get(name).title,/\p{Script=Han}/u,name);
    assert.match(zh.get(name).description,/\p{Script=Han}/u,name);
  }
  assert.equal(zh.get('test_draft_prepare').annotations.readOnlyHint,false);
  assert.equal(zh.get('station_preflight').annotations.readOnlyHint,true);
  const draftSchema=zh.get('test_draft_prepare').inputSchema.properties;
  assert.equal(draftSchema.mode.type,'string');
  assert.deepEqual(draftSchema.rounds,{type:'integer',minimum:0,maximum:10000});
  assert.deepEqual(draftSchema.intervalMs,{type:'integer',minimum:0,maximum:600000});
  assert.deepEqual(draftSchema.durationMs,{type:'integer',minimum:0,maximum:86400000});
  assert.equal(draftSchema.steps.items.properties.medium.type,'string');
  assert.equal(draftSchema.steps.items.properties.readback.properties.format.type,'string');
  for(const [name,code] of [['evidence_timeline','EVIDENCE_NO_OPEN_PACKAGE'],['test_run_review','REVIEW_SOURCE_UNAVAILABLE']]) {
    const result=(await f.post('tools/call',{name,arguments:{}},init.sid)).body.result;
    assert.equal(result.isError,true);
    assert.equal(result.structuredContent.code,code);
    assert.match(result.structuredContent.action,/\p{Script=Han}/u);
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
  }
  localization.setLocale('en-US');
  const en=await tools();
  for(const name of guidedTools) {
    assert.doesNotMatch(en.get(name).title,/\p{Script=Han}/u,name);
    assert.doesNotMatch(en.get(name).description,/\p{Script=Han}/u,name);
    assert.notEqual(en.get(name).description,zh.get(name).description,name);
    assert.deepEqual(en.get(name).inputSchema,zh.get(name).inputSchema,name);
  }
  assert.equal(f.unrelatedCalls(),0);
});

test('focused MCP endpoints discover only the chosen tools and constrain calls to the same scope', async t=>{
  let storedRunReads=0;
  const f=await fixture(t,()=>{storedRunReads++;return null;});
  const full=await f.post('initialize',{protocolVersion:'2025-06-18'});
  const catalog=await f.post('tools/list',{},full.sid);
  assert.equal(catalog.body.result.tools.length,27);
  assert.equal(catalog.body.result.tools.find(tool => tool.name === 'workbench_review').annotations.readOnlyHint,true);
  const measured={full:{tools:27,bytes:catalog.bytes}};
  for(const [scope,names] of Object.entries(focusedTools)){
    const route='/mcp?scope='+scope;
    const init=await f.post('initialize',{protocolVersion:'2025-06-18'},null,{},route);
    assert.equal(init.status,200,scope);
    assert.ok(init.sid,scope);
    const instructions=init.body.result.instructions;
    assert.ok(names.every(name=>instructions.includes(name)),scope);
    assert.ok(catalog.body.result.tools.filter(tool=>!names.includes(tool.name))
      .every(tool=>!instructions.includes(tool.name)),scope);
    const list=await f.post('tools/list',{},init.sid,{},route);
    assert.equal(list.status,200,scope);
    assert.deepEqual(list.body.result.tools.map(tool=>tool.name).sort(),[...names].sort(),scope);
    assert.ok(list.bytes<catalog.bytes,scope);
    measured[scope]={tools:names.length,bytes:list.bytes};
    for(const sid of [init.sid,null]){
      const declined=await f.post('tools/call',{name:'inspection_run',arguments:{}},sid,{},route);
      assert.equal(declined.body.error?.code,-32602,scope);
    }
    assert.equal((await f.post('tools/list',{},init.sid)).status,404,scope);
    assert.equal((await f.post('tools/list',{},full.sid,{},route)).status,404,scope);
    const other=scope==='panel'?'runs':'panel';
    assert.equal((await f.post('tools/list',{},init.sid,{},'/mcp?scope='+other)).status,404,scope);
  }
  for(const route of ['/mcp?scope=unknown','/mcp?scope=','/mcp?scope=panel&scope=logs']){
    assert.equal((await f.post('initialize',{},null,{},route)).status,400,route);
  }
  const attempted=await f.post('tools/call',{name:'test_run_review',arguments:{}},null,{},'/mcp?scope=panel');
  assert.equal(attempted.body.error?.code,-32602);
  assert.equal(storedRunReads,0);
  assert.equal(f.unrelatedCalls(),0);
  t.diagnostic('Tool catalog: '+JSON.stringify(measured));
});

test('firmware MCP reports both platforms without a configured station or exposing private state', async t=>{
  const reads=[];
  const desktopSnapshot=platform=>{
    reads.push(platform);
    return {
      supported:true,powerOnOnly:true,modes:[platform==='rk'?'upgrade':'download-only'],tool:'ready',busy:true,
      selection:{state:platform==='rk'?'checked':'selected',firmwareId:'PRIVATE-SELECTION',path:'D:/PRIVATE-FIRMWARE.img'},
      job:platform==='rk'?{platform,phase:'writing',percent:42,progressStage:'writing',id:'PRIVATE-JOB',
        targetLabel:'PRIVATE-SERIAL',candidates:[{id:'PRIVATE-USB'}],firmwareId:'PRIVATE-SELECTION',path:'D:/PRIVATE-FIRMWARE.img',
        log:'PRIVATE-TRACE',sha256:'PRIVATE-CHECKSUM'}:null,
    };
  };
  const f=await fixture(t,()=>assert.fail('Firmware does not load saved runs'),{},desktopSnapshot);
  const route='/mcp?scope=firmware';
  const init=await f.post('initialize',{protocolVersion:'2025-06-18'},null,{},route);
  assert.equal(init.status,200);
  const list=(await f.post('tools/list',{},init.sid,{},route)).body.result.tools;
  assert.deepEqual(list.map(tool=>tool.name).sort(),['firmware_flash','firmware_prepare','firmware_status']);
  const statusTool=list.find(tool=>tool.name==='firmware_status');
  assert.equal(statusTool.annotations.readOnlyHint,true);
  assert.equal(statusTool.inputSchema.additionalProperties,false);
  assert.deepEqual(statusTool.inputSchema.properties.platform.enum,['rk','mtk']);
  const request=(args={},name='firmware_status',sid=init.sid,url=route)=>
    f.post('tools/call',{name,arguments:args},sid,{},url);
  const read=async(args,sid,url)=>{
    const rpc=await request(args,'firmware_status',sid,url);
    assert.equal(rpc.status,200);
    const result=rpc.body.result;
    assert.equal(result.isError,false,JSON.stringify(result));
    const text=result.content[0].text;
    assert.doesNotMatch(text,/PRIVATE-/);
    const value=JSON.parse(text);
    if(result.structuredContent) assert.deepEqual(result.structuredContent,value);
    assert.equal(value.ok,true);
    assert.equal(value.canRunFromMcp,false);
    assert.ok(Number.isFinite(Date.parse(value.observedAt)));
    return value.platforms;
  };
  assert.deepEqual(reads,[]);
  const platforms=await read({});
  assert.deepEqual(platforms.map(x=>x.platform),['rk','mtk']);
  assert.deepEqual(reads,['rk','mtk']);
  const [rk,mtk]=platforms;
  assert.equal(rk.selection.state,'checked');
  assert.equal(rk.job.phase,'writing');
  assert.equal(rk.job.percent,42);
  assert.equal(mtk.job,null);
  for(const platform of platforms) assert.ok(typeof platform.nextAction==='string' && platform.nextAction.length>0);
  const old=await f.post('initialize',{protocolVersion:'2025-03-26'},null,{},route);
  assert.deepEqual((await read({platform:'mtk'},old.sid)).map(x=>x.platform),['mtk']);
  const full=await f.post('initialize',{protocolVersion:'2025-06-18'});
  assert.deepEqual((await read({platform:'rk'},full.sid,'/mcp')).map(x=>x.platform),['rk']);
  for(const args of [{platform:'other'},{path:'D:/PRIVATE-PATH'},{platform:'rk',confirm:true},{platform:['rk']},[],null]){
    const denied=await request(args);
    assert.equal(denied.body.result?.isError,true,JSON.stringify(args));
  }
  for(const name of ['firmware_arm','firmware_start','firmware_cancel','device_list','log_get']){
    assert.equal((await request({},name)).body.error?.code,-32602,name);
  }
  const unavailable=(await request({profileId:'line-rk',requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},'firmware_flash')).body.result;
  assert.equal(unavailable.isError,true);
  assert.equal(unavailable.structuredContent.code,'FIRMWARE_STATION_UNAVAILABLE');
  assert.equal((await request({},'firmware_status',init.sid,'/mcp')).status,404);
  assert.deepEqual(reads,['rk','mtk','mtk','rk']);
  assert.equal(f.unrelatedCalls(),0);
});

test('only a firmware-scoped session can submit one registered firmware plan to the station', async t=>{
  const calls=[], profiles=[{id:'line-rk',platform:'rk',mode:'upgrade'},{id:'line-mtk',platform:'mtk',mode:'download-only'},
    {id:'line-mtk-format',platform:'mtk',mode:'format-all-download',erasesData:true}];
  let job=null, online=true;
  const f=await fixture(t,()=>assert.fail('Firmware does not load saved runs'),{
    './firmware-mcp-local.cjs':{
      workerToken:()=> 'a'.repeat(64),
      callFirmwareStation:async(op,args)=>{
        calls.push({op,args});
        if(!online) return {ok:false,code:'FIRMWARE_STATION_UNAVAILABLE'};
        if(op==='status') return {ok:true,available:true,profiles,job};
        assert.equal(op,'start');
        const keys=Object.hasOwn(args,'confirmDataErase')?['confirmDataErase','profileId','requestId']:['profileId','requestId'];
        assert.deepEqual(Object.keys(args).sort(),keys);
        const profile=profiles.find(x=>x.id===args.profileId);
        if(!profile) return {ok:false,code:'MCP_FLASH_PROFILE_UNAVAILABLE'};
        if(profile.erasesData && args.confirmDataErase!==true) return {ok:false,code:'MCP_FLASH_DATA_ERASE_NOT_CONFIRMED'};
        if(job) return {ok:false,code:'MCP_FLASH_BUSY'};
        job={id:'fixture-job',profileId:profile.id,platform:profile.platform,mode:profile.mode,phase:'preparing',percent:null,
          ...(profile.erasesData?{erasesData:true}:{})};
        return {ok:true,job};
      },
    },
  });
  const firmware='/mcp?scope=firmware', panel='/mcp?scope=panel';
  const initialize=async route=>{
    const init=await f.post('initialize',{protocolVersion:'2025-06-18'},null,{},route);
    assert.equal(init.status,200);
    assert.ok(init.sid);
    return init.sid;
  };
  const [firmwareId,panelId,fullId]=await Promise.all([firmware,panel,'/mcp'].map(initialize));
  const list=async(sid,route)=>(await f.post('tools/list',{},sid,{},route)).body.result.tools;
  const flash=(await list(firmwareId,firmware)).find(x=>x.name==='firmware_flash');
  assert.deepEqual(flash.inputSchema.required.slice().sort(),['profileId','requestId']);
  assert.equal(flash.inputSchema.additionalProperties,false);
  assert.equal(flash.inputSchema.properties.confirmDataErase.type,'boolean');
  assert.equal(flash.annotations.readOnlyHint,false);
  assert.equal(flash.annotations.destructiveHint,true);
  assert.equal((await list(fullId,'/mcp')).length,27);
  assert.ok(!(await list(fullId,'/mcp')).some(x=>x.name==='firmware_flash'));
  const args={profileId:'line-rk',requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
  const submit=(value,sid,route=firmware)=>f.post('tools/call',{name:'firmware_flash',arguments:value},sid,{},route);
  for(const [sid,route] of [[null,firmware],[fullId,'/mcp'],[panelId,panel]]){
    assert.equal((await submit(args,sid,route)).body.error?.code,-32602,route);
  }
  for(const [sid,route] of [[panelId,firmware],[firmwareId,'/mcp'],[fullId,firmware]]){
    assert.equal((await submit(args,sid,route)).status,404,route);
  }
  for(const invalid of [
    {},{profileId:'line-rk'},null,[],{...args,filePath:'C:/private/firmware.img'},
    {...args,profileId:'../unsafe'},{...args,requestId:'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa'},
    {...args,requestId:'aaaaaaaa-aaaa-4aaa-1aaa-aaaaaaaaaaaa'},
    {...args,confirmDataErase:false},{...args,confirmDataErase:'true'},{...args,confirmDataErase:1},{...args,confirmDataErase:null},
    {...args,confirmDataErase:true,mode:'format-all-download'},
  ]){
    const denied=(await submit(invalid,firmwareId)).body.result;
    assert.equal(denied.isError,true,JSON.stringify(invalid));
    assert.equal(denied.structuredContent.code,'FIRMWARE_INVALID_ARGUMENT');
  }
  assert.deepEqual(calls,[]);
  const read=async()=>{
    const response=await f.post('tools/call',{name:'firmware_status',arguments:{}},firmwareId,{},firmware);
    assert.equal(response.status,200);
    assert.equal(response.body.result.isError,false);
    return response.body.result.structuredContent;
  };
  const ready=await read();
  assert.equal(ready.canRunFromMcp,true);
  assert.deepEqual(ready.station.profiles,profiles);
  assert.equal(ready.station.job,null);
  const accepted=(await submit(args,firmwareId)).body.result;
  assert.equal(accepted.isError,false);
  assert.deepEqual(accepted.structuredContent.job,job);
  assert.deepEqual(calls[1],{op:'start',args});
  job={...job,phase:'waiting-power-on'};
  assert.deepEqual((await read()).station.job,job);
  job=null;
  const formatArgs={profileId:'line-mtk-format',requestId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'};
  const unconfirmed=(await submit(formatArgs,firmwareId)).body.result;
  assert.equal(unconfirmed.isError,true);
  assert.equal(unconfirmed.structuredContent.code,'MCP_FLASH_DATA_ERASE_NOT_CONFIRMED');
  assert.match(unconfirmed.structuredContent.action,/confirmDataErase/);
  assert.match(unconfirmed.structuredContent.action,/擦除|清除|清空|格式化/);
  assert.equal(job,null);
  const confirmedArgs={...formatArgs,confirmDataErase:true};
  const formatted=(await submit(confirmedArgs,firmwareId)).body.result;
  assert.equal(formatted.isError,false);
  assert.equal(formatted.structuredContent.job.erasesData,true);
  assert.deepEqual(calls.at(-1),{op:'start',args:confirmedArgs});
  assert.equal(job.mode,'format-all-download');
  online=false;
  const unavailable=(await submit({...args,profileId:'line-mtk'},firmwareId)).body.result;
  assert.equal(unavailable.isError,true);
  assert.equal(unavailable.structuredContent.code,'FIRMWARE_STATION_UNAVAILABLE');
  const disconnected=await read();
  assert.equal(disconnected.canRunFromMcp,false);
  assert.equal(disconnected.station.available,false);
  const before=calls.length;
  f.setInactive();
  assert.equal((await submit(args,firmwareId)).status,403);
  assert.equal(calls.length,before);
  assert.equal(f.unrelatedCalls(),0);
});

test('firmware_prepare is isolated to an initialized firmware session and never calls the station worker', async t=>{
  const calls=[], discarded=[], draftRef='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const request={platform:'mtk',path:'C:/firmware/approved-by-user/merged'};
  const profileDraft={platform:'mtk',firmwarePath:request.path+'/download_agent/flash.xml',sha256:'a'.repeat(64)};
  let owner, stationCalls=0, disposals=0;
  const f=await fixture(t,()=>assert.fail('Firmware drafts do not load saved runs'),{
    './mcp-firmware-prepare.cjs':{createFirmwarePreparation:()=>({
      tools:[{name:'firmware_prepare',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:{type:'object',additionalProperties:false}}],
      call(name,args,sid){
        assert.equal(name,'firmware_prepare');
        calls.push({args:{...args},sid});
        if(args.draftRef) return String(args.draftRef)===draftRef && sid===owner
          ? {ok:true,draftRef,approved:false,state:'ready',profileDraft}
          : {ok:false,code:'FIRMWARE_PRESET_NOT_FOUND'};
        owner=sid;
        return {ok:true,draftRef,approved:false,state:'hashing',nextCheckMs:2500};
      },
      discardSession(sid){discarded.push(sid);if(sid===owner) owner=undefined;},
      dispose(){disposals++;},
    })},
    './firmware-mcp-local.cjs':{
      workerToken:()=> 'a'.repeat(64),
      callFirmwareStation:()=>{stationCalls++;assert.fail('Preparation must not contact the station');},
    },
  });
  const firmware='/mcp?scope=firmware', panel='/mcp?scope=panel';
  const initialize=async route=>(await f.post('initialize',{protocolVersion:'2025-06-18'},null,{},route)).sid;
  const [firmwareId,otherFirmwareId,panelId,fullId]=await Promise.all([firmware,firmware,panel,'/mcp'].map(initialize));
  assert.ok(firmwareId && otherFirmwareId && panelId && fullId);
  assert.notEqual(firmwareId,otherFirmwareId);
  const list=async(sid,route)=>(await f.post('tools/list',{},sid,{},route)).body.result.tools;
  assert.ok(!(await list(fullId,'/mcp')).some(tool=>tool.name==='firmware_prepare'));
  assert.ok(!(await list(panelId,panel)).some(tool=>tool.name==='firmware_prepare'));
  const prepare=(args,sid,route=firmware)=>f.post('tools/call',{name:'firmware_prepare',arguments:args},sid,{},route);
  for(const [sid,route] of [[null,firmware],[fullId,'/mcp'],[panelId,panel]]){
    assert.equal((await prepare(request,sid,route)).body.error?.code,-32602,route);
  }
  for(const [sid,route] of [[fullId,firmware],[firmwareId,panel]]){
    assert.equal((await prepare(request,sid,route)).status,404,route);
  }
  assert.deepEqual(calls,[]);
  const preparation=await prepare(request,firmwareId);
  assert.equal(preparation.status,200);
  assert.ok(preparation.body.result,JSON.stringify(preparation.body));
  const {result}=preparation.body;
  assert.equal(result.isError,false);
  assert.deepEqual(result.structuredContent,{ok:true,draftRef,approved:false,state:'hashing',nextCheckMs:2500});
  assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
  assert.equal((await prepare({draftRef},otherFirmwareId)).body.result.isError,true);
  assert.equal((await f.deleteSession(otherFirmwareId,firmware)).status,204);
  assert.deepEqual(discarded,[otherFirmwareId]);
  const ready=(await prepare({draftRef},firmwareId)).body.result;
  assert.equal(ready.isError,false);
  assert.deepEqual(ready.structuredContent,{ok:true,draftRef,approved:false,state:'ready',profileDraft});
  assert.deepEqual(calls,[{args:request,sid:firmwareId},{args:{draftRef},sid:otherFirmwareId},{args:{draftRef},sid:firmwareId}]);
  const incompatible=(await f.post('tools/call',{name:'firmware_flash',arguments:{draftRef}},firmwareId,{},firmware)).body.result;
  assert.equal(incompatible.isError,true);
  assert.equal(incompatible.structuredContent.code,'FIRMWARE_INVALID_ARGUMENT');
  assert.equal((await f.deleteSession(firmwareId,firmware)).status,204);
  assert.deepEqual(discarded,[otherFirmwareId,firmwareId]);
  assert.equal((await prepare({draftRef},firmwareId)).status,404);
  assert.equal(stationCalls,0);
  assert.equal(f.unrelatedCalls(),0);
  f.stop();
  await f.closed;
  assert.equal(disposals,1);
});

test('firmware MCP separates preparation, safe local power-on hints and transfer completion', async t=>{
  let job=null;
  const desktopSnapshot=platform=>({
    supported:true,powerOnOnly:true,modes:[platform==='rk'?'upgrade':'download-only'],tool:'ready',
    selection:{state:'checked'},busy:job?.phase!=='written',
    job:job?.platform===platform?job:null,
  });
  const f=await fixture(t,()=>assert.fail('Firmware does not load saved runs'),{},desktopSnapshot);
  const route='/mcp?scope=firmware';
  const init=await f.post('initialize',{protocolVersion:'2025-06-18'},null,{},route);
  const ask=async(platform,phase,extra={})=>{
    job={platform,phase,autoPowerOn:true,deadline:Date.now()+60_000,...extra};
    const request=await f.post('tools/call',{name:'firmware_status',arguments:{platform}},init.sid,{},route);
    const value=request.body.result.structuredContent;
    assert.equal(value.canRunFromMcp,false);
    const [view]=value.platforms;
    assert.equal(view.job.phase,phase);
    return view;
  };
  for(const [platform,ready] of [['rk','waiting'],['mtk','armed']]){
    const preparing=await ask(platform,'preparing',{preparation:'staging-firmware',preparationPercent:18});
    assert.deepEqual([preparing.job.waitingForPower,preparing.job.stage,preparing.job.percent],[false,'staging-firmware',18]);
    const armed=await ask(platform,ready);
    assert.equal(armed.job.waitingForPower,true,platform);
    assert.notEqual(armed.nextAction,preparing.nextAction,platform);
    const expired=await ask(platform,ready,{deadline:Date.now()-1000});
    assert.deepEqual([expired.job.expired,expired.job.waitingForPower],[true,false],platform);
    assert.notEqual(expired.nextAction,armed.nextAction,platform);
    const blocked=await ask(platform,ready,{code:'flash-usb-unavailable'});
    assert.deepEqual([blocked.job.code,blocked.job.waitingForPower],['flash-usb-unavailable',false],platform);
    const written=await ask(platform,'written',{percent:100});
    assert.deepEqual([written.job.writeCompleted,written.job.bootVerified,written.job.waitingForPower],[true,false,false],platform);
    assert.notEqual(written.nextAction,armed.nextAction,platform);
  }
  assert.equal(f.unrelatedCalls(),0);
});

test('the panel workflow answers from the latest record in one call and stops for empty sources', async t=>{
  const panel=require('../electron/lib/mcp-protocol-panel.cjs');
  const rows=Array.from({length:5},(_,i)=>({
    transaction:{id:10-i,status:'matched',writeState:'written',protocol:'tcl',
      replyCheck:{status:'fail',kind:'exact',expectedHex:'AB0010',mismatchIndex:2}},
    tx:{id:30-i,hex:'AA0102'},ack:{id:40-i,hex:'AB0200'},rx:{id:50-i,hex:'AB0020'},
  }));
  let calls=0, state='ready';
  const readPanel=(medium,limit,id)=>{
    calls++;assert.equal(medium,'rs232');
    if(state==='no-session') return null;
    return {sessionId:'offline-test-session',rows:state==='empty'?[]:id===undefined?rows.slice(0,limit):rows.filter(row=>row.transaction.id===id)};
  };
  const f=await fixture(t,()=>assert.fail('Panel review does not load saved runs'),{
    './mcp-protocol-panel.cjs':{...panel,call:(name,args)=>panel.call(name,args,readPanel)},
  });
  const route='/mcp?scope=panel';
  const init=await f.post('initialize',{protocolVersion:'2025-06-18'},null,{},route);
  const ask=async(args={})=>{
    const rpc=await f.post('tools/call',{name:'protocol_panel_review',arguments:{medium:'rs232',...args}},init.sid,{},route);
    assert.equal(rpc.status,200);assert.equal(rpc.body.result.isError,false);
    const value=JSON.parse(rpc.body.result.content[0].text);
    assert.deepEqual(value,rpc.body.result.structuredContent);
    return {value,bytes:rpc.bytes};
  };
  const recent=await ask();
  assert.equal(calls,1);
  assert.equal(recent.value.transactions.length,1);
  const [item]=recent.value.transactions;
  assert.deepEqual([item.transactionId,item.status,item.tx,item.ack,item.rx,item.expected,item.actual,item.mismatchIndex],
    [10,'fail','AA0102','AB0200','AB0020','AB0010','AB0020',2]);
  const five=await ask({limit:5});
  assert.equal(five.value.transactions.length,5);
  assert.deepEqual(five.value.transactions[0],item);
  assert.ok(recent.bytes*2<five.bytes);
  assert.deepEqual((await ask({sourceRef:recent.value.sourceRef,transactionId:10})).value.transactions,[item]);
  for(const unavailable of ['no-session','empty']){
    state=unavailable;
    const {value}=await ask();
    assert.deepEqual([value.ok,value.outcome,value.stop,value.transactions],[true,'no_records',true,[]],unavailable);
    assert.ok(typeof value.action==='string' && value.action.length>0,unavailable);
  }
  assert.equal(f.unrelatedCalls(),0);
  t.diagnostic('Panel response (same buffer): one transaction '+recent.bytes+' bytes; five '+five.bytes+' bytes');
});

test('read-only log scope keeps the result small but preserves filtering, statistics and requested pages', async t=>{
  const realtime=Array.from({length:250},(_,i)=>({raw:'fixture warning '+i,level:'W'}));
  const f=await fixture(t,()=>null,{'./log-analyzer.cjs':{
    getLogStore:()=>({realtime,file:[]}),getCurrentLogSource:()=>({}),getLogcatProc:()=>null,
  }});
  const route='/mcp?scope=logs';
  const init=await f.post('initialize',{protocolVersion:'2025-06-18'},null,{},route);
  const ask=async(name,args={},currentRoute=route,sid=init.sid)=>{
    const rpc=await f.post('tools/call',{name,arguments:{source:'realtime',...args}},sid,{},currentRoute);
    assert.equal(rpc.status,200);assert.ok(rpc.body.result,JSON.stringify(rpc.body));
    return {value:JSON.parse(rpc.body.result.content[0].text),bytes:rpc.bytes};
  };
  const small=await ask('log_get');
  assert.equal(small.value.limit,20);assert.equal(small.value.lines.length,20);assert.equal(small.value.total,250);
  const large=await ask('log_get',{},'/mcp',null);
  assert.equal(large.value.limit,200);assert.equal(large.value.lines.length,200);
  assert.ok(small.bytes*3<large.bytes);
  assert.deepEqual((await ask('log_get',{offset:2,limit:3})).value.lines,realtime.slice(2,5).map(row=>row.raw));
  const filtered=(await ask('log_filter',{filter:{text:'fixture warning'}})).value;
  assert.equal(filtered.total,250);assert.equal(filtered.limit,20);assert.equal(filtered.lines.length,20);
  assert.deepEqual((await ask('log_filter',{filter:{text:'fixture warning'},offset:3,limit:2})).value.lines,
    realtime.slice(3,5).map(row=>row.raw));
  const stats=(await ask('log_stats',{filter:{minLevel:'W'}})).value;
  assert.equal(stats.total,250);assert.equal(stats.levels.W,250);
  assert.equal(f.unrelatedCalls(),0);
  t.diagnostic('Log response (same buffer): focused default '+small.bytes+' bytes; full default '+large.bytes+' bytes');
});

test('a client can build a parameter-table draft and check only cached station information on /mcp, without pairing',async t=>{
  const draft=require('../electron/lib/mcp-task-draft.cjs').createDraftTools({
    preferences:async()=>({version:1,overrides:[],removed:[]}),stations:async()=>[],serial:()=>null,ip:()=>null,
  });
  const f=await fixture(t,()=>null,{'./mcp-task-draft.cjs':draft});
  const call=async(name,args)=>JSON.parse((await f.post('tools/call',{name,arguments:args})).body.result.content[0].text);
  const catalog=await call('protocol_catalog_search',{commandId:'lango-042'});assert.equal(catalog.ok,true,JSON.stringify(catalog));assert.equal(catalog.items.length,1);
  const prepared=await call('test_draft_prepare',{mode:'stress',rounds:2,steps:[{medium:'rs232',commandId:'lango-042',
    readback:{queryId:'lango-043',format:'byte',rows:[{parameters:{XX:20},expected:'20'}]}}]});
  assert.equal(prepared.ok,true);assert.equal(prepared.executed,false);
  assert.ok(draft.readDesktopDraft(prepared.draftRef));
  const checked=await call('station_preflight',{draftRef:prepared.draftRef});
  assert.equal(checked.ok,true);assert.notEqual(checked.status,'PASS');assert.equal(checked.executed,false);
  assert.equal(checked.runAuthorized,false);assert.ok(checked.issues.length);
  f.stop();assert.equal(draft.readDesktopDraft(prepared.draftRef),null);assert.equal(f.unrelatedCalls(),0);
});

for(const focused of [false,true]) test(focused
  ? 'all four offline workflows work within their own focused sessions'
  : 'one initialized MCP client can use all four offline workflows without issuing device commands', async t=>{
  const {record,writes}=await require('./helpers/task-agent-review-history.cjs')(), originalWrites=[...writes];
  const fs=require('node:fs/promises'),dir=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'veylo-offline-review-'));
  const file=path.join(dir,'task-center-history.json');t.after(async()=>{await fs.rm(file,{force:true});await fs.rmdir(dir);});
  require('../electron/lib/task-stress-checkpoint.cjs').atomicJson(file,{version:1,history:[record]});
  const [saved]=JSON.parse(await fs.readFile(file,'utf8')).history;
  const {reviewRecord}=require('../electron/lib/task-protocol-review.cjs');let current=true;
  const panel=require('../electron/lib/mcp-protocol-panel.cjs');
  const readPanel=(medium,limit,id)=>{
    assert.equal(medium,'rs232');assert.ok(limit>0);
    return {sessionId:'fixture-panel',rows:id===undefined||id===4?[{
      transaction:{id:4,status:'timeout',writeState:'written',protocol:'tcl'},
      tx:{id:1,hex:'AA01'},ack:{id:2,hex:'AB02'},
    }]:[]};
  };
  const draft=require('../electron/lib/mcp-task-draft.cjs').createDraftTools({
    preferences:async()=>({version:1,overrides:[],removed:[]}),stations:async()=>[],serial:()=>null,ip:()=>null,
  });
  const f=await fixture(t,id=>current && (id===undefined||id===saved.id)?{...reviewRecord(saved),isCurrent:()=>current}:null,{
    './mcp-protocol-panel.cjs':{ ...panel,call:(name,args)=>panel.call(name,args,readPanel) },
    './mcp-task-draft.cjs':draft,
  });
  const sessions=new Map();
  const route=scope=>scope?'/mcp?scope='+scope:'/mcp';
  for(const scope of focused?['panel','runs','evidence','draft']:['']){
    const init=await f.post('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'Offline Agent',version:'1'},capabilities:{}},null,{},route(scope));
    assert.equal(init.body.result.protocolVersion,'2025-06-18');assert.ok(init.sid);
    sessions.set(scope,init.sid);
  }
  const ask=async(name,args={})=>{
    const scope=focused?Object.keys(focusedTools).find(id=>focusedTools[id].includes(name)):'';
    const r=(await f.post('tools/call',{name,arguments:args},sessions.get(scope),{},route(scope))).body.result;
    assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);return r.structuredContent;
  };
  const run=await ask('test_run_review',{limit:1});
  assert.equal(run.runId,saved.id);assert.equal(run.nextOffset,1);assert.equal(run.summary.failedRounds,3);assert.equal(run.interrupted,true);
  assert.equal(run.plannedRounds,4);assert.equal(run.summary.totalRounds,4);assert.equal(run.summary.cancelledRounds,1);
  assert.ok(!JSON.stringify(run).includes('FIXTURE-COM-A'));
  const page=offset=>ask('test_run_review',{reviewRef:run.reviewRef,offset,limit:1});
  const inspect=transactionRef=>ask('protocol_transaction_review',{reviewRef:run.reviewRef,transactionRef});
  const read=await inspect(run.failures[0].transactionRefs[1]);
  assert.deepEqual([read.medium,read.role,read.commandId,read.caseStatus,read.expected,read.actual,read.rx],
    ['rs232','readback','lango-043','fail','20','15','FE09584248434D4402030FCF']);
  const excerpt=await ask('evidence_context',{reviewRef:run.reviewRef,evidenceRef:read.evidenceRef});
  assert.deepEqual([excerpt.round,excerpt.tx,excerpt.rx],[2,read.tx,read.rx]);
  const net=await inspect((await page(1)).failures[0].transactionRefs[0]);
  assert.deepEqual([net.targetIndex,net.round,net.medium,net.commandId,net.status,net.expected,net.actual,net.rx],
    [1,1,'ip-control','lango-005','fail','0..2','127','FE09584248434D4402087FCF']);
  const ack=await inspect((await page(2)).failures[0].transactionRefs[0]);
  assert.deepEqual([ack.protocol,ack.status,ack.ack,ack.rx],['tcl','unverified','AB050ADF4E',null]);
  current=false;assert.equal((await inspect(read.transactionRef)).code,'REVIEW_REFERENCE_EXPIRED');

  const panelReview=await ask('protocol_panel_review',{medium:'rs232'});
  const panelRow=await ask('protocol_panel_review',{medium:'rs232',sourceRef:panelReview.sourceRef,transactionId:4});
  assert.deepEqual([panelRow.transactions[0].status,panelRow.transactions[0].ack,panelRow.transactions[0].rx],['final-timeout','AB02',null]);

  const evidence=await openEvidenceFixture(t,path.join(dir,'fixture.zip'));
  const timeline=await ask('evidence_timeline');
  assert.notEqual(timeline.firstAnomalyRef,evidence.eventRef, 'the MCP session must not expose the stable desktop locator');
  assert.equal(timeline.firstAnomalyRef,timeline.events[0].eventRef);
  const around=await ask('evidence_event_context',{packageRef:timeline.packageRef,eventRef:timeline.firstAnomalyRef});
  assert.equal(around.ok,true,JSON.stringify(around));
  assert.equal(around.event.offsetMs,125);
  assert.match(around.sources[0].lines[0].text,/Timeout waiting for final data/);
  assert.ok(!JSON.stringify(around).includes('fixtureSECRET'));assert.equal(evidence.reads(),1);
  evidence.close();
  assert.equal((await ask('evidence_event_context',{packageRef:timeline.packageRef,eventRef:timeline.firstAnomalyRef})).code,'EVIDENCE_REFERENCE_EXPIRED');

  const catalog=await ask('protocol_catalog_search',{commandId:'lango-005',medium:'rs232'});
  assert.equal(catalog.items[0].commandId,'lango-005');
  const prepared=await ask('test_draft_prepare',{steps:[{medium:'rs232',commandId:catalog.items[0].commandId}]});
  assert.equal(prepared.saved,false);assert.equal(prepared.executed,false);
  const checked=await ask('station_preflight',{draftRef:prepared.draftRef});
  assert.equal(checked.runAuthorized,false);assert.equal(checked.executed,false);assert.notEqual(checked.status,'PASS');
  assert.match(checked.issues.find(i=>i.code==='DRAFT_SERIAL_UNKNOWN').action,/检查 RS232 连接/u);
  assert.deepEqual(writes,originalWrites);assert.equal(f.unrelatedCalls(),0);
});
