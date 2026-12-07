const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSerialService } = require('../electron/lib/serial-service.cjs');
const { createSerialWorkspaces } = require('../electron/lib/serial-workspaces.cjs');
const { createSerialController } = require('../electron/lib/serial.cjs');
const { DEFAULT_CONFIG } = require('../electron/lib/serial-policy.cjs');

test('manual IPC publishes one ordered fast-RX/TX batch, replies without history, and never resends on stale session', async t => {
  let controller, sends = 0, fullReads = 0;
  const socket = Object.assign(new EventEmitter(), { open(cb) { this.isOpen = true; cb(); }, close(cb) { this.isOpen = false; this.emit('close'); cb(); },
    write(bytes, cb) { sends++; assert.equal(bytes.toString('hex'), 'fe08584248434d440208cf'); this.emit('data', Buffer.from('fe09584248434d44020801cf','hex')); cb(); }, drain(cb) { cb(); } });
  const ws = createSerialWorkspaces({ createService: (_, onChange) => createSerialService({ onChange, listPorts: async () => [{path:'FIXTURE_COM'}], createPort: () => socket }), onChange: d => controller.publish(d) });
  const packets = [];
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: (name, data) => packets.push({name, data}) });
  const handlers = new Map(); controller = createSerialController({ workspaces: { ...ws, snapshot: (...a) => {fullReads++; return ws.snapshot(...a);}, snapshots: () => { fullReads++; return ws.snapshots(); } },
    getOwner: () => ({webContents:sender,isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false}) });
  controller.register({handle:(name, fn)=>handlers.set(name,fn)}); t.after(() => ws.dispose());
  const invoke = (name, args) => handlers.get('serial:' + name)({sender},args);
  const { snapshot } = await invoke('connect',{workspace:'rs232',path:'FIXTURE_COM',config:DEFAULT_CONFIG});
  await invoke('subscribe',{active:true}); fullReads = 0;
  const message = {workspace:'rs232',sessionId:snapshot.sessionId,mode:'hex',content:'FE08584248434D440208CF',protocolCommandId:'lango-005',lineEnding:'none'};
  const result = await invoke('send',message);
  assert.deepEqual(Object.keys(result).sort(), ['receipt','success']); assert.equal(result.success,true);
  const delta = packets.find(p=>p.name==='serial:changed' && p.data.workspace==='rs232' && p.data.txBytes > 0)?.data;
  assert.ok(delta); assert.deepEqual(result.receipt,{workspace:'rs232',sessionId:snapshot.sessionId, revision:delta.revision});
  assert.deepEqual(delta.entries.map(row=>row.direction),['RX','TX']); assert.equal(delta.transactions[0].replyCheck.status,'pass');
  const stale = await invoke('send',{...message,sessionId:'wrong'}); assert.equal(stale.success,false); assert.equal(sends,1);
  assert.deepEqual(await invoke('subscribe',{active:false}),{success:true}); assert.equal(fullReads,0);
});
