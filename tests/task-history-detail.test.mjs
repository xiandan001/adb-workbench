import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate as tick } from 'node:timers/promises';

function harness() {
  const requests = [], slots = [];
  let cursor = 0;
  const source = readFileSync(new URL('../src/shared/useTaskHistoryDetail.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/m, '').replace('export function', 'function');
  const render = runInNewContext(source + '\nuseTaskHistoryDetail', {
    window: { electronAPI: { taskHistoryDetail: id => new Promise(resolve => requests.push({ id, resolve })) } },
    useState(value) {
      const i = cursor++, slot = slots[i] ||= { value };
      return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
    },
    useEffect(effect, deps) {
      const i = cursor++, previous = slots[i];
      if (!previous || deps.some((item, index) => item !== previous.deps[index])) {
        previous?.cleanup?.();
        slots[i] = { deps, cleanup: effect() };
      }
    },
  });
  return { requests, draw(row) { cursor = 0; return render(row); } };
}

test('only selected summaries load details; a stale detail reply cannot replace a later run', async () => {
  const { requests, draw } = harness();
  const first = { id: 'a', historySummary: true }, second = { id: 'b', historySummary: true };
  assert.equal(draw({ id: 'live', deviceRuns: [] }).task.id, 'live');
  assert.equal(draw(first).loading, true);
  assert.equal(draw({...first}).loading, true);
  assert.equal(draw(second).loading, true);
  await tick();
  assert.deepEqual(requests.map(item => item.id), ['a', 'b']);
  requests[1].resolve({ ok: true, task: { id: 'b', deviceRuns: [{ deviceId: 'dev-2' }] } });
  requests[0].resolve({ ok: true, task: { id: 'a', deviceRuns: [{ deviceId: 'dev-1' }] } });
  await tick();
  assert.equal(draw(second).task.deviceRuns[0].deviceId, 'dev-2');
  assert.equal(draw(undefined).task, undefined);
});

test('an incorrect detail result stays hidden and a retry can recover the requested task', async () => {
  const { requests, draw } = harness(), summary = { id: 'a', historySummary: true };
  draw(summary); await tick();
  requests[0].resolve({ ok: true, task: { id: 'other' } }); await tick();
  const failed = draw(summary);
  assert.equal(failed.error, true); assert.equal(failed.task, null);
  failed.retry(); assert.equal(draw(summary).loading, true); await tick();
  requests[1].resolve({ ok: true, task: { id: 'a', logs: ['recovered'] } }); await tick();
  assert.equal(draw(summary).task.logs[0], 'recovered');
});
