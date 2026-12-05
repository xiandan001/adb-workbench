// Compares the real task-center dispatch path with fixed records and a manually driven timer.
// No Electron windows, device calls, history file writes, or task executions.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { performance } = require('node:perf_hooks');

const root = path.resolve(process.argv[2] || '.'), file = path.join(root, 'electron/lib/task-center.cjs');
const fixtureRequire = createRequire(file), { createActivityRegistry } = fixtureRequire('./workbench-activity.cjs');
const events = {}, clock = new Set();
function payload(channel, value) {
  const item = events[channel] ||= { events: 0, jsonBytes: 0, historyRows: 0 };
  item.events++; item.jsonBytes += Buffer.byteLength(JSON.stringify(value)); item.historyRows += value.history?.length || 0;
}
const registry = createActivityRegistry({ now: () => 123456, broadcast: value => payload('workbench:activity', value) });
const mainFrame = {}, contents = { mainFrame, id: 1, send: payload }, win = { webContents: contents, isDestroyed: () => false };
const context = { module: { exports: {} }, console, process, Buffer, AbortController, clearTimeout: token => clock.delete(token),
  setTimeout(fn) { const token = { fn, unref() {} }; clock.add(token); return token; },
  require(id) {
    if (id === 'electron') return { app: { getPath() { throw Error('Benchmark must not use local app data'); } } };
    if (id === './workbench-activity.cjs') return registry;
    if (id === './app-context.cjs') return { broadcastToAllWindows: payload, getMainWindow: () => win };
    if (['./vip.cjs', './inspection.cjs', './performance-monitor.cjs', './ai-analyze.cjs'].includes(id)) return {};
    return fixtureRequire(id);
  } };
const code = fs.readFileSync(file, 'utf8') + '\n;globalThis.seedBench = list => { historyCache = list; readHistory = () => historyCache; };';
vm.runInNewContext(code, context, { filename: file });
const history = Array.from({ length: 100 }, (_, i) => ({ id: 'task-history-' + i, scriptName: 'QA history ' + i, status: 'success',
  deviceRuns: [{ deviceId: 'fixture', steps: Array.from({ length: 20 }, (_, j) => ({ id: 'step-' + j, status: 'success', output: 'abcdefgh'.repeat(12) })) }] }));
context.seedBench(history);
const handlers = new Map();
context.module.exports.register({ handle: (key, action) => handlers.set(key, action) });
if (!process.argv.includes('--sidebar')) handlers.get('task-center:observe')?.({ sender: contents, senderFrame: mainFrame }, true);
registry.begin({ id: 'task-live', kind: 'task', title: 'QA stress', target: { page: 'tasks' } });
for (const key of Object.keys(events)) delete events[key];
const started = performance.now();
for (let index = 0; index < 240; index++) {
  // Counter advances every fourth progress event; meaningful status stays distinct from log-only changes.
  const task = { id: 'task-live', mode: 'stress', status: 'running', scriptName: 'QA stress', completedSteps: Math.floor(index / 4), failedSteps: 0,
    logs: [{ at: '2026-12-04T00:00:00.000Z', message: String(index) }], deviceRuns: [{ deviceId: 'fixture', steps: [] }] };
  context.handleTaskWorkerMessage({ type: 'progress', task });
  for (const token of [...clock]) { clock.delete(token); token.fn(); }
}
console.log(JSON.stringify({ history: history.length, progress: 240, channels: events, elapsedMs: Math.round(performance.now() - started) }));
