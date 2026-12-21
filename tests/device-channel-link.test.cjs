const test = require('node:test');
const assert = require('node:assert/strict');
const { registerDiscoveredDevices, resolveDeviceRef } = require('../electron/lib/device-registry.cjs');

const phone = { boot:'ca1d147b-1f6d-4049-b847-6ef97dc7d956', android:'7f64a93dec0871ac', serial:'SHFT726861TR', version:'rk-v5' };
const other = { boot:'22a8d353-666b-4ab8-bfd3-580cf436a537', android:'f3353ea14ec7ebe9', serial:'SGXP718811TY' };
const usb = { id:'0123456789ABCDEF', connectionType:'usb', status:'device', serverSession:1, transportId:'8' };
const wifi = { ...usb, id:'192.0.2.1:5555', connectionType:'tcp', transportId:'3' };
const second = { ...usb, id:'other', transportId:'15' };
const output = fields => Object.entries(fields).map(([k,v]) => k+'='+v).join('\n');
const reply = fields => ({ok:true,stdout:output(fields)});
const channels = () => import('../src/shared/deviceChannels.js');
const links = () => require('../electron/lib/device-channel-link.cjs');
function proven(devices, identities) {
  return registerDiscoveredDevices('adb', devices).map((device, i) => ({
    ...device, proof:links().channelProof(output(identities[i]))
  }));
}

test('AC04-1: 3 transports → 2 cards, USB preference, explicit selection, alias, pins and raw endpoint view', async () => {
  const { deviceChannelCards } = await channels();
  const rows = proven([wifi,usb,second],[phone,phone,other]);
  const options = { names:{[usb.id]:'研发机'}, pinnedIds:[usb.id] };
  const cards = deviceChannelCards(rows,options);
  const { resolveActiveDeviceId } = await import('../src/shared/deviceWorkflow.js');
  assert.equal(resolveActiveDeviceId('',rows),usb.id);
  assert.equal(cards.length,2);
  assert.equal(cards[0].id,usb.id);
  assert.equal(cards[0].channels.length,2);
  assert.equal(cards[0].proof.version,phone.version);
  assert.equal(cards[0].assetName,'研发机');
  const selected = deviceChannelCards(rows,{...options,activeId:wifi.id})[0];
  assert.equal(selected.id,wifi.id);
  assert.equal(selected.assetName,'研发机');
  assert.equal(selected.assetPinned,true);
  assert.equal(selected.assetKey,cards[0].assetKey);
  assert.equal(deviceChannelCards(rows,{raw:true}).length,3);
  assert.equal(deviceChannelCards(rows,{unlinked:[selected.assetKey]}).length,3);
  assert.equal(deviceChannelCards(rows.slice(0,1),options)[0].channels.length,1);
});

test('AC04-2: weak serial, reused IP, contradictory or incomplete proofs cannot link; stable and boot proofs stay separate', async () => {
  const { deviceChannelCards } = await channels();
  const same = { serial:usb.id, model:'panel' };
  for (const [a,b] of [[same,same],[phone,other],[phone,{...phone,serial:other.serial}],[phone,{...phone,boot:other.boot}],
    [phone,{...phone,android:other.android}],[phone,{...phone,boot:''}],[phone,{...phone,serial:''}]]) {
    assert.equal(deviceChannelCards(proven([usb,wifi],[a,b])).length,2);
  }
  assert.equal(deviceChannelCards(proven([usb,second,wifi],[phone,phone,phone])).length,3);
  const [a,b]=proven([usb,wifi],[phone,{...phone,boot:other.boot}]);
  assert.equal(a.proof.assetKey,b.proof.assetKey);
  assert.notEqual(a.proof.boot,b.proof.boot);
  assert.ok(!JSON.stringify(a.proof).includes(phone.android));
  assert.ok(!JSON.stringify(a.proof).includes(phone.serial));
  assert.ok(!JSON.stringify(a.proof).includes(phone.boot));
});

test('refresh keeps the verified card and selected endpoint across missing evidence without transferring old proofs',async()=>{
  const {deviceChannelCards,refreshDeviceGroups}=await channels();
  const rows=proven([wifi,usb,second],[phone,phone,other]);
  const bare=rows.map(({proof,...row})=>row);
  const verified=refreshDeviceGroups([],rows,false);
  for(const activeId of [usb.id,wifi.id]){
    let groups=verified;
    for(const status of ['device','unconfirmed','device']){
      const fresh=bare.map(row=>({...row,status}));
      groups=refreshDeviceGroups(groups,fresh,false);
      const cards=deviceChannelCards(fresh,{groups,activeId});
      assert.equal(cards.length,2);
      assert.equal(cards[0].id,activeId);
      assert.equal(cards[0].status,status);
      assert.equal(cards[0].proof,undefined);
      assert.equal(cards[0].linkState,status==='device'?'linked':'checking');
      assert.equal(deviceChannelCards(fresh,{groups,raw:true}).length,3);
      assert.equal(deviceChannelCards(fresh,{groups,unlinked:[verified[0].key]}).length,3);
      assert.equal(deviceChannelCards(fresh.slice(0,1),{groups})[0].channels,undefined);
    }
    const partial=[rows[0],{...bare[1],generation:99,transportId:'44'},rows[2]];
    const pending=refreshDeviceGroups(groups,partial,true);
    const interim=deviceChannelCards(partial,{groups:pending,activeId});
    assert.equal(interim.length,2);
    assert.equal(interim[0].id,activeId);
    assert.equal(interim[0].linkState,'checking');
    assert.equal(interim[0].channels[0].transportId,'44');
    assert.equal(refreshDeviceGroups(pending,partial,false).length,0);
    assert.equal(refreshDeviceGroups(groups,[rows[0],rows[2]],true).length,0);
    const moved=refreshDeviceGroups(groups,[{...rows[0],proof:rows[2].proof},...partial.slice(1)],true);
    assert.deepEqual(moved.map(group=>group.members.map(row=>row.id)),[[second.id,wifi.id]]);
  }
});

test('AC04-3 / B06: failover follows the verified peer for new selection only, not another machine or stale work', async () => {
  const { nextLinkedChannel } = await channels();
  const rows = proven([usb,second,wifi],[phone,other,phone]);
  const old = rows[0], calls = [];
  const next = proven([second,wifi],[other,phone]);
  assert.equal(nextLinkedChannel(usb.id,rows,next),wifi.id);
  const { resolveActiveDeviceId } = await import('../src/shared/deviceWorkflow.js');
  assert.equal(resolveActiveDeviceId(usb.id,next,{adb:'ready'},rows),wifi.id);
  assert.equal(nextLinkedChannel(usb.id,rows,next,[old.proof.assetKey]),'');
  assert.equal(nextLinkedChannel(usb.id,rows,[next[0],{...next[1],generation:9}]),'');
  const write = () => calls.push(resolveDeviceRef(old.id,{deviceRef:old,requireBinding:true}).transportId);
  assert.throws(write,{code:'DEVICE_CHANGED'});
  proven([{...usb,transportId:'9'},wifi],[other,phone]);
  assert.throws(write,{code:'DEVICE_CHANGED'});
  assert.deepEqual(calls,[]);
});

test('AC04-2/3: history aggregation only after entitlement slice and query; unlink restores rows', async () => {
  const { historyGroups } = await channels();
  const { connectionHistoryView } = await import('../src/shared/connectionHistoryView.js');
  const assetKey = links().channelProof(output(phone)).assetKey;
  const entries = Array.from({length:6},(_,i)=>({id:String(i),deviceId:'host'+i,type:'wifi',...(i===0||i===5?{assetKey}:{})}));
  const basic = connectionHistoryView(entries,{isVip:false});
  assert.equal(historyGroups(basic.matches).length,5);
  assert.ok(!JSON.stringify(historyGroups(basic.matches)).includes('host5'));
  const all = entries.map(item=>({item}));
  assert.equal(historyGroups(all).length,5);
  assert.equal(historyGroups(all)[0].length,2);
  assert.equal(historyGroups(all,[assetKey]).length,6);
  assert.equal(entries.length,6);
});

test('verified transport-only reads coalesce; stale result is rejected and unknown Windows port needs matching USB evidence',async()=>{
  const { createChannelProbe } = links();
  const calls = [];
  const probe = createChannelProbe({
    adb: async args=>{calls.push(args);return reply(phone);},
    resolveTarget:async()=>({ ...usb, canWrite:true })
  });
  const rows = registerDiscoveredDevices('adb',[{...usb,connectionType:'unknown'},wifi]);
  const [first] = await Promise.all([probe.read(rows),probe.read(rows)]);
  assert.equal(first[0].proof.assetKey,first[1].proof.assetKey);
  assert.equal(first[0].proof.usb,true);
  await probe.read(rows);
  assert.equal(calls.length,2);
  assert.ok(calls.every(args=>args[0]==='-t' && args[2]==='shell'));
  const changed = registerDiscoveredDevices('adb',[{...usb,transportId:'9'}]);
  const pending = probe.read(changed);
  registerDiscoveredDevices('adb',[usb]);
  assert.ok(!(await pending)[0].proof);
});

test('incomplete boot identity retries on the next poll, backs off and stops after verification',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const rows=registerDiscoveredDevices('adb',[usb,wifi]);
  let reads=0;
  const probe=links().createChannelProbe({adb:async args=>{
    if(args[1]===usb.transportId)return reply(phone);
    reads++;
    return reply(reads<3 ? {...phone,android:''} : phone);
  }});
  const {deviceChannelCards}=await channels();
  assert.equal(deviceChannelCards(await probe.read(rows)).length,2);
  await probe.read(rows);
  assert.equal(reads,1);
  t.mock.timers.tick(5000);
  await probe.read(rows);
  assert.equal(reads,2);
  t.mock.timers.tick(5000);
  await probe.read(rows);
  assert.equal(reads,2);
  t.mock.timers.tick(30000);
  assert.equal(deviceChannelCards(await probe.read(rows)).length,1);
  t.mock.timers.tick(30000);
  await probe.read(rows);
  assert.equal(reads,3);
});

test('Windows USB labels arrive without waiting for identity and cannot authorize grouping or survive a replacement',async()=>{
  let completeIdentity, completeRoute, reads=0;
  const probe=links().createChannelProbe({
    adb:()=>new Promise(resolve=>{completeIdentity=resolve;}),
    resolveTarget:()=>{reads++;return new Promise(resolve=>{completeRoute=resolve;});}
  });
  const rows=registerDiscoveredDevices('adb',[{...usb,connectionType:'unknown'}]);
  const routes=probe.readRoutes(rows);
  const identity=probe.read(rows);
  completeRoute({...usb,canWrite:true});
  assert.equal(await routes,true);
  const early=probe.project(rows)[0];
  assert.equal(early.displayConnectionType,'usb');
  assert.equal(early.proof,undefined);
  assert.equal(early.connectionType,'unknown');
  assert.equal(reads,1);
  completeIdentity(reply(phone));
  assert.equal((await identity)[0].proof.usb,true);
  await probe.readRoutes(rows);
  assert.equal(reads,1);
  const changed=registerDiscoveredDevices('adb',[{...usb,connectionType:'unknown',transportId:'9'}]);
  assert.equal(probe.project(changed)[0].displayConnectionType,undefined);
  const pending=probe.readRoutes(changed);
  registerDiscoveredDevices('adb',[]);
  completeRoute({...changed[0],canWrite:true});
  assert.equal(await pending,false);
  assert.equal(probe.project(changed)[0].displayConnectionType,undefined);
});

async function channelBarRenderer() {
  const { transformWithOxc } = await import('vite');
  const { tr } = await import('../src/shared/i18n.js');
  const { channelLabel } = await import('../src/shared/deviceDiscovery.js');
  const { deviceStatusLabel } = await import('../src/shared/deviceWorkflow.js');
  const source = require('node:fs').readFileSync('src/components/DeviceChannelBar.jsx','utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default function DeviceChannelBar','function DeviceChannelBar');
  const result = await transformWithOxc(source+'\nglobalThis.draw=DeviceChannelBar;', 'DeviceChannelBar.jsx', {jsx:{runtime:'classic'}});
  const sandbox = { tr, useLocale:()=>{}, useId:()=>'channels', channelLabel,deviceStatusLabel,Link2Off:'link',Unplug:'disconnect',MoreHorizontal:'more',
    React:{createElement:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)})} };
  require('node:vm').runInNewContext(result.code,sandbox);
  return sandbox.draw;
}

test('cold inventory paints local cards immediately and never guesses a shared device from a name',async()=>{
  const {initialDeviceRows, deviceChannelCards} = await channels();
  const raw = registerDiscoveredDevices('adb',[wifi,{...usb,connectionType:'unknown'},second].map(row=>({...row,model:'Same'})));
  const interim = initialDeviceRows(raw);
  assert.deepEqual(interim.map(row=>row.id),[usb.id,second.id]);
  assert.equal(raw.length,3);
  for (const nonPair of [[raw[0]],raw.slice(1),[raw[0],{...raw[1],status:'unauthorized'}],
    [raw[0],{...raw[1],serverSession:2}],[raw[0],{...raw[1],transportId:''}]]) {
    assert.equal(initialDeviceRows(nonPair),nonPair);
  }
  const ready = proven([wifi,usb,second],[phone,phone,other]);
  for (const rows of [[ready[0],raw[1],ready[2]],[raw[0],ready[1],ready[2]],ready]) {
    assert.equal(deviceChannelCards(initialDeviceRows(rows)).length,2);
  }
  assert.equal(deviceChannelCards(ready)[0].channels.length,2);
  assert.equal(deviceChannelCards(initialDeviceRows(proven([wifi,usb],[other,phone]))).length,2);
  assert.equal(deviceChannelCards(raw).length,3);
});

test('only the card with switchable routes needs a bar, including when its neighbour has only USB or Wi-Fi',async()=>{
  const draw = await channelBarRenderer();
  const { deviceChannelCards } = await channels();
  const theme = {button:{}};
  for (const peer of [second, {...second,id:'192.0.2.2:5555',connectionType:'tcp'}]) {
    const rows = proven([usb,wifi,peer],[phone,phone,other]);
    const [dual, single] = deviceChannelCards(rows);
    assert.ok(draw({device:dual,theme}));
    for (const device of deviceChannelCards(rows,{raw:true})) assert.equal(draw({device,theme}),null);
    assert.equal(draw({device:single,theme}),null);
    assert.equal(draw({device:peer,theme}),null);
    assert.equal(draw({device:deviceChannelCards([rows[0]])[0],theme}),null);
    const [separated] = deviceChannelCards(rows,{unlinked:[dual.assetKey]});
    assert.ok(JSON.stringify(draw({device:separated,theme})).includes('恢复自动核验'));
  }
  const [conflict] = deviceChannelCards(proven([usb,second],[phone,phone]));
  assert.ok(JSON.stringify(draw({device:conflict,theme})).includes('身份信息冲突'));
});

test('live cards hide asset and build details while preserving routes, switching, disconnect and unlink',async()=>{
  const draw = await channelBarRenderer();
  const { deviceChannelCards,assetNumber } = await channels();
  const [device] = deviceChannelCards(proven([usb,wifi],[phone,phone]));
  const selected = [], disconnected = [];
  let unlinked = false;
  const tree = draw({device,theme:{button:{}},onSelect:id=>selected.push(id),
    onToggleLink:()=>{unlinked=true;},onDisconnect:id=>disconnected.push(id)});
  const buttons = [];
  const popovers = [];
  function text(node) {
    if (!node || typeof node!=='object') return node || '';
    if (node.type==='button') buttons.push(node);
    if (node.props.popover==='auto') popovers.push(node.props.id);
    return node.children.map(text).join('');
  }
  const output = text(tree);
  for (const label of ['USB','Wi-Fi',usb.id,wifi.id]) assert.ok(output.includes(label));
  for (const row of [usb,wifi,{connectionType:'unknown'},{connectionType:'unknown',displayConnectionType:'usb'}]) {
    assert.equal(draw({device:row,theme:{button:{}}}),null);
  }
  const trigger=buttons.find(item=>item.props.popoverTarget && !item.props.popoverTargetAction);
  assert.deepEqual(popovers,[trigger.props.popoverTarget]);
  for (const label of ['资产号','关联依据','Android ID',phone.version,assetNumber(device.assetKey)]) {
    assert.equal(JSON.stringify(tree).includes(label),false);
  }
  buttons.find(item=>item.props['aria-pressed']===false).props.onClick();
  buttons.find(item=>item.props['aria-label']?.includes(wifi.id)).props.onClick();
  buttons.at(-1).props.onClick();
  assert.deepEqual(selected,[wifi.id]);
  assert.deepEqual(disconnected,[wifi.id]);
  assert.ok(unlinked);
});

test('history IPC records only observed endpoints, preserves legacy entries and separates a reused IP',async()=>{
  const { connectWirelessDevice } = await import('../src/shared/wirelessConnection.js');
  const { historyGroups } = await channels();
  const { connectionHistoryView } = await import('../src/shared/connectionHistoryView.js');
  const probe = links().createChannelProbe({adb:async args=>reply(args[1]==='9'?other:phone)});
  const ipc = new Map();
  const fake = {exports:{}};
  let body = JSON.stringify([{deviceId:wifi.id,id:'legacy',type:'wifi'}]);
  require('node:vm').runInNewContext(require('node:fs').readFileSync('electron/lib/history.cjs','utf8'),{
    module:fake, require(key){
      if (key==='electron') return {app:{getPath:()=>'/fixture'}};
      if (key==='fs') return { existsSync:()=>true, readFileSync:()=>body, writeFileSync:(_path,value)=>{body=value;} };
      if (key==='./device-channel-link.cjs') return {channelProbe:()=>probe};
      if (key.startsWith('./')) return require('../electron/lib/'+key.slice(2));
      return require(key);
    }
  });
  fake.exports.register({handle:(name,fn)=>ipc.set(name,fn)});
  const connect = async devices => connectWirelessDevice(wifi.id,{
    bindHistory:true, refreshDevices:()=>probe.read(registerDiscoveredDevices('adb',devices)),
    api:{adbConnect:async()=>({success:true,deviceId:wifi.id}),
      saveConnectionHistory:entry=>ipc.get('history:save')(null,entry),
      loadConnectionHistory:()=>ipc.get('history:load')()}
  });
  const first = await connect([usb,wifi]);
  assert.deepEqual(Array.from(first.history,item=>item.deviceId),[wifi.id,usb.id,wifi.id]);
  const key = first.history[0].assetKey;
  assert.equal(first.history[1].assetKey,key);
  assert.equal(first.history[2].assetKey,undefined);
  const current = await connect([{...wifi,transportId:'9'}]);
  assert.equal(current.history.length,4);
  assert.notEqual(current.history[0].assetKey,key);
  const view = connectionHistoryView(current.history,{activated:true,scope:'vip'},{[key]:'旧机'});
  assert.equal(historyGroups(view.matches).length,3);
  assert.equal(historyGroups(view.matches,[key]).length,4);
  assert.equal(view.matches[0].title,'');
  assert.equal(view.matches[1].title,'旧机');
  assert.ok(!body.includes(phone.android) && !body.includes(phone.boot));
});
