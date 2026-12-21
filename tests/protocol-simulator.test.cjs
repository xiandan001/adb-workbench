const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const simulator = () => require('../electron/lib/protocol-simulator.cjs');
const config = { model:'bench', seed:900, medium:'rs232' };
const custom = { id:'custom-8e4a3a56-9f0b-4d52-99f8-678ab0b0b6ab', category:'QA', template:'FE 08 58 42 48 43 4D 44 02 73 CF',
  reviewed:true, name:'Read fixture', note:'', replyCheck:{ kind:'range', min:18, max:24 } };
const prefs = command => ({ version:1, removed:[], overrides:[command] });

test('XBHCMD state, seed and fault traces are reproducible; composed frames pass the production reply checks', () => {
  const replay = () => {
    const host = simulator().createSimulation(config);
    const result = [];
    for (const commandId of ['lango-002','lango-005','lango-001','lango-021','lango-016','lango-042','lango-043']) {
      result.push(host.run({commandId, params:commandId==='lango-042'?{XX:57}:{}}));
    }
    assert.equal(result[1].rx.slice(-4,-2),'00');
    assert.equal(result[4].rx.slice(-4,-2),'0A');
    assert.equal(result[6].rx.slice(-4,-2),'39');
    assert.equal(host.state().volume,57);
    for (const row of result) { assert.equal(row.simulated,true); assert.equal(row.status,'pass',row.commandId); }
    for (const fault of simulator().faults) {
      const isolated=simulator().createSimulation(config);
      result.push(isolated.run({commandId:'lango-043',fault}));
    }
    return result;
  };
  assert.deepEqual(replay(),replay());
  assert.notEqual(simulator().createSimulation(config).state().volume,57);
});

test('TCL control ACK is never a verdict, late replies stay with the old turn, disconnect cannot keep sending',()=>{
  for(const medium of ['ip-control','rs232']) {
    const host=simulator().createSimulation({...config,medium});
    const query=fault=>host.run({commandId:'tcl-012',fault});
    for(const fault of ['normal','split','merged','duplicate','delay'])assert.equal(query(fault).status,'pass',fault);
    for(const fault of ['ack-only','late','reordered']) {
      const bad=query(fault); assert.notEqual(bad.status,'pass'); assert.ok(bad.ack);
      assert.equal(query('normal').status,'pass');
    }
    assert.equal(query('wrong').status,'fail');
    assert.equal(query('silent').status,'timeout');
    assert.equal(query('disconnect').status,'disconnected');
    assert.throws(()=>query('normal'),/SIM_DISCONNECTED/);
  }
});

test('custom commands require locally reviewed rules; unknown wire input cannot change device state',()=>{
  const create=command=>simulator().createSimulation(config,prefs(command));
  assert.throws(()=>create({...custom,reviewed:false}).run({commandId:custom.id}),/SIM_COMMAND/);
  const host=create(custom);
  assert.equal(host.run({commandId:custom.id}).status,'pass');
  assert.equal(host.run({commandId:custom.id,fault:'wrong'}).status,'fail');
  const before=host.state(); assert.throws(()=>host.wire(Buffer.from([1,2,3])),/SIM_COMMAND/); assert.deepEqual(host.state(),before);
});

test('only approved built-in abnormal samples become synthetic parameters, never stored paths, bytes, IDs or an automatic replay',()=>{
  const {previewSample}=simulator();
  const tx={ transaction:{commandId:'lango-043',sessionId:'private',status:'timeout'},tx:{hex:'SECRET'},ack:{id:77},file:'C:\\private.log' };
  assert.deepEqual(previewSample(tx),{version:1,simulated:true,commandId:'lango-043',fault:'ack-only'});
  assert.equal(previewSample({...tx,transaction:{...tx.transaction,commandId:'unknown'}}),null);
});

test('the explicit loopback-only virtual server handles segmented and coalesced frames, responds and releases its port',async t=>{
  const {openLoopback}=require('../electron/lib/protocol-simulation-endpoint.cjs');
  const host=simulator().createSimulation({...config,medium:'ip-control'});
  const listener=await openLoopback(host,{fault:'normal'});
  t.after(()=>listener.close());
  const {address,port}=listener;
  assert.equal(address,'127.0.0.1'); assert.ok(port>0);
  const socket=net.createConnection({host:address,port});
  t.after(()=>socket.destroy());
  await once(socket,'connect');
  const message=Buffer.from('FE09584248434D44030337CFFE08584248434D440203CF','hex');
  const response=new Promise((resolve,reject)=>{
    let data=Buffer.alloc(0);
    const timer=setTimeout(()=>reject(Error('no reply')),2500);
    socket.on('data',chunk=>{data=Buffer.concat([data,chunk]);if(data.length>=25){clearTimeout(timer);resolve(data.toString('hex').toUpperCase());}});
  });
  socket.write(message.subarray(0,4)); socket.write(message.subarray(4));
  assert.equal(await response,'FE0A584248434D4403033701CFFE09584248434D44020337CF');
  await listener.close();
  const next=net.createServer(); next.listen(port,address); await once(next,'listening');next.close();
  assert.equal(host.state().volume,55);
});

test('MCP simulation review is explicit, labelled even when empty, and cannot fall back to the hardware panel',()=>{
  const {call}=require('../electron/lib/mcp-protocol-panel.cjs');
  const read=()=>{throw Error('hardware read')};
  const empty=call('protocol_panel_review',{medium:'rs232',source:'simulated'},read);
  assert.equal(empty.simulated,true);assert.equal(empty.source,'simulated');assert.equal(empty.outcome,'no_records');
  assert.equal(call('protocol_panel_review',{medium:'rs232',source:'wrong'},read).ok,false);
});

test('every supported builtin matches the real rule; ACK-only commands never become PASS',()=>{
  const { simulationCatalog }=require('../electron/lib/protocol-simulation-rules.cjs');
  for (const entry of simulationCatalog()) {
    const host = simulator().createSimulation(config);
    const params = Object.fromEntries(entry.parameters.map(p => [p.key,p.options?.[0]?.value ?? p.min]));
    const ack = entry.protocol==='tcl' && !entry.command.ack2;
    for (const fault of ['normal','wrong']) {
      const row=host.run({commandId:entry.commandId,params,fault});
      assert.equal(row.status,ack?'acknowledged':fault==='wrong'?'fail':'pass',entry.commandId);
      if (ack) assert.equal(row.rx,null);
    }
  }
});

test('IPC permits only the trusted current document; simulated MCP source references expire after reset',async t=>{
  const { registerSimulation }=require('../electron/lib/protocol-simulation-ipc.cjs');
  const { call }=require('../electron/lib/mcp-protocol-panel.cjs');
  const { EventEmitter }=require('node:events');
  const { pathToFileURL }=require('node:url');
  const frame={url:pathToFileURL(require('node:path').join(__dirname,'dist/index.html')).href};
  const sender=Object.assign(new EventEmitter(),{mainFrame:frame,isDestroyed:()=>false});
  const owner={webContents:sender,isDestroyed:()=>false};
  let handle;
  t.after(registerSimulation({handle(_,fn){handle=fn;}},{getOwner:()=>owner,appRoot:__dirname,preferences:async()=>null}));
  const payload={...config,owner:require('node:crypto').randomUUID()};
  const invoke=(action,extras={})=>handle({sender,senderFrame:frame},{...payload,...extras,action});
  assert.equal(handle({sender,senderFrame:{...frame}},{...payload,action:'start'}).ok,false);
  assert.equal((await invoke('start')).ok,true);
  assert.equal((await invoke('listen')).ok,false);
  assert.equal((await invoke('run',{commandId:'lango-005'})).report.rows[0].simulated,true);
  const review=extras=>call('protocol_panel_review',{medium:'rs232',source:'simulated',...extras});
  const row=review();
  assert.equal(row.simulated,true);assert.equal(row.transactions[0].status,'pass');
  assert.equal(review({sourceRef:row.sourceRef,transactionId:1}).transactions[0].simulated,true);
  await invoke('start');
  assert.equal(review({sourceRef:row.sourceRef}).code,'SOURCE_CHANGED');
  sender.emit('render-process-gone'); assert.equal(review().outcome,'no_records');
});

test('import requires permission, displays only redacted facts and consumes a single-use preview without replay',async()=>{
  const {createSimulationService}=require('../electron/lib/protocol-simulation-ipc.cjs');
  let reads=0;
  const service=createSimulationService({preferences:async()=>null,readSample:()=>{
    reads++;return {transaction:{commandId:'lango-005',status:'timeout'},tx:{hex:'not copied'}};
  }});
  const payload={...config,owner:require('node:crypto').randomUUID()};
  const send=(action,params)=>service.request({...payload,action,...params});
  await send('start'); assert.equal((await send('preview')).ok,false);assert.equal(reads,0);
  const preview=await send('preview',{consent:true});assert.equal(preview.scenario.fault,'silent');
  assert.equal(JSON.stringify(preview).includes('not copied'),false);
  assert.equal((await send('confirm',{token:'wrong'})).ok,false);
  assert.equal((await send('confirm',{token:preview.token})).ok,true);
  assert.equal((await send('confirm',{token:preview.token})).ok,false);
  assert.equal((await send('read')).report.turn,0);
  await service.dispose();
});

test('a delayed endpoint start racing a switch to another target immediately releases the listener',async()=>{
  const {createSimulationService}=require('../electron/lib/protocol-simulation-ipc.cjs');
  let release,closed=0;
  const service=createSimulationService({preferences:async()=>null,open:()=>new Promise(done=>{release=done;})});
  const payload={...config,owner:require('node:crypto').randomUUID()};
  await service.request({...payload,action:'start'});
  const pending=service.request({...payload,action:'listen',confirm:true});
  await service.request({...payload,action:'stop'});
  release({close:async()=>closed++});
  assert.equal((await pending).ok,false);assert.equal(closed,1);
  assert.equal((await service.request({...payload,action:'run',commandId:'lango-005'})).ok,false);
});
