import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { applyLogRowFilter, createLogQuery, createLogViewIndex, logEntryTimestamp } from '../src/shared/logWorkbenchModel.js';
import { createLogViewController } from '../src/shared/logViewClient.js';
import { appendLogWindow, boundLogWindow } from '../src/shared/logStream.js';

const row = (id, raw = 'test', extra = {}) => ({ id, raw, message: raw, level: 'I', ...extra });
test('recent ranges use deltas only while covered, retaining undated context, warning order and time boundaries', () => {
  const index=createLogViewIndex({limit:5});
  const make=(id,ts,clockBasis='device-local-year-unknown')=>row(id,'error',{level:'E',ts,receivedAt:ts,clockBasis});
  const range={kind:'recent',durationMs:100,basis:'source'};
  let window=[],ids=[],request=0;
  function check(batch,delta,timeRange=range){
    index.sync({upsertRows:batch});
    window=window.concat(batch).slice(-5);
    const actual=index.query({timeRange},{base:request,request:++request});
    assert.equal(Boolean(actual.addedIds),delta);
    ids=actual.ids||ids.slice(actual.droppedMatches).concat(actual.addedIds);
    const query=createLogQuery(window,{timeRange});window.forEach(query.visit);
    const expected=query.finish();
    assert.deepEqual(ids,expected.ids);
    for(const key of ['total','counts','issues','timeWarnings','unknownTimeCount','ungroupedIssueCount'])
      assert.deepEqual(actual[key],expected[key],key);
  }
  check([make('u',4,'received'),make('a',10),make('b',110,'explicit-offset')],false);
  check([make('c',64,'source-local')],true);
  check([make('d',68,'unknown'),make('e',10)],true);
  check([make('f',111)],false);
  check([make('g',42)],false);
  check([make('h',12)],false);
  check([make('i',92)],false);
  check([make('j',50)],false); // 10 ms has finally left the ring; rebuild the covered projection once.
  check([make('j2',51)],true);
  check([make('k',51)],false,{...range,basis:'received'});
  check([make('l',52)],true,{...range,basis:'received'});
  assert.throws(()=>index.query({timeRange:{...range,durationMs:-1}},{request:++request}),/LOG_TIME_RANGE_INVALID/);
});
test('append/evict projection, issue cap, context and level counts always equal the full query', () => {
  let ids = [], request = 0;
  const index = createLogViewIndex({ limit: 150 }), options = { filter: { text: 'code' },
    rules:[{ enabled:true,id:'custom',pattern:'code 20',keywords:['code'],type:'custom' }] };
  const make = id => row(id, (id % 13 === 0 ? 'ignore ' : 'code ') + (id % 117), {
    level:id%7 ? 'E' : 'I',receivedAt:700-id,clockBasis:id%3 ? 'received' : 'explicit-offset',ts:id
  });
  let window = [];
  const check = (upsert, remove, expectDelta, config = options, base = request) => {
    index.sync({ upsertRows:upsert, removedIds:remove });
    window = window.filter(r=>!remove.includes(r.id));
    for (const r of upsert) { const i=window.findIndex(old=>old.id===r.id); if(i>=0)window[i]=r; else window.push(r); }
    window = window.slice(-150);
    const actual = index.query(config, { base, request: ++request });
    assert.equal(!Array.isArray(actual.ids), expectDelta);
    ids = actual.ids || ids.slice(actual.droppedMatches).concat(actual.addedIds);
    const full = createLogQuery(window, config); window.forEach(full.visit); const expected = full.finish();
    assert.deepEqual(ids, expected.ids);
    for (const key of ['total','issues','counts','ungroupedIssueCount','unknownTimeCount','timeWarnings']) assert.deepEqual(actual[key], expected[key],key);
  };
  check(Array.from({length:150},(_,i)=>make(i)), [], false);
  for(let i=0;i<20;i++)check(Array.from({length:7},(_,j)=>make(150+i*7+j)),[],true);
  check([make(301)], [window[5].id], false); // interior deletion -> full baseline
  check([row(window[10].id,'replacement code 20')], [], false);
  check([make(302)], [], false, options, -1); // consumer missed baseline
  check([make(303)], [], false, { ...options, timeRange:{kind:'recent',durationMs:50,basis:'received'} });
  check([make(304)], [], false); // full after changed query
});
test('row chip actions preserve other conditions and remove only the exact requested value', () => {
  const previous = { pkg: 'com.old', tag: 'Network', text: 'timeout' };
  const selected = applyLogRowFilter(previous, { field: 'pkg', value: 'com.app', mode: 'include' });
  assert.deepEqual(selected, { pkg: 'com.app', tag: 'Network', text: 'timeout' }); assert.equal(previous.pkg, 'com.old');
  assert.deepEqual(applyLogRowFilter(selected, { field: 'pkg', value: 'com.old', mode: 'remove' }), selected);
  assert.deepEqual(applyLogRowFilter(selected, { field: 'pkg', value: 'com.app', mode: 'remove' }), { tag: 'Network', text: 'timeout' });
  assert.equal(applyLogRowFilter({}, { field: 'pid', value: 37, mode: 'include' }).pid, 37);
  assert.throws(() => applyLogRowFilter({}, { field: 'command', value: 'reboot', mode: 'include' }));
});
test('source/received/unknown time bases never substitute a host timestamp for unknown source time', () => {
  assert.equal(logEntryTimestamp(row('a', '', { ts: 123, receivedAt: 456, clockBasis: 'received' }), 'source').value, null);
  assert.equal(logEntryTimestamp(row('a', '', { ts: 123, receivedAt: 456, clockBasis: 'received' }), 'received').value, 456);
  assert.equal(logEntryTimestamp(row('a', '', { ts: 123, clockBasis: 'device-local-year-unknown' }), 'source').reliableDate, false);
  const index = createLogViewIndex(); index.sync({ upsertRows: [row('old', '', { ts: 1, clockBasis: 'source-local' }), row('new', '', { ts: 50000, clockBasis: 'source-local' }), row('unknown', '', { ts: 50001, clockBasis: 'received' })] });
  const result = index.query({ filter: {}, timeRange: { kind: 'recent', durationMs: 30000, basis: 'source' } });
  assert.deepEqual(result.ids, ['new']); assert.equal(result.unknownTimeCount, 1);
});
test('incremental index supports random unsorted IDs, eviction and independent global regex matching', () => {
  const index = createLogViewIndex(); index.sync({ upsertRows: [row('z', 'match'), row(7, 'match'), row('a', 'other')] });
  assert.deepEqual(index.query({ filter: { regex: 'match', regexFlags: 'g' } }).ids, ['z', 7]);
  index.sync({ removedIds: ['z'], upsertRows: [row('q', 'match')] });
  assert.deepEqual(index.query({ filter: {} }).ids, [7, 'a', 'q']); assert.equal(index.size, 3);
});
test('local issue signatures group real repeats and preserve raw context without claiming a cause', () => {
  const first = row('x', 'Socket failed code 404', { level: 'E', ts: 1000, clockBasis: 'source-local', tag: 'Socket', pkg: 'com.app' });
  const second = row('y', 'Socket failed code 404', { ...first, id: 'y', ts: 2000 });
  const different = row('z', 'Socket failed code 500', { level: 'E', tag: 'Socket', pkg: 'com.app' });
  const index = createLogViewIndex(); index.sync({ upsertRows: [first, second, different] }); const result = index.query({ filter: {} });
  assert.equal(result.issues.length, 2); assert.equal(result.issues[0].count, 2); assert.equal(result.issues[0].firstTime, 1000); assert.equal(result.issues[0].lastTime, 2000);
  assert.deepEqual(result.issues[0].contextIds, ['x', 'y', 'z']); assert.equal(first.raw, 'Socket failed code 404');
  assert.equal(Object.hasOwn(result.issues[0], 'rootCause'), false);
});
test('time around a random ID uses the explicitly chosen clock and issue groups are bounded', () => {
  const rows = Array.from({ length: 160 }, (_, i) => row('id-' + (160 - i), 'different error ' + i, { level: 'E', receivedAt: i * 1000, clockBasis: 'received' }));
  const index = createLogViewIndex(); index.sync({ upsertRows: rows });
  const all = index.query({ filter: {} }); assert.equal(all.issues.length, 100); assert.equal(all.ungroupedIssueCount, 60);
  const around = index.query({ filter: {}, timeRange: { kind: 'around', entryId: 'id-150', windowMs: 1000, basis: 'received' } }); assert.deepEqual(around.ids, ['id-151', 'id-150', 'id-149']);
});
test('enabled rules group original W/I rows with rule identity; disabled rules cannot revive a match', () => {
  const rules = [{ id: 'custom', type: 'custom-warning', label: 'Custom clue', enabled: true, pattern: 'timeout code 37', flags: 'g', keywords: ['timeout'] }];
  const index = createLogViewIndex(); index.sync({ upsertRows: [row('a', 'timeout code 37', { level: 'W' }), row('b', 'timeout code 37', { level: 'W' })] });
  const result = index.query({ rules }); assert.equal(result.issues[0].count, 2); assert.equal(result.issues[0].ruleId, 'custom');
  assert.equal(index.query({ rules: [{ ...rules[0], enabled: false }] }).issues.length, 0);
  assert.throws(() => index.query({ rules: [{ ...rules[0], pattern: '[' }] }), { code: 'RULE_INVALID' });
});
test('view index continuously enforces row and byte budgets without rewriting retained evidence', () => {
  const index = createLogViewIndex({ limit: 3, maxBytes: 10 });
  index.sync({ upsertRows: [row('a', '1234'), row('b', '5678'), row('c', '90ab')] });
  assert.ok(index.bytes <= 10); assert.deepEqual(index.query({}).ids, ['b', 'c']);
  index.sync({ upsertRows: [row('d', 'cd'), row('e', 'ef')] }); assert.ok(index.size <= 3); assert.ok(index.bytes <= 10);
});
test('oversized worker rows do not evict earlier valid evidence and are disclosed as omitted', () => {
  const index = createLogViewIndex({ limit: 3, maxBytes: 10 });
  index.sync({ upsertRows: [row('valid', '1234'), row('oversized', 'x'.repeat(11)), row('new', '5678')] });
  const result = index.query({}); assert.deepEqual(result.ids, ['valid', 'new']); assert.equal(result.omittedRows, 1); assert.equal(index.bytes, 8);
});
test('unchanged rows reuse their worker predicate/rule index across bursts without merging different hex codes', () => {
  const index = createLogViewIndex(), first = row('a', 'error 0x04', { level: 'E' }), second = row('b', 'error 0x05', { level: 'E' });
  index.sync({ upsertRows: [first, second] }); assert.equal(index.query({ filter: { text: 'error' } }).evaluatedRows, 2);
  const again = index.query({ filter: { text: 'error' } }); assert.equal(again.evaluatedRows, 0); assert.equal(again.issues.length, 2);
  index.sync({ removedIds: ['a'], upsertRows: [row('c', 'error 0x05', { level: 'E' })] });
  const next = index.query({ filter: { text: 'error' } }); assert.equal(next.evaluatedRows, 1); assert.equal(next.issues[0].count, 2);
});

function fakeWorkers() {
  const workers = [];
  return { workers, createWorker() { const worker = { messages: [], terminated: false, postMessage(message) { this.messages.push(message); }, terminate() { this.terminated = true; }, reply(result) { this.onmessage?.({ data: result }); } }; workers.push(worker); return worker; } };
}
test('continuous appends publish complete same-query prefixes before capture ever becomes idle', t => {
  const f = fakeWorkers(), client = createLogViewController({ createWorker: () => f.createWorker() });
  t.after(client.dispose.bind(client));
  const data = Array.from({ length: 40 }, (_, i) => row(i, i % 2 ? 'ignore' : 'match'));
  const filter = { text: 'match' }, update = n => client.update({ entries: data.slice(0, n), scopeKey: 'live', filter });
  update(1);
  const w = f.workers[0];
  for (let i = 1; i < data.length; i++) {
    const q = w.messages.filter(m => m.type === 'query').at(-1);
    update(i + 1);
    const expected = data.slice(0, i).filter(r => r.raw === 'match');
    w.reply({ ...q, type: 'result', result: { ids: expected.map(r => r.id), total: i, counts: { I: expected.length }, issues: [] } });
    const view = client.getSnapshot();
    assert.deepEqual(view.rows, expected);
    assert.deepEqual(view.windowRows, data.slice(0, i));
    assert.equal(view.counts.I, view.rows.length);
  }
});
test('pause counts appended records without inspecting retained rows on each rolling batch', t => {
  let idReads = 0;
  const make = i => ({ ...row(i), get id() { idReads++; return i; } });
  let data = boundLogWindow(Array.from({ length: 3000 }, (_, i) => make(i))).entries;
  const f = fakeWorkers(), client = createLogViewController({ createWorker: () => f.createWorker() });
  t.after(client.dispose.bind(client));
  const config = { scopeKey: 'live', paused: true };
  client.update({ ...config, entries: data });
  idReads = 0;
  for (let i = 3000; i < 3020; i++) {
    data = appendLogWindow(data, [make(i)]);
    client.update({ ...config, entries: data });
  }
  assert.equal(client.getSnapshot().pendingCount, 20);
  assert.ok(idReads < 100, `pause rescanned ${idReads} row IDs`);
});
test('bursts overtaking worker replies compose wire deltas without publishing stale rows or requesting full IDs', t => {
  const f = fakeWorkers(), client = createLogViewController({ createWorker: () => f.createWorker() });
  t.after(client.dispose.bind(client));
  const entries = 'abcdefgh'.split('').map(id => row(id));
  const update = (start, length) => client.update({entries:entries.slice(start,start+length),scopeKey:'one'});
  update(0,2);
  const w = f.workers[0], lastQuery = () => w.messages.filter(m=>m.type==='query').at(-1);
  const reply = (q, attrs) => w.reply({ type:'result',generation:q.generation,requestId:q.requestId,result:{
    total:2,issues:[],counts:{I:2},...attrs
  } });
  const first = lastQuery(); update(1,2); reply(first,{ids:['a','b']});
  const second = lastQuery(); assert.equal(second.baseRequest,first.requestId);
  assert.deepEqual(client.getSnapshot().rows,[]);
  update(2,2); reply(second,{baseRequest:first.requestId,droppedMatches:1,addedIds:['c']});
  const third = lastQuery(); assert.equal(third.baseRequest,second.requestId);
  reply(third,{baseRequest:second.requestId,droppedMatches:1,addedIds:['d']});
  assert.deepEqual(client.getSnapshot().matchingIds,['c','d']); assert.deepEqual(client.getSnapshot().rows,entries.slice(2,4));
  update(3,2); const fourth = lastQuery(); update(4,2); reply(fourth,{baseRequest:third.requestId,droppedMatches:1,addedIds:['e']});
  const fifth=lastQuery(); update(5,2); reply(fifth,{baseRequest:fourth.requestId,droppedMatches:1,addedIds:['f']});
  assert.deepEqual(client.getSnapshot().matchingIds,['c','d']);
  const sixth=lastQuery(); reply(sixth,{baseRequest:fifth.requestId,droppedMatches:1,addedIds:['g']});
  assert.deepEqual(client.getSnapshot().matchingIds,['f','g']); assert.deepEqual(client.getSnapshot().rows,entries.slice(5,7));
});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
test('client and worker agree on the same 100 MiB full snapshot for 128 legal 1 MiB records', () => {
  const f = fakeWorkers(), client = createLogViewController({ createWorker: () => f.createWorker() });
  const raw = 'x'.repeat(1024 * 1024), rows = Array.from({ length: 128 }, (_, id) => row(id, raw));
  try {
    client.update({ entries: rows, filter: {}, scopeKey: 'long-lines' });
    const worker = f.workers[0], sync = worker.messages.find(message => message.type === 'sync'), query = worker.messages.find(message => message.type === 'query');
    assert.equal(sync.upsertRows.length, 100); assert.equal(sync.upsertRows[0].id, 28);
    const index = createLogViewIndex(); index.sync(sync); worker.reply({ ...query, type: 'result', result: index.query({}) });
    const state = client.getSnapshot(); assert.equal(state.windowRows.length, 100); assert.equal(state.rows.length, 100); assert.equal(state.omittedRows, 28);
    assert.equal(state.windowRows.reduce((bytes, entry) => bytes + Buffer.byteLength(entry.raw), 0), 100 * 1024 * 1024);
    assert.equal(rows.length, 128, 'The external original source is not rewritten');
  } finally { client.dispose(); }
});
test('client sends only incremental raw rows, fences stale queries and scope changes, and freezes paused rows', () => {
  const f = fakeWorkers(), client = createLogViewController({ createWorker: () => f.createWorker() });
  const first = [row('z'), row('a')]; client.update({ entries: first, filter: {}, scopeKey: 'capture-A' });
  assert.equal(client.getSnapshot().selectionPending, true);
  const worker = f.workers[0], query = worker.messages.find(message => message.type === 'query');
  worker.reply({ ...query, type: 'result', result: { ids: ['z', 'a'], counts: { I: 2 }, issues: [], total: 2 } });
  assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['z', 'a']);
  assert.equal(client.getSnapshot().selectionPending, false);
  assert.equal(client.isSelectionCurrent({ filter: { text: 'different' }, scopeKey: 'capture-A' }), false, 'A render can block a new query before the effect dispatch');
  assert.equal(client.isSelectionCurrent({ filter: {}, scopeKey: 'another-source' }), false);
  client.update({ entries: [...first, row('q')], filter: {}, scopeKey: 'capture-A' });
  assert.equal(client.getSnapshot().pending, true); assert.equal(client.getSnapshot().selectionPending, false, 'Live additions do not disable actions on the visible frozen selection');
  assert.equal(worker.messages.filter(message => message.type === 'sync').at(-1).upsertRows.length, 1);
  const late = worker.messages.filter(message => message.type === 'query').at(-1), oldCallback = worker.onmessage;
  client.update({ entries: [...first, row('q')], filter: {}, scopeKey: 'capture-A', paused: true });
  assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['z', 'a']);
  client.update({ entries: [...first, row('q'), row('new')], filter: {}, scopeKey: 'capture-A', paused: true }); assert.ok(client.getSnapshot().pendingCount >= 1);
  client.update({ entries: [row('different')], filter: {}, scopeKey: 'file-B' });
  oldCallback({ data: { ...late, type: 'result', result: { ids: ['q'], counts: {}, issues: [], total: 3 } } });
  assert.equal(client.getSnapshot().rows.some(item => item.id === 'q'), false); assert.equal(worker.terminated, true); client.dispose();
});
test('regex watchdog terminates its owned worker and preserves a successful visible snapshot', async () => {
  const f = fakeWorkers(), client = createLogViewController({ createWorker: () => f.createWorker(), timeoutMs: 30 });
  client.update({ entries: [row('safe', 'aaaa!')], filter: {}, scopeKey: 'A' }); const worker = f.workers[0], query = worker.messages.find(message => message.type === 'query');
  worker.reply({ ...query, type: 'result', result: { ids: ['safe'], counts: { I: 1 }, issues: [], total: 1 } });
  client.update({ entries: [row('safe', 'aaaa!')], filter: { regex: '^(a+)+$' }, scopeKey: 'A' }); await pause(60);
  assert.equal(f.workers.at(-1).terminated, true); assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['safe']); assert.ok(client.getSnapshot().error);
  const total = f.workers.length; client.update({ entries: [row('safe', 'aaaa!'), row('extra')], filter: { regex: '^(a+)+$' }, scopeKey: 'A' });
  assert.equal(f.workers.length, total, 'Live batches must not silently restart the same failing regex'); client.dispose();
});
test('without Worker, regex fails closed rather than executing on the UI thread', async () => {
  const client = createLogViewController({ createWorker: () => null });
  client.update({ entries: [row('danger', 'a'.repeat(5000) + '!')], filter: { regex: '^(a+)+$' }, scopeKey: 'A' }); await pause(10);
  assert.ok(client.getSnapshot().error); assert.equal(client.getSnapshot().pending, false); client.dispose();
});
test('without Worker, enabled rule regex also fails closed', async () => {
  const client = createLogViewController({ createWorker: () => null }); client.update({ entries: [row('a', 'aaaa!')], filter: {}, rules: [{ id: 'bad', pattern: '^(a+)+$', enabled: true }], scopeKey: 'A' });
  await pause(10); assert.equal(client.getSnapshot().errorCode, 'WORKER_REQUIRED'); client.dispose();
});

test('plain fallback is chunked and a disposed strict-effect instance can activate again', async () => {
  const client = createLogViewController({ createWorker: () => null });
  client.update({ entries: [row('x', 'selected')], filter: { text: 'selected' }, scopeKey: 'A' }); await pause(20);
  assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['x']); client.dispose(); client.activate();
  client.update({ entries: [row('y', 'next')], filter: {}, scopeKey: 'A' }); await pause(20);
  assert.deepEqual(client.getSnapshot().windowRows.map(item => item.id), ['y']); client.dispose();
});

function realWorkers() {
  const sent = [], workers = [];
  return { sent, workers, createWorker() {
    const entry = new URL('../src/workers/log-view-worker.js', import.meta.url).href;
    const native = new Worker(`const {parentPort}=require('node:worker_threads');let ready=false;const pending=[];globalThis.postMessage=value=>parentPort.postMessage(value);parentPort.on('message',data=>ready?globalThis.onmessage({data}):pending.push(data));import(${JSON.stringify(entry)}).then(()=>{ready=true;for(const data of pending)globalThis.onmessage({data});});`, { eval: true });
    const adapter = { terminated: false, postMessage(message) { sent.push({ type: message.type, reset: message.reset, count: message.upsertRows?.length || 0 }); native.postMessage(message); }, terminate() { this.terminated = true; void native.terminate(); } };
    native.on('message', data => adapter.onmessage?.({ data })); native.on('error', error => adapter.onerror?.(error)); workers.push(adapter); return adapter;
  } };
}
async function waitFor(predicate, milliseconds = 4000) {
  const started = performance.now(); while (!predicate()) { if (performance.now() - started > milliseconds) assert.fail('View worker fixture timed out'); await pause(5); }
}
test('actual worker limits foreground PID fallback to unlabelled rows; exact level preserves other counts', async t => {
  const f = realWorkers(), client = createLogViewController({ createWorker: () => f.createWorker() });
  t.after(() => client.dispose());
  const entries = [
    row('pid', 'x', { pid: 14 }), row('other', 'x', { pid: 14, pkg: 'com.demo.beta' }),
    row('child', 'x', { processName: 'com.demo:worker' }), row('pkg', 'x', { pkg: 'com.demo' }),
    row('warn', 'x', { level: 'W', pid: 14 }), row('unknown', 'x', { pid: 17 }),
  ];
  const filter = { pkg: 'com.demo', foregroundPids: [14], level: 'I' };
  client.update({ entries, filter, scopeKey: 'foreground' });
  await waitFor(() => !client.getSnapshot().pending);
  assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['pid', 'child', 'pkg']);
  assert.equal(client.getSnapshot().counts.W, 1);
  client.update({ entries, filter: { pkg: 'com.demo' }, scopeKey: 'foreground' });
  await waitFor(() => !client.getSnapshot().pending);
  assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['other', 'child', 'pkg']);
});
test('actual worker retains 50k and sends only 100 new raw rows per burst without blocking heartbeat', async t => {
  const f = realWorkers(), client = createLogViewController({ createWorker: () => f.createWorker() }); t.after(() => client.dispose());
  let rows = Array.from({ length: 50000 }, (_, i) => row('random-' + ((i * 7919) % 50021), 'normal-' + i + ' raw evidence '.repeat(6), { receivedAt: i, clockBasis: 'received' }));
  const started = performance.now(); client.update({ entries: rows, filter: {}, scopeKey: 'burst' }); await waitFor(() => !client.getSnapshot().pending);
  assert.equal(client.getSnapshot().rows.length, 50000); const initialMs = performance.now() - started;
  let lastBeat = performance.now(), maxHeartbeatGapMs = 0;
  const heartbeat = setInterval(() => { const now = performance.now(); maxHeartbeatGapMs = Math.max(maxHeartbeatGapMs, now - lastBeat); lastBeat = now; }, 10);
  const latencies = [];
  try { for (let batch = 0; batch < 12; batch++) {
    const incoming = Array.from({ length: 100 }, (_, i) => row(`burst-${batch}-${i}`, 'next raw evidence '.repeat(6)));
    rows = rows.slice(100).concat(incoming); const before = performance.now(); client.update({ entries: rows, filter: {}, scopeKey: 'burst' });
    await waitFor(() => !client.getSnapshot().pending); latencies.push(performance.now() - before); await pause(10);
  } } finally { clearInterval(heartbeat); }
  const syncs = f.sent.filter(message => message.type === 'sync');
  assert.equal(syncs[0].count, 50000); assert.ok(syncs.slice(1).every(message => message.count === 100 && !message.reset));
  assert.equal(client.getSnapshot().windowRows.length, 50000); assert.equal(client.getSnapshot().rows.length, 50000); assert.ok(maxHeartbeatGapMs < 500, 'No catastrophic regex/filter work on UI heartbeat');
  t.diagnostic(JSON.stringify({ rows: 50000, batches: 12, addedRawRows: syncs.slice(1).reduce((sum, item) => sum + item.count, 0), initialMs: Math.round(initialMs), maxBurstMs: Math.round(Math.max(...latencies)), maxHeartbeatGapMs: Math.round(maxHeartbeatGapMs) }));
});
test('actual catastrophic regex is cancelled or timed out in an owned worker, never the UI thread', async t => {
  const f = realWorkers(), client = createLogViewController({ createWorker: () => f.createWorker(), timeoutMs: 180 }); t.after(() => client.dispose());
  const rows = [row('safe', 'normal'), row('danger', 'a'.repeat(16000) + '!')];
  client.update({ entries: rows, filter: {}, scopeKey: 'regex' }); await waitFor(() => !client.getSnapshot().pending);
  let beats = 0; const heartbeat = setInterval(() => beats++, 5), started = performance.now();
  try {
    client.update({ entries: rows, filter: { regex: '^(a+)+$' }, scopeKey: 'regex' }); await pause(30); const cancelAt = performance.now(); client.cancel();
    assert.ok(performance.now() - cancelAt < 100); assert.equal(client.getSnapshot().errorCode, 'QUERY_CANCELLED');
    client.retry(); await waitFor(() => client.getSnapshot().errorCode === 'QUERY_TIMEOUT');
    assert.equal(f.workers.at(-1).terminated, true); assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['safe', 'danger']); assert.ok(beats > 5);
    t.diagnostic(JSON.stringify({ regexTimeoutMs: 180, observedMs: Math.round(performance.now() - started), heartbeatTicks: beats, terminatedWorkers: f.workers.filter(item => item.terminated).length }));
  } finally { clearInterval(heartbeat); }
});
test('actual custom-rule catastrophe terminates with a rule-specific error and cannot auto-loop on bursts', async t => {
  const f = realWorkers(), client = createLogViewController({ createWorker: () => f.createWorker(), timeoutMs: 180 }); t.after(() => client.dispose());
  const rows = [row('bad', 'a'.repeat(16000) + '!')], rules = [{ id: 'bad-rule', pattern: '^(a+)+$', enabled: true }];
  client.update({ entries: rows, filter: {}, scopeKey: 'rules' }); await waitFor(() => !client.getSnapshot().pending);
  client.update({ entries: rows, filter: {}, rules, scopeKey: 'rules' }); await waitFor(() => client.getSnapshot().errorCode === 'RULE_TIMEOUT');
  const count = f.workers.length; client.update({ entries: rows.concat(row('more')), filter: {}, rules, scopeKey: 'rules' });
  assert.equal(f.workers.length, count); assert.deepEqual(client.getSnapshot().rows.map(item => item.id), ['bad']);
});
