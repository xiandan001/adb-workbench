'use strict';
// All inputs are synthetic. Run with a source tree argument to compare another version.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const source = path.resolve(process.argv[2] || path.resolve(__dirname, '..'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-history-bench-'));
const indexFile = path.join(root, 'task-center-history.json');

function load() {
  const file = path.join(source, 'electron/lib/task-center.cjs');
  const realRequire = createRequire(file), instance = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8') + `
    module.exports.bench = { readHistory, writeHistory, taskStateSnapshot,
      detail: typeof readTaskRecord === 'function' ? readTaskRecord : id => readHistory().find(r => r.id === id) };`, {
    module: instance, console, process, Buffer, JSON, AbortController, setTimeout, clearTimeout,
    require(name) {
      if (name === 'electron') return { app: { getPath: () => root } };
      if (['./app-context.cjs', './vip.cjs', './inspection.cjs', './performance-monitor.cjs', './ai-analyze.cjs',
        'child_process', 'worker_threads'].includes(name)) return {};
      return realRequire(name);
    }
  }, { filename: file });
  return instance.exports;
}
const record = i => ({
  id: 'task-1000-' + i, scriptName: 'same-test-' + i, status: 'failed', mode: 'stress',
  stressSummary: { totalRounds: 600, failedRounds: 1, successRounds: 599, successRate: 99.83, passed: false },
  deviceRuns: [{ deviceId: 'fixture-A', status: 'failed', steps: Array.from({ length: 600 }, (_, j) => ({
    id: 'read', type: 'rs232Query', status: j === 2 ? 'failed' : 'success', roundIndex: j + 1,
    output: ('synthetic-' + i + '-' + j).padEnd(1200, 'X')
  })) }]
});
function median(action, n = 5) {
  const values = [];
  for (let i = 0; i < n; i++) {
    const start = performance.now();
    action(i);
    values.push(performance.now() - start);
  }
  return Number(values.sort((a, b) => a - b)[n >> 1].toFixed(2));
}
try {
  const rows = Array.from({ length: 100 }, (_, i) => record(i));
  const hash = createHash('sha256');
  for (const row of rows) hash.update(JSON.stringify(row));
  const initial = load().bench;
  initial.writeHistory(rows);
  const diskBytes = fs.statSync(indexFile).size;
  const coldMcp = Boolean(load().loadAgentRunReview(rows[0].id));
  const reader = load().bench;
  let listBytes;
  const coldOpenMs = median(() => { assert.equal(reader.taskStateSnapshot().history.length, 100); }, 1);
  const listJsonMs = median(() => { listBytes = Buffer.byteLength(JSON.stringify(reader.taskStateSnapshot().history)); });
  const single = reader.detail(rows[75].id);
  assert.equal(single.deviceRuns[0].steps[2].output, rows[75].deviceRuns[0].steps[2].output);
  const appendMs = median(i => reader.writeHistory([record(100 + i), ...reader.readHistory().slice(0, 99)]));
  assert.equal(reader.readHistory().length, 100);
  assert.equal(reader.detail(rows[99].id), undefined);
  console.log(JSON.stringify({ fixture: hash.digest('hex'), runs: 100, steps: 600, diskBytes, listBytes, coldOpenMs, listJsonMs, appendMs, coldMcp }));
} finally {
  assert.equal(path.dirname(root), os.tmpdir());
  assert.match(path.basename(root), /^task-history-bench-[\w-]+$/);
  fs.rmSync(root, { recursive: true, force: true });
}
