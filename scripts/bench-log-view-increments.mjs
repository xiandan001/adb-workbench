// Runs the real controller + log Worker in Node against identical synthetic rows.
// Frozen sources come from the release tag (no checkout or edits to the worktree).
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sources = new Set(['src/shared/logStream.js', 'src/shared/logWorkbenchModel.js', 'src/shared/logViewClient.js', 'src/workers/log-view-worker.js']);
const urlFor = (file, before) => {
  if (!before || !sources.has(file)) return pathToFileURL(path.join(root, file)).href;
  const source = execFileSync('git', ['show', 'v5.0.13:' + file], { cwd: root, encoding: 'utf8' });
  const resolved = source.replace(/(from\s*)'([^']+)'/g, (_, prefix, rel) => prefix + JSON.stringify(urlFor(path.posix.normalize(path.posix.join(path.posix.dirname(file), rel)), before)));
  return 'data:text/javascript;base64,' + Buffer.from(resolved).toString('base64');
};
const seed = Array.from({ length: 51000 }, (_, id) => ({ id, raw: 'fixture info ' + id, level: 'I', receivedAt: id }));
async function measure(before) {
  const { appendLogWindow } = await import(urlFor('src/shared/logStream.js', before));
  const { createLogViewController } = await import(urlFor('src/shared/logViewClient.js', before));
  const entry = urlFor('src/workers/log-view-worker.js', before);
  let projected = 0, queryChangedIds = 0, evaluated = 0;
  const client = createLogViewController({ timeoutMs: 10000, createWorker() {
    const native = new Worker(`const {parentPort}=require('node:worker_threads');const queue=[];globalThis.postMessage=v=>parentPort.postMessage(v);parentPort.on('message',data=>globalThis.onmessage?globalThis.onmessage({data}):queue.push(data));import(${JSON.stringify(entry)}).then(()=>queue.splice(0).forEach(data=>globalThis.onmessage({data}))); `, { eval: true });
    const adapter = { postMessage: value => native.postMessage(value), terminate: () => native.terminate() };
    native.on('error', error => adapter.onerror?.(error));
    native.on('message', data => {
      projected += data.result?.ids?.length || data.result?.addedIds?.length || 0;
      evaluated += data.result?.evaluatedRows || 0;
      adapter.onmessage({data});
    });
    return adapter;
  } });
  let rows = seed.slice(0, 50000);
  const update = (filter = { text: 'fixture' }) => new Promise((resolve, reject) => {
    const off = client.subscribe(() => {
      const s = client.getSnapshot(); if (s.pending) return;
      off(); if (s.error) reject(new Error(s.error)); else resolve(s);
    });
    client.update({ entries: rows, scopeKey: 'synthetic-device', filter });
  });
  const append = [], batch = [];
  try {
    await update(); projected = 0; evaluated = 0;
    for (let i = 0; i < 100; i++) {
      const t = performance.now();
      rows = appendLogWindow(rows, seed.slice(50000 + i * 10, 50010 + i * 10));
      append.push(performance.now() - t);
      const s = await update(); batch.push(performance.now() - t);
      assert.equal(s.rows.length, 50000); assert.equal(s.counts.I, 50000); assert.equal(s.issues.length, 0);
      assert.equal(s.matchingIds[0], (i + 1) * 10); assert.equal(s.rows.at(-1), rows.at(-1));
    }
    const steadyIds = projected, steadyEvaluated = evaluated;
    const t = performance.now(), changed = await update({ text: '5099' }), changeMs = performance.now()-t;
    const expected = rows.filter(row => row.raw.includes('5099'));
    assert.deepEqual(changed.rows, expected);
    queryChangedIds = projected - steadyIds;
    return { variant: before ? 'v5.0.13' : 'working-tree', append, batch, steadyIds, steadyEvaluated, queryChangedIds, changeMs };
  } finally { client.dispose(); }
}
const samples = [];
for (const before of [true, false, false, true]) samples.push(await measure(before));
const stat = (values, percentile) => +[...values].sort((a,b)=>a-b)[Math.ceil(percentile*values.length)-1].toFixed(2);
for (const variant of ['v5.0.13','working-tree']) {
  const values = samples.filter(v=>v.variant===variant), batches = values.flatMap(v=>v.batch);
  console.log(JSON.stringify({ variant, trials:values.length, rows:50000, batchesPerTrial:100, addedPerBatch:10,
    appendP95ms:stat(values.flatMap(v=>v.append),.95), appendToAcceptedMedianMs:stat(batches,.5),
    appendToAcceptedP95ms:stat(batches,.95), projectedIdsPerTrial:values.map(v=>v.steadyIds),
    evaluatedRowsPerTrial:values.map(v=>v.steadyEvaluated), changedFilterResultIds:values[0].queryChangedIds,
    changedFilterMs:values.map(v=>+v.changeMs.toFixed(2)) }));
}
