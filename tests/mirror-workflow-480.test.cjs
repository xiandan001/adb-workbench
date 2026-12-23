const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { createMirrorWorkflow } = require('../electron/lib/mirror-workflow.cjs');
const { createMirrorProfileStore } = require('../electron/lib/mirror-profile-store.cjs');
const { createMirrorSessionState } = require('../electron/lib/mirror-session-state.cjs');
const { deviceComparisonIdentity } = require('../electron/lib/task-run-manifest.cjs');

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'veylo-mirror480-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const contents = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
  const owner = { webContents: contents, isDestroyed: () => false }, event = { sender: contents, senderFrame: contents.mainFrame };
  const filename = path.join(directory, 'profiles.json'), profiles = createMirrorProfileStore({ filename });
  const state = createMirrorSessionState(); let generation = 1, reads = 0;
  const transport = options.transport || 'adb';
  const identity = deviceComparisonIdentity(transport === 'hdc' ? { transport: 'hdc', harmonyUdid: 'aabbccdd11223344' } : { androidId: 'aabbccdd11223344' });
  const ref = deviceId => ({ id: deviceId, transport, targetKey: deviceId, status: 'device', generation });
  const workflow = createMirrorWorkflow({ profiles, state, getOwner: () => owner, resolveRef: ref,
    textureStableMs: options.textureStableMs, inspectTransfer: options.inspectTransfer,
    identityTimeoutMs: options.identityTimeoutMs || 1500, readIdentity: async () => { reads++; return options.readIdentity ? options.readIdentity(identity) : identity; } });
  return { workflow, state, profiles, event, filename, contents, ref, reads: () => reads, replace() { generation++; } };
}

function ready(h, ticket, attemptNumber = 1, audioMode = 'default') {
  h.workflow.observe(ticket, { source:'mirror', transport:'adb', event:'ready', readiness:'texture', attemptNumber, audioMode, toolVersion:'5.0.1' });
}
async function waitForProfile(h,deviceId) {
  const deadline=Date.now()+2500;
  while(h.state.get(deviceId)?.profileStatus!=='saved'){
    assert.ok(Date.now()<deadline,'stable mirror was not remembered');
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  return (await h.profiles.list()).profiles[0];
}

test('a manual diagnosis is read-only, single-flight, and fenced to the failed session and owner', async t => {
  let calls = 0, resolve;
  const h = await fixture(t, { inspectTransfer: ({ deviceId, full, guard }) => {
    assert.equal(deviceId, 'fixture'); assert.equal(full, true); guard(); calls++;
    return new Promise(done => { resolve = done; });
  }});
  const {ticket} = await h.workflow.prepare(h.event, 'fixture');
  const args = { sessionId:ticket.id, deviceId:'fixture' };
  const inspect = () => h.workflow.diagnose(h.event, args);
  await assert.rejects(inspect(), { code:'MIRROR_SESSION' });
  h.workflow.fail(ticket,'ADB_SYNC_CLOSED');
  await assert.rejects(h.workflow.diagnose({}, args), { code:'MIRROR_OWNER' });
  await assert.rejects(h.workflow.diagnose(h.event, {...args, deviceId:'different'}), { code:'MIRROR_SESSION' });
  const first = inspect(), second = inspect();
  assert.equal(calls,1);
  const result = { connection:'ok', transfer:'ok', directory:'ok', reason:'NONE' };
  resolve(result);
  for (const pending of [first, second]) assert.deepEqual(await pending, { ok:true, ...result });
  assert.equal(h.state.get('fixture').reason, 'ADB_SYNC_CLOSED');
  const stale = inspect();
  h.replace();
  resolve(result);
  await assert.rejects(stale, { code:'MIRROR_DEVICE_CHANGED' });
});

test('stable Android output remembers safe options in the background without reporting a manual confirmation', async t=>{
  const h=await fixture(t,{textureStableMs:5});
  const settings={bitrate:'16 Mbps',maxSize:'1280',screenOff:true,stayAwake:true};
  const start=await h.workflow.prepare(h.event,'USB-A',settings);
  h.workflow.observe(start.ticket,{source:'mirror',transport:'adb',event:'startup-unconfirmed',attemptNumber:1,readiness:'process-grace'});
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(h.reads(),0);
  ready(h,start.ticket);ready(h,start.ticket);
  const saved=await waitForProfile(h,'USB-A');
  assert.equal(saved.verification,'stable-texture');
  assert.deepEqual(saved.settings,{bitrate:'16 Mbps',maxSize:'1280',audioMode:'default'});
  assert.equal(h.reads(),1);
  assert.equal(h.state.get('USB-A').pictureConfirmed,false);
  const reused=await h.workflow.prepare(h.event,'192.0.2.9:5555',settings);
  assert.equal(reused.profileMode,'remembered');
  ready(h,reused.ticket);
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(h.reads(),2,'no redundant identity read or rewrite when unchanged');
});

test('audio fallback retires the first attempt and remembers only the effective audio mode',async t=>{
  const h=await fixture(t,{textureStableMs:5}),start=await h.workflow.prepare(h.event,'A',{bitrate:'8 Mbps'});
  ready(h,start.ticket);
  h.workflow.beginAudioFallback(start.ticket,1);
  ready(h,start.ticket,1);
  ready(h,start.ticket,2,'disabled');
  const saved=await waitForProfile(h,'A');
  assert.equal(saved.settings.audioMode,'disabled');
  assert.equal(h.reads(),1);
});

test('early exit, startup failure, lost ownership and changed device cannot replace the previous profile',async t=>{
  const h=await fixture(t,{textureStableMs:5});
  const start=await h.workflow.prepare(h.event,'A',{bitrate:'4 Mbps'});
  ready(h,start.ticket);await waitForProfile(h,'A');
  const original=await fs.readFile(h.filename);
  for(const [index,kind] of ['exit','failure','fail','changed'].entries()){
    const {ticket}=await h.workflow.prepare(h.event,'new-'+index,{bitrate:'32 Mbps'});
    ready(h,ticket);
    if(kind==='changed')h.replace();
    else if(kind==='fail')h.workflow.fail(ticket);
    else h.workflow.observe(ticket,{source:'mirror',transport:'adb',event:kind,attemptNumber:1,exitCode:1});
  }
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.deepEqual(await fs.readFile(h.filename),original);
});

test('disconnect during an automatic identity check cannot commit',async t=>{
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const h=await fixture(t,{textureStableMs:1,readIdentity:async value=>{await waiting;return value;}});
  const start=await h.workflow.prepare(h.event,'A');
  ready(h,start.ticket);
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(h.reads(),1);h.replace();release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.state.get('A').profileStatus,'error');
  assert.equal((await h.profiles.list()).profiles.length,0);
});

test('first start performs no identity probe; explicit picture confirmation stores safe configuration and reuses it across a verified connection alias', async t => {
  const h = await fixture(t), settings = { bitrate: '8 Mbps', maxSize: '1280', screenOff: true, stayAwake: true };
  const start = await h.workflow.prepare(h.event, 'USB-A', settings);
  assert.equal(h.reads(), 0);
  h.workflow.observe(start.ticket, { source: 'mirror', transport: 'adb', event: 'ready', attemptNumber: 1, readiness: 'texture', audioMode: 'disabled', toolVersion: '5.0.1' });
  assert.equal(h.state.get('USB-A').pictureConfirmed, false);
  assert.equal((await h.workflow.confirm(h.event, { deviceId: 'USB-A', sessionId: start.ticket.id })).ok, true);
  const saved = JSON.parse(await fs.readFile(h.filename, 'utf8'));
  assert.deepEqual(saved.profiles[0].settings, { bitrate: '8 Mbps', maxSize: '1280', audioMode: 'disabled' });
  assert.doesNotMatch(JSON.stringify(saved), /USB-A|screenOff|stayAwake|aabbccdd11223344/);
  const next = await h.workflow.prepare(h.event, '192.0.2.4:5555', settings);
  assert.equal(next.audioMode, 'disabled'); assert.equal(next.profileMode, 'remembered'); assert.equal(h.reads(), 2);
  assert.equal(next.settings.screenOff, true, 'Only current explicit global power settings remain; saved profiles never add them');
});

test('current owner/frame and device generation are checked again after asynchronous identity reads', async t => {
  const h = await fixture(t), start = await h.workflow.prepare(h.event, 'A', { bitrate: '8 Mbps', maxSize: '0' });
  h.workflow.observe(start.ticket, { source: 'mirror', transport: 'adb', event: 'ready', attemptNumber: 1, readiness: 'texture' });
  await assert.rejects(h.workflow.confirm({ ...h.event, senderFrame: {} }, { deviceId: 'A', sessionId: start.ticket.id }), { code: 'MIRROR_OWNER' });
  h.replace();
  await assert.rejects(h.workflow.confirm(h.event, { deviceId: 'A', sessionId: start.ticket.id }), { code: 'MIRROR_DEVICE_CHANGED' });
  await assert.rejects(fs.stat(h.filename), { code: 'ENOENT' });
});

test('corrupt profiles or a failed atomic rename never replace their bytes and do not prevent ordinary mirroring', async t => {
  const h = await fixture(t); await fs.writeFile(h.filename, '{corrupt');
  const start = await h.workflow.prepare(h.event, 'A', { bitrate: '4 Mbps', maxSize: '720' });
  assert.equal(start.profileMode, 'global'); assert.equal(h.state.get('A').profileStatus, 'error');
  assert.equal(await fs.readFile(h.filename, 'utf8'), '{corrupt');
});

test('navigation during identity read cannot save and repeated confirmations share one read', async t => {
  let resolve; const waiting = new Promise(done => { resolve = done; });
  const h = await fixture(t, { readIdentity: async identity => { await waiting; return identity; } });
  const start = await h.workflow.prepare(h.event, 'A', { bitrate: '8 Mbps', maxSize: '0' });
  h.workflow.observe(start.ticket, { source: 'mirror', transport: 'adb', event: 'ready', attemptNumber: 1, readiness: 'texture' });
  const request = { deviceId: 'A', sessionId: start.ticket.id };
  const first = h.workflow.confirm(h.event, request), second = h.workflow.confirm(h.event, request);
  h.contents.emit('did-start-navigation', {}, 'file:///reload', false, true); resolve();
  await assert.rejects(first, { code: 'MIRROR_OWNER' }); await assert.rejects(second, { code: 'MIRROR_OWNER' });
  assert.equal(h.state.get('A').profileStatus, 'error');
  assert.equal(h.reads(), 1); await assert.rejects(fs.stat(h.filename), { code: 'ENOENT' });
});

test('identity timeout preserves previous profiles and falls back to current global settings without a new mirror retry', async t => {
  let hang = false; const h = await fixture(t, { identityTimeoutMs: 5, readIdentity: identity => hang ? new Promise(() => {}) : identity });
  const start = await h.workflow.prepare(h.event, 'A', { bitrate: '8 Mbps', maxSize: '0' });
  h.workflow.observe(start.ticket, { source: 'mirror', transport: 'adb', event: 'ready', attemptNumber: 1, readiness: 'texture' });
  await h.workflow.confirm(h.event, { deviceId: 'A', sessionId: start.ticket.id }); const before = await fs.readFile(h.filename);
  hang = true; const next = await h.workflow.prepare(h.event, 'B', { bitrate: '4 Mbps', maxSize: '720' });
  assert.equal(next.profileMode, 'global'); assert.equal(next.settings.bitrate, '4 Mbps'); assert.deepEqual(await fs.readFile(h.filename), before);
});

test('native HDC readiness saves only after the verified decoded result and fences an older window ordinal', async t => {
  const h = await fixture(t, { transport: 'hdc' }), start = await h.workflow.prepare(h.event, 'hdc:A', { bitrate: '8 Mbps', maxSize: '0' });
  h.workflow.observeHdc('hdc:A', 3, h.ref('hdc:A'), { source: 'mirror', transport: 'hdc', event: 'opening', attemptNumber: 1 });
  assert.equal(h.state.get('hdc:A').pictureConfirmed, false); assert.equal(h.reads(), 0);
  h.workflow.completeHdc(start.ticket, 3);
  const deadline = Date.now() + 2000;
  while (!(await h.profiles.list()).profiles.length) { assert.ok(Date.now() < deadline); await new Promise(resolve => setImmediate(resolve)); }
  const saved = (await h.profiles.list()).profiles[0]; assert.equal(saved.verification, 'decoded-frame'); assert.deepEqual(saved.settings, { audioMode: 'disabled' });
  assert.equal(h.state.get('hdc:A').pictureConfirmed, true); assert.equal(h.state.get('hdc:A').readiness, 'decoded-frame');
  h.workflow.observeHdc('hdc:A', 2, h.ref('hdc:A'), { source: 'mirror', transport: 'hdc', event: 'exit', attemptNumber: 1, exitCode: 1 });
  assert.equal(h.state.get('hdc:A').phase, 'running');
});
