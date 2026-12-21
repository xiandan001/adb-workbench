const test = require('node:test'), assert = require('node:assert/strict');
const {fixture} = require('./helpers/mcp-scoped-fixture.cjs');
test('AC-13-1: global search, log settings and old help lead to the same inert page; explicit stop survives launch', async t=>{
  const {searchDestinations,filterSearchItems} = await import('../src/shared/workbenchSearch.js');
  const {settingsCategoryForSection} = await import('../src/shared/settingsNavigation.js');
  const destination=filterSearchItems(searchDestinations(),'MCP')[0].destination;
  assert.deepEqual(destination,{kind:'settings',id:'settings-agent'});
  assert.equal(settingsCategoryForSection(destination.id),'software');
  const f=await fixture(t);
  for(const origin of ['logs','help']) assert.equal((await f.invoke('openSettings',origin)).ok,true);
  assert.equal(f.opens(),2);
  assert.equal((await f.invoke('getInfo')).running,false);
  assert.equal((await f.start()).running,true);
  assert.equal((await f.invoke('getInfo')).running,true);
  await f.invoke('stop');
  assert.equal(f.settings().mcpServiceEnabled,false);
  assert.equal(await f.service.initMcpServer(),false);
  assert.equal((await f.invoke('getInfo')).running,false);
  assert.equal(f.actions(),0);
});
test('AC-13-1/2: review scope is read-only, full/legacy excludes firmware writes and panel rejects all unrelated actions', async t=>{
  const f=await fixture(t);await f.start();
  const listings={};
  for(const scope of ['review','panel','runs','evidence','draft','logs','firmware','full','']){
    const init=await f.post('initialize',{},scope);
    assert.equal(init.status,200,scope);
    const list=await f.post('tools/list',{},scope,init.sid);
    listings[scope||'legacy']=list.result.tools.map(tool=>tool.name);
    if(scope==='review') {
      assert.ok(list.result.tools.every(tool=>tool.annotations?.readOnlyHint===true));
      assert.ok(listings.review.includes('test_run_review'));
      assert.ok(!listings.review.includes('firmware_status'));
    }
    if(scope==='panel') {
      assert.deepEqual(listings.panel,['protocol_panel_review']);
      for(const name of ['device_list','capture_start','log_clear','firmware_status','firmware_flash','ai_analyze','test_run_review']){
        const blocked=await f.post('tools/call',{name,arguments:{}},scope,init.sid);
        assert.equal(blocked.error.code,-32602);
      }
    }
  }
  assert.deepEqual(listings.full,listings.legacy);
  assert.ok(listings.full.includes('device_list'));
  assert.ok(!listings.full.includes('firmware_flash'));
  assert.equal(f.actions(),0);
  t.diagnostic(JSON.stringify(listings));
});
test('AC-13-2/3: panel references do not cross MCP sessions, even on the same port and same retained transaction',async t=>{
  const panel=require('../electron/lib/mcp-protocol-panel.cjs');
  let reads=0;
  const read=()=>{reads++;return {sessionId:'local-session',rows:[{transaction:{id:4,commandId:'test',commandName:'power',status:'timeout',writeState:'written'},tx:{id:1,hex:'AB01'}}]}};
  const f=await fixture(t,{'./mcp-protocol-panel.cjs':{...panel,call:(name,args)=>panel.call(name,args,read)}});
  await f.start();
  const ask=(sid,extra={})=>f.post('tools/call',{name:'protocol_panel_review',arguments:{medium:'rs232',...extra}},'panel',sid);
  const a=(await f.post('initialize',{},'panel')).sid,b=(await f.post('initialize',{},'panel')).sid;
  const first=(await ask(a)).result.structuredContent, second=(await ask(b)).result.structuredContent;
  assert.ok(first.sourceRef);assert.notEqual(first.sourceRef,second.sourceRef);
  const ref={sourceRef:first.sourceRef,transactionId:4};
  assert.equal((await ask(b,ref)).result.isError,true);assert.equal(reads,2);
  assert.equal((await ask(a,ref)).result.structuredContent.ok,true);assert.equal(reads,3);
  await f.invoke('stop');await f.start();
  assert.equal((await ask(a,ref)).status,404);
  const c=(await f.post('initialize',{},'panel')).sid;
  assert.equal((await ask(c,ref)).result.isError,true);
  assert.equal(f.actions(),0);
});
