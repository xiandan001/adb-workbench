const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAutoReproduction, createLogWindow, BEFORE_MS, AFTER_MS, LIMIT_MS } = require('../electron/lib/reproduction-auto.cjs');
const { automaticLogKind, openAutomaticLogs } = require('../electron/lib/reproduction-auto-logs.cjs');
const { createReproductionService } = require('../electron/lib/reproduction-session.cjs');
const { readMarkerNeighborhood } = require('../electron/lib/reproduction-neighborhood.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));
const defaultMetrics = () => ({ cpu: { usage: 35 }, memory: { usage: 40 } });
const input = { deviceId: 'fixture-device', title: 'Synthetic automatic capture' };
const base = Date.UTC(2026, 11, 3);

function fixture(custom = {}) {
  let mono = 0, sequence = 0, handlers, openCount = 0, stopCount = 0;
  const timers = new Map(), clips = [], samples = [], states = [];
  const deviceRef = { id: input.deviceId, generation: 3 };
  const controller = createAutoReproduction({
    verifyDevice: custom.verifyDevice || (async id => { assert.equal(id, input.deviceId); return deviceRef; }),
    openLogs(id, callback, ref) { assert.equal(id, input.deviceId); assert.equal(ref, deviceRef); handlers = callback; openCount++; return { stop: () => stopCount++ }; },
    samplePerformance: async (id, ref) => { assert.equal(id, input.deviceId); assert.equal(ref, deviceRef); samples.push(mono); return (custom.metrics || defaultMetrics)(mono); },
    saveClip: async clip => { clips.push(clip); return custom.persist ? custom.persist(clip) : { id: `clip-${clips.length}` }; },
    now: () => base + mono, monotonic: () => mono,
    setTimer: (fn, delay) => { const timer = ++sequence; timers.set(timer, { timer, fn, at: mono + delay }); return timer; },
    clearTimer: timer => timers.delete(timer), publish: state => states.push(state),
  });
  async function until(target) {
    await flush();
    for (;;) {
      const next = [...timers.values()].filter(item => item.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.delete(next.timer); mono = next.at; next.fn(); await flush();
    }
    mono = target; await flush();
  }
  return { controller, clips, samples, states, until, log: (text, kind) => handlers.onLog({ text, kind }),
    lose: () => handlers.onLoss(), disconnect: () => handlers.onEnd(), opened: () => openCount, stopped: () => stopCount, pending: () => timers.size };
}

test('monitoring is inert until expressly started and stores only the 30s/15s window of the pinned device', async () => {
  const f = fixture();
  await f.until(1000); assert.equal(f.opened(), 0); assert.deepEqual(f.samples, []);
  assert.equal((await f.controller.start(input)).ok, true);
  assert.equal((await f.controller.start({ ...input, deviceId: 'different' })).ok, false);
  await f.until(10_000); f.log('outside before');
  await f.until(14_999); f.log('outside by one millisecond');
  await f.until(15_000); f.log('window start');
  await f.until(45_000); f.log('crash diagnostic', 'crash');
  assert.equal(f.controller.state().phase, 'capturing');
  await f.until(48_000); f.log('same incident repeated', 'crash');
  await f.until(59_999); f.log('after evidence');
  assert.equal(f.clips.length, 0);
  await f.until(60_000); f.log('after save');
  assert.equal(f.clips.length, 1);
  const clip = f.clips[0];
  assert.equal(clip.deviceId, input.deviceId);
  assert.deepEqual(clip.logs.map(item => item.text), ['window start', 'crash diagnostic', 'same incident repeated', 'after evidence']);
  assert.equal(clip.marker.offsetMs, BEFORE_MS);
  assert.equal(clip.endedAt - clip.marker.at, AFTER_MS);
  assert.equal(clip.warnings.length, 0);
  assert.equal(f.controller.state().lastSessionId, 'clip-1');
  f.log('cooldown duplicate', 'crash');
  assert.equal(f.controller.state().phase, 'monitoring');
  assert.equal(f.controller.state().count, 1);
  assert.equal((await f.controller.stop()).ok, true);
  assert.equal(f.stopped(), 1); assert.equal(f.pending(), 0);
});

test('early or disconnected windows save actual partial evidence without reopening the source', async () => {
  const f = fixture();
  await f.controller.start(input); await f.until(1000);
  f.log('ANR incident', 'anr'); f.lose(); f.disconnect();
  await flush();
  assert.equal(f.clips.length, 1);
  assert.deepEqual(f.clips[0].warnings.sort(), ['after', 'before', 'connection', 'log-limit']);
  assert.equal(f.clips[0].endedAt, f.clips[0].marker.at);
  assert.equal(f.controller.state().phase, 'idle');
  assert.match(f.controller.state().error, /未自动重连/);
  await f.until(90_000);
  assert.equal(f.opened(), 1); assert.equal(f.pending(), 0);
  assert.equal(f.stopped(), 1);
});

test('performance triggers only two consecutive real measurements, including no trigger from missing data', async () => {
  const f = fixture({ metrics(at) { return { cpu: { usage: at === 5000 ? null : 94 }, memory: { usage: null } }; } });
  await f.controller.start(input);
  await f.until(10_000); assert.equal(f.controller.state().phase, 'monitoring');
  await f.until(15_000); assert.equal(f.controller.state().phase, 'capturing');
  await f.until(30_000); assert.equal(f.clips[0].kind, 'performance');
  assert.ok(f.clips[0].warnings.includes('performance'));
  assert.ok(f.clips[0].performance.every(item => item.snapshot.cpu.usage === 94));
  await f.until(100_000); assert.equal(f.clips.length, 1, 'one sustained episode should not create a new clip on every cooldown');
  await f.controller.cleanup(); assert.equal((await f.controller.start(input)).ok, false);
});

test('load shedding caps the actual buffered bytes and TTL does not record unrelated evidence', async () => {
  const log = createLogWindow();
  for (let index = 0; index < 5000; index++) log.push({ mono: index, bytes: 8192 });
  assert.equal(log.lostSince(0), true);
  const records = log.recent(0, 5000);
  assert.equal(records.at(-1).mono, 4999);
  assert.ok(records.reduce((sum, row) => sum + row.bytes, 0) <= 2 * 1024 * 1024);
  const f = fixture(); await f.controller.start(input);
  await f.until(LIMIT_MS);
  assert.equal(f.controller.state().reason, 'limit');
  assert.equal(f.controller.state().phase, 'idle'); assert.equal(f.stopped(), 1);
  assert.equal(f.pending(), 0); assert.deepEqual(f.clips, []);
});

test('a save error stops monitoring rather than writing repeatedly or falsely reporting success', async () => {
  const f = fixture({ persist: () => { throw new Error('fixture storage full'); } });
  await f.controller.start(input); f.log('trigger', 'crash');
  await f.until(AFTER_MS);
  assert.equal(f.controller.state().phase, 'idle');
  assert.equal(f.controller.state().count, 0);
  assert.equal(f.controller.state().error, 'fixture storage full');
  assert.equal(f.stopped(), 1); assert.equal(f.pending(), 0);
});

test('the platform log tap is read-only, handles chunk boundaries and cannot trigger on its old tail', () => {
  const deviceId = input.deviceId, tapped = [], child = new EventEmitter();
  const stream = child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let exits = 0, stops = 0, dropped = 0;
  child.kill = () => { stops++; child.emit('close'); };
  const runner = openAutomaticLogs(deviceId, { onLog: row => tapped.push(row), onEnd: () => exits++, onLoss: () => dropped++ }, null, {
    spawnAdb(args) { assert.equal(args[1], deviceId); assert.equal(args[2], 'logcat'); assert.equal(args.includes('-c'), false); return child; },
  });
  stream.write('--------- beginning of main\n12-03 12:00:00.000 10 20 E AndroidRuntime: FATAL EXCEPTION: old\n');
  stream.write('12-03 12:00:01.000 10 20 I Fixture: text contains FATAL EXCEPTION\n12-03 12:00:01.001 10 20 E AndroidRuntime: FA');
  stream.write('TAL EXCEPTION: new\n' + 'x'.repeat(8193) + '\n');
  assert.deepEqual(tapped.map(row => row.kind), ['', 'crash']); assert.equal(dropped, 1);
  assert.equal(automaticLogKind('12-03 12:00:01.001 10 20 E ActivityManager: ANR in fixture.app', false), 'anr');
  assert.equal(automaticLogKind('12-03 12:00:01.001 10 20 E A01234/FaultLogger: APP_FREEZE', true), 'anr');
  runner.stop(); assert.equal(stops, 1); assert.equal(exits, 0);
  stream.write('12-03 12:00:01.001 10 20 E AndroidRuntime: FATAL EXCEPTION: after\n');
  assert.equal(tapped.length, 2);
});

test('a saved clip is a normal persistent reproduction result with aligned log and performance evidence', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'awb-auto-repro-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('awb-auto-repro-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const service = createReproductionService({ directory: path.join(directory, 'sessions'), recording: {},
    startLog: () => assert.fail('must not start manual logging'), samplePerformance: () => assert.fail('must not sample on reopen'),
    sourceSnapshots: () => assert.fail('must not start other sources'), verifyDevice: () => assert.fail('must not query live device on reopen'),
  });
  const f = fixture({ persist: clip => service.saveAutomatic(clip) });
  await f.controller.start(input); await f.until(29_000); f.log('before marker');
  await f.until(30_000); f.log('crash marker', 'crash');
  await f.until(31_000); f.log('after marker'); await f.until(45_000);
  await f.controller.stop();
  const listing = await service.list();
  assert.equal(listing.activeId, ''); assert.equal(listing.sessions.length, 1);
  const session = listing.sessions[0];
  assert.equal(session.automatic, true); assert.equal(session.status, 'completed');
  assert.deepEqual(session.files.map(item => item.name), ['device-timeline.jsonl', 'performance.jsonl']);
  const neighbor = await readMarkerNeighborhood(service.store, session, session.markers[0].id);
  const logs = neighbor.sources.find(item => item.name === 'device-timeline.jsonl').entries;
  assert.deepEqual(logs.map(item => [item.relativeMs, item.text]), [[-1000, 'before marker'], [0, 'crash marker'], [1000, 'after marker']]);
  assert.ok(neighbor.sources.find(item => item.name === 'performance.jsonl').entries.length > 0);
  await service.cleanup();
});
