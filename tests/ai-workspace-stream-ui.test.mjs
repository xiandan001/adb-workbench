import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { createWorkspaceStream } from '../src/shared/aiWorkspaceStream.js';

test('only a matching live request can update a subscribed chat; closing erases all provisional text', () => {
  let receive, closed = 0;
  const api = { onAiWorkspaceStream(fn) { receive = fn; return () => closed++; } };
  const stream = createWorkspaceStream(api, 'A', 'analyze');
  const values = [];
  const off = stream.subscribe(() => values.push(stream.read()));
  const packet = { caseId: 'A', operation: 'analyze', streamId: stream.id, text: '正文' };
  for (const delta of [{ streamId: 'old' }, { caseId: 'B' }, { operation: 'plan' }, { text: {} }, { text: 'x'.repeat(65537) }]) {
    receive({ ...packet, ...delta });
  }
  assert.equal(stream.read(), '');
  receive(packet);
  receive(packet);
  off();
  receive({ ...packet, text: '更多' });
  assert.equal(stream.read(), '更多');
  stream.close();
  stream.close();
  receive(packet);
  assert.equal(stream.read(), '');
  assert.equal(closed, 1);
  assert.deepEqual(values, ['正文']);
});

test('batch snapshots stay local, deduplicate updates, and reject stale or late events', () => {
  let receive, progress, closed = 0, textChanges = 0, changes = 0;
  const api = {
    onAiWorkspaceStream(cb) { receive = cb; return () => closed++; },
    onAiWorkspaceProgress(cb) { progress = cb; return () => closed++; },
  };
  const stream = createWorkspaceStream(api, 'A', 'analyze');
  const scope = { caseId: 'A', operation: 'analyze', streamId: stream.id };
  const packet = { ...scope, phase: 'analyzing', currentBatch: 2, totalBatches: 10, completedBatches: 1 };
  stream.subscribe(() => textChanges++);
  const off = stream.subscribeProgress(() => changes++);
  for (const delta of [{ caseId: 'B' }, { operation: 'generate' }, { streamId: 'expired' }, { phase: 'invalid' },
    { totalBatches: 0 }, { currentBatch: 3 }, { completedBatches: 1.5 }, { phase: 'finalizing' }]) {
    progress({ ...packet, ...delta });
  }
  assert.equal(stream.readProgress(), null);
  progress({ ...packet, text: 'no evidence belongs here' });
  const snapshot = stream.readProgress();
  assert.deepEqual(snapshot, { phase: 'analyzing', currentBatch: 2, totalBatches: 10, completedBatches: 1 });
  progress(packet);
  progress({ ...packet, currentBatch: 1, completedBatches: 0 });
  progress({ ...packet, totalBatches: 11 });
  assert.equal(snapshot, stream.readProgress());
  assert.equal(changes, 1);
  assert.equal(textChanges, 0);
  receive({ ...scope, text: 'streamed answer' });
  assert.equal(textChanges, 1);
  assert.equal(changes, 1);
  progress({ ...packet, phase: 'summarizing', completedBatches: 2 });
  progress({ ...packet, currentBatch: 3, completedBatches: 2 });
  assert.equal(changes, 3);
  off();
  const end = { ...packet, currentBatch: 10, completedBatches: 10 };
  progress({ ...end, phase: 'finalizing' });
  progress({ ...end, phase: 'summarizing' });
  assert.equal(stream.readProgress().phase, 'finalizing');
  progress({ ...end, phase: 'validating' });
  progress({ ...end, phase: 'finalizing' });
  assert.equal(changes, 3);
  assert.equal(stream.readProgress().phase, 'validating');
  stream.close();
  stream.close();
  progress(packet);
  assert.equal(stream.readProgress(), null);
  assert.equal(closed, 2);
  const plan = createWorkspaceStream({ ...api, onAiWorkspaceProgress: assert.fail }, 'A', 'plan');
  plan.close();
});

test('first and follow-up live messages separate actual batch counts from intermediate and final summaries', () => {
  const source = fs.readFileSync(new URL('../src/components/AiWorkspaceLive.jsx', import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replace(/export (?:default )?function /g, 'function ');
  const code = transformSync('AiWorkspaceLive.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  const { AiWorkspaceLive, AiWorkspaceProgressLabel } = vm.runInNewContext(code + '\n;({AiWorkspaceLive,AiWorkspaceProgressLabel})', {
    jsx: (type, props, ...children) => ({ type, ...props, children }), useLayoutEffect() {}, useRef: current => ({ current }),
    useLocale() {}, useSyncExternalStore: (_subscribe, read) => read(), formatNumber: String,
    tr: (text, params) => text.replace(/\{(\d)\}/g, (_, key) => params[key]), Loader2: 'loader', Sparkles: 'sparkles',
  });
  const nodes = value => typeof value === 'object' && value ? [value, ...value.children.flatMap(nodes)] : [];
  const label = node => typeof node === 'string' ? node : node?.children?.map(label).join('') || '';
  const render = (phase, currentBatch, completedBatches) => {
    const stream = { readProgress: () => phase && { phase, currentBatch, completedBatches, totalBatches: 10 } };
    const tree = AiWorkspaceLive({ stream, theme: {}, label: 'Waiting' });
    assert.ok(label(tree).includes(AiWorkspaceProgressLabel({ stream, fallback: 'Waiting' })));
    const bar = nodes(tree).find(node => node.role === 'progressbar');
    if (phase) {
      assert.equal(bar['aria-valuenow'], completedBatches);
      assert.equal(bar['aria-valuemax'], 10);
      assert.match(label(tree), new RegExp('已完成 ' + completedBatches + ' / 10 批'));
    } else assert.equal(bar, undefined);
    return label(tree);
  };
  assert.match(render(), /Waiting/);
  assert.match(render('analyzing', 3, 2), /正在分析第 3 批，共 10 批/);
  assert.match(render('summarizing', 4, 4), /正在汇总阶段结果/);
  assert.match(render('finalizing', 10, 10), /正在生成最终汇总/);
  assert.match(render('validating', 10, 10), /正在校验分析结果/);
});
