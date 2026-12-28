const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAdbUpdateRecovery } = require('../electron/lib/adb-update-recovery.cjs');

const first = '192.0.2.8:5555';
const second = '192.0.2.9:38071';
const ipv6 = '[2001:db8::a]:54789';
const device = (id, fields = {}) => ({ id, endpoint:id, transport:'adb', connectionType:'tcp', status:'device', ...fields });
const list = (...rows) => ({ ok:true, stdout:'* daemon started successfully *\nList of devices attached\n' +
  rows.map((row,i) => row + ' transport_id:' + (i+1) + '\n').join('') });
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value).map(byte => byte ^ 91),
  decryptString: value => Buffer.from(value).map(byte => byte ^ 91).toString(),
};

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'awb-update-wifi-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const ctx = {
    file:path.join(directory,'adb-update-connections.v1.bin'), time:Date.now(),
    devices:[device(first)], online:new Set(), calls:[], notifications:0,
  };
  ctx.read = () => list(...Array.from(ctx.online, id => id + ' device'));
  ctx.connect = address => {
    ctx.online.add(address);
    return { ok:true, stdout:'connected to ' + address };
  };
  ctx.create = (version='6.1.2', overrides={}) => createAdbUpdateRecovery({
    directory, version, storage, delays:[0,0,0], now:()=>ctx.time, knownDevices:()=>ctx.devices,
    notify:()=>{ ctx.notifications++; },
    runAdb:async args=>{
      ctx.calls.push([...args]);
      if (args[0]==='devices') return ctx.read();
      if (args[0]==='connect') return ctx.connect(args[1]);
      throw Error('Unexpected command');
    },
    ...overrides,
  });
  ctx.targets = () => ctx.calls.filter(args=>args[0]==='connect').map(args=>args[1]);
  t.after(() => {
    for (const args of ctx.calls) {
      if (args[0]==='connect') assert.equal(args.length,2);
      else assert.deepEqual(args,['devices','-l']);
    }
  });
  return ctx;
}

test('OTA rechecks live wireless targets, preserves ports and never restores USB, HDC or disconnected rows', async t=>{
  const f = await fixture(t);
  const stale = '192.0.2.10:5555', usb = '192.0.2.11:5555', other = '192.0.2.12:5555';
  f.devices = [
    device(first), device(second), device(ipv6), device(stale), device(usb),
    device('192.0.2.13:5555',{status:'unconfirmed'}), device('192.0.2.14:5555',{status:'offline'}),
    device('192.0.2.15:5555',{status:'unauthorized'}), device('192.0.2.16:5555',{transport:'hdc'}),
    device('192.0.2.17:5555',{connectionType:'usb'}),
  ];
  f.read = () => list(first+' device',second+' device',ipv6+' device',stale+' offline',usb+' device usb:2',
    other+' device',...f.devices.slice(5).map(row=>row.id+' device'));
  await f.create('6.1.1').save(true);
  assert.deepEqual(f.calls,[['devices','-l']]);
  const bytes = await fs.readFile(f.file);
  assert.ok(bytes.length>0 && !bytes.includes(first));
  f.devices = [];
  f.read = () => list(...Array.from(f.online,id=>id+' device'));
  await f.create().start('6.1.1');
  assert.deepEqual(f.targets().sort(),[first,second,ipv6].sort());
  assert.ok(f.notifications>0);
  f.online.clear();
  await f.create().start('6.1.1');
  assert.equal(f.targets().length,3,'handoff can only be consumed once');
});

test('manual update candidate does not start ADB while quitting and skips online or unauthorized targets on restart', async t=>{
  const f = await fixture(t);
  f.devices = [device(first),device(second),device(ipv6),device(first),device('USB123'),
    device('test._adb-tls-connect._tcp'),device('192.0.2.7:0'),device('192.0.2.7:65536'),
    device('192.0.2.256:5555'),device('hostname:5555'),device('192.0.2.7:5555 --help')];
  await f.create('6.1.1').save(false);
  assert.deepEqual(f.calls,[]);
  f.devices = [];
  f.read = () => list(second+' device',ipv6+' unauthorized',...Array.from(f.online,id=>id+' device'));
  const app = f.create();
  await Promise.all([app.start('6.1.1'),app.start('6.1.1')]);
  assert.deepEqual(f.targets(),[first]);
});

test('missing upgrade metadata, stale or wrong version and rollback discard recovery without contacting any devices', async t=>{
  const f = await fixture(t);
  for (const [from,to,elapsed] of [[null,'6.1.2',0],['6.1.1','6.1.1',0],['6.1.1','6.1.0',0],
    ['6.0.0','6.1.2',0],['6.1.1','6.1.2',31*60000]]) {
    await f.create('6.1.1').save(false);
    f.time += elapsed;
    await f.create(to).start(from);
    await f.create().start('6.1.1');
    assert.deepEqual(f.calls,[]);
  }
});

test('encryption unavailable or damaged recovery data never leads to a plaintext fallback or a connection', async t=>{
  const f=await fixture(t);
  await f.create('6.1.1',{storage:{isEncryptionAvailable:()=>false}}).save(false);
  assert.deepEqual(await fs.readdir(path.dirname(f.file)),[]);
  await fs.writeFile(f.file,Buffer.from('broken'));
  await f.create().start('6.1.1');
  for (const targets of [[first,'not-an-endpoint'],Array(33).fill(first)]) {
    await fs.writeFile(f.file,storage.encryptString(JSON.stringify({ version:'6.1.1', at:f.time, targets })));
    await f.create().start('6.1.1');
    await assert.rejects(fs.stat(f.file), { code:'ENOENT' });
  }
  assert.deepEqual(f.calls,[]);
});

test('a failed OTA probe cannot hand off stale registry rows; missing startup inventory never implies an empty list', async t=>{
  const f = await fixture(t);
  f.read = () => ({ok:false,timedOut:true});
  await f.create('6.1.1').save(true);
  await assert.rejects(fs.stat(f.file), { code:'ENOENT' });
  for (const stdout of ['* daemon starting *\n', 'List of devices attached\ninvalid response\n']) {
    f.devices = [device(first)];
    await f.create('6.1.1').save(false);
    f.devices = [];
    f.read = () => ({ok:true,stdout});
    await f.create().start('6.1.1');
    assert.deepEqual(f.targets(),[]);
    assert.equal(f.notifications,0);
  }
});

test('a rejected authorization ends automatic attempts and never falls through to another protocol', async t=>{
  const f=await fixture(t);
  await f.create('6.1.1').save(false);
  f.devices=[];
  f.connect=()=>({ok:true,stdout:'failed to authenticate to '+first});
  await f.create().start('6.1.1');
  assert.deepEqual(f.targets(),[first]);
  assert.equal(f.notifications,0);
});

test('an unauthorized device appearing after connect is neither treated as restored nor retried', async t=>{
  const f = await fixture(t);
  await f.create('6.1.1').save(false);
  f.devices = [];
  f.read = () => f.online.size ? list(first+' unauthorized') : list();
  await f.create().start('6.1.1');
  assert.deepEqual(f.targets(),[first]);
  assert.equal(f.notifications,0);
});

test('manual disconnect immediately before ordinary quit overrides the still-online cached device', async t=>{
  const f = await fixture(t);
  f.devices = [device(first),device(second)];
  const old = f.create('6.1.1');
  await old.start(null);
  await old.cancel(first,true);
  await old.save(false);
  assert.deepEqual(f.calls,[]);
  f.devices = [];
  await f.create().start('6.1.1');
  assert.deepEqual(f.targets(),[second]);
});

test('manual disconnect waits for the current automatic connect and prevents later attempts', async t=>{
  const f=await fixture(t);
  await f.create('6.1.1').save(false);
  f.devices=[];
  const ready=Promise.withResolvers(), pending=Promise.withResolvers();
  f.connect=()=>{ready.resolve();return pending.promise;};
  const app=f.create();
  const started=app.start('6.1.1');
  await ready.promise;
  let done=false;
  const cancelled=app.cancel(first,true).then(()=>{done=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  pending.resolve({ok:true,stdout:'connected to '+first});
  await Promise.all([started,cancelled]);
  assert.deepEqual(f.targets(),[first]);
  assert.equal(f.notifications,0);
});

test('quitting during startup cancels a delayed list result before any connection is launched', async t=>{
  const f = await fixture(t);
  await f.create('6.1.1').save(false);
  const ready = Promise.withResolvers(), pending = Promise.withResolvers();
  f.devices=[];
  f.read = () => { ready.resolve(); return pending.promise; };
  const app = f.create();
  const started = app.start('6.1.1');
  await ready.promise;
  const quit = app.save(false);
  pending.resolve(list());
  await Promise.all([started,quit]);
  assert.deepEqual(f.targets(),[]);
});

test('successful client output is not proof of an online device; retries are bounded and confirmed by inventory', async t=>{
  const f = await fixture(t);
  await f.create('6.1.1').save(false);
  f.devices = [];
  f.connect = () => ({ok:true,stdout:'connected to '+first});
  await f.create().start('6.1.1');
  assert.deepEqual(f.targets(),[first,first,first]);
  assert.equal(f.notifications,0);
});

test('manual intervention while retrying cancels only that endpoint, not another wireless device', async t=>{
  const f = await fixture(t);
  f.devices = [device(first),device(second)];
  await f.create('6.1.1').save(false);
  f.devices = [];
  const app = f.create();
  const original = f.connect;
  f.connect = id=>{
    if (id===first) app.cancel(first);
    else if (f.targets().filter(target=>target===second).length===2) return original(second);
    return {ok:false,stderr:'unavailable'};
  };
  await app.start('6.1.1');
  assert.deepEqual(f.targets().sort(),[first,second,second].sort());
  assert.ok(f.notifications>0);
});

test('same-version over-install and ordinary restart reuse the recent handoff without reading connection history', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(path.dirname(f.file),'connection_history.json'), JSON.stringify([device(ipv6)]));
  f.devices = [device(first), device(second)];
  await f.create().save(false);
  f.devices = [];
  await f.create().start(null);
  assert.deepEqual(f.targets(), [first, second]);
  f.online.clear();
  await f.create().start(null);
  assert.equal(f.targets().length, 2, 'consumed once');
});

test('an interrupted installer can use the encrypted last online snapshot and forget a manual disconnect', async t => {
  const f = await fixture(t);
  let writes = 0;
  const active = f.create('6.1.2',{storage:{...storage, encryptString:text=>{writes++;return storage.encryptString(text);}}});
  await active.start(null);
  const rows = [device(first), device(second), device(ipv6,{status:'unauthorized'}), device('USB',{connectionType:'usb'})];
  await active.observe(rows);
  await active.observe(rows);
  assert.equal(writes,1,'an unchanged poll must not touch disk');
  f.time+=6*60_000;
  await active.observe(rows);
  assert.equal(writes,2,'keep the snapshot fresh during long sessions');
  await active.cancel(first,true);
  await active.observe(rows);
  assert.ok(!(await fs.readFile(f.file)).includes(second));
  assert.deepEqual(f.calls,[]);
  await f.create('6.1.3').start('6.1.2');
  assert.deepEqual(f.targets(),[second]);
});

test('same-version recovery still rejects expired data and ignores untrusted versions', async t => {
  const f=await fixture(t);
  await f.create().save(false);
  f.time+=31*60_000;
  await f.create().start(null);
  assert.deepEqual(f.calls,[]);
  await f.create('6.1.3').save(false);
  await f.create().start(null);
  assert.deepEqual(f.calls,[]);
});

test('a live drop of a confirmed endpoint triggers one bounded cycle and cannot revive a manual disconnect', async t=>{
  const f=await fixture(t);
  const app=f.create();
  await app.start(null);
  await app.observe([device(first),device(second)]);
  await app.cancel(second,true);
  f.connect=()=>({ok:false,stderr:'offline'});
  await app.observe([]);
  await new Promise(resolve=>setImmediate(resolve));
  await app.observe([]);
  assert.deepEqual(f.targets(),[first,first,first]);
  assert.equal(f.notifications,0);
  await app.observe([device(first),device(second)]);
  await app.observe([device(first,{status:'unauthorized'}),device(second,{status:'offline'})]);
  assert.deepEqual(f.targets(),[first,first,first]);
});

test('a device that becomes ready between attempts refreshes the list, without a second connect', async t=>{
  const f=await fixture(t);
  await f.create().save(false);
  let probes=0;
  f.read=()=>++probes<3 ? list() : list(first+' device');
  f.connect=()=>({ok:true,stdout:'connected to '+first});
  await f.create().start(null);
  assert.equal(f.notifications,1);
  assert.deepEqual(f.targets(),[first]);
});

test('one delayed device can still be recovered after the old three-attempt limit', async t=>{
  const f=await fixture(t);
  await f.create().save(false);
  const connect=f.connect;
  f.connect=id=>f.targets().length<4?{ok:false,stderr:'offline'}:connect(id);
  await f.create('6.1.2',{delays:[0,0,0,0,0]}).start(null);
  assert.equal(f.notifications,1);
  assert.equal(f.targets().length,4);
});

test('quitting after an unconfirmed read retains only recently verified connections from this session', async t=>{
  const f=await fixture(t);
  const app=f.create();
  await app.start(null);
  await app.observe([device(first),device(second)]);
  const lost={status:'unconfirmed',confirmedStatus:'device',lastConfirmedAt:f.time-1000};
  f.devices=[device(first,lost),device(second,{...lost,lastConfirmedAt:f.time-31*60000}),device(ipv6,lost)];
  await app.save(false);
  assert.deepEqual(f.calls,[]);
  await f.create().start(null);
  assert.deepEqual(f.targets(),[first]);
});
