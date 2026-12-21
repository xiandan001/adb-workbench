import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'rolldown/utils';
import { tr } from '../src/shared/i18n.js';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../src/components/QualityCenter.jsx', import.meta.url), 'utf8');
const tree = require('@babel/parser').parse(source, { sourceType: 'module', plugins: ['jsx'] });
const run = tree.program.body.find(item => item.id?.name === 'QualityCenter').body.body
  .find(item => item.id?.name === 'runRegression');

function setup(backend) {
  const report = { id: 'original', deviceId: 'A', retryId: 'once', reportPath: 'first.md', baselinePath: 'sample', deviceGeneration: 8 };
  const state = { result: report, error: '', busy: '' };
  const bindings = {
    tr, lastResult: report, selectedDevice: { id: 'A', generation: 8 }, selectedDeviceId: 'A', effectiveBaselinePath: 'sample',
    reportName: 'unrelated draft', includePerformance: true, setReportName: () => assert.fail('retry changed the draft'),
    deviceContextRef: { current: {} }, deviceOperationRef: { current: null }, showToast() {},
    setError: error => { state.error = error; }, setBusy: busy => { state.busy = busy; },
    setLastResult: update => { state.result = typeof update === 'function' ? update(state.result) : update; },
    window: { electronAPI: { regressionRun: backend } },
  };
  const invoke = runInNewContext('(' + source.slice(run.start, run.end) + ')', bindings);
  return { invoke, bindings, state };
}

test('retry sends only the bound reference, preserves the first report and consumes the token', async () => {
  const calls = [];
  const { invoke, state } = setup(async request => {
    calls.push({ ...request });
    return { ok: true, result: { id: 'new', deviceId: 'A', reportPath: 'second.md' } };
  });
  await invoke('once');
  assert.deepEqual(calls, [{ deviceId: 'A', baselinePath: 'sample', retryId: 'once' }]);
  assert.equal(state.result.previousReportPath, 'first.md');
  assert.equal(state.result.reportPath, 'second.md');
  assert.equal(state.result.retryId, undefined);
  assert.equal(state.busy, '');
});

test('an expired or failed retry keeps the original result without allowing a second submission', async () => {
  for (const fail of [async () => ({ ok: false, error: 'expired' }), async () => { throw Error('interrupted'); }]) {
    const { invoke, state } = setup(fail);
    await invoke('once');
    assert.equal(state.result.reportPath, 'first.md');
    assert.ok(!state.result.retryId);
    assert.ok(state.error);
    assert.equal(state.busy, '');
  }
});

test('a late retry cannot replace the report after a reconnect, a switch of baseline or a newer operation', async () => {
  for (const invalidate of [
    bindings => { bindings.deviceContextRef.current = {}; },
    bindings => { bindings.deviceOperationRef.current.stale = true; },
    bindings => { bindings.deviceOperationRef.current = {}; },
  ]) {
    const pending = Promise.withResolvers();
    const { invoke, state, bindings } = setup(() => pending.promise);
    const operation = invoke('once');
    invalidate(bindings);
    pending.resolve({ ok: true, result: { deviceId: 'A', reportPath: 'stale.md' } });
    await operation;
    assert.equal(state.result.reportPath, 'first.md');
  }
});

function view() {
  const source = readFileSync(new URL('../src/components/RegressionCoverage.jsx', import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replaceAll('export function', 'function');
  const compiled = transformSync('RegressionCoverage.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  const icon = () => null;
  return runInNewContext(compiled + '\n({RegressionCoverage, BaselineCoverage})', {
    tr, useLocale: () => 'zh-CN', jsx: createElement, CheckCircle2: icon, AlertCircle: icon, Loader2: icon,
    RefreshCw: icon, FileText: icon, FolderOpen: icon,
  });
}

test('the visible summary retains a proven failure, unknown item and explicit performance skip together', () => {
  const { RegressionCoverage } = view();
  const coverage = [
    { key: 'packages', label: '应用清单', baseline: 'collected', current: 'error', required: true, verdict: 'unverified', reason: 'timeout' },
    { key: 'crash', label: '崩溃日志', baseline: 'collected', current: 'collected', required: true, verdict: 'failed', reason: 'ANR' },
    { key: 'performance', label: '性能', baseline: 'skipped', current: 'skipped', required: false, verdict: 'skipped' },
  ];
  const result = { status: 'failed', diff: { coverage }, retryId: 'once' };
  const html = renderToStaticMarkup(createElement(RegressionCoverage, { result }));
  assert.match(html, /失败/);
  assert.match(html, /未验证/);
  assert.match(html, /timeout/);
  assert.match(html, /已跳过/);
  assert.match(html, /只重采缺失项/);
  const legacy = renderToStaticMarkup(createElement(RegressionCoverage, { result: { status: 'passed', diff: { summary: '未发现回归差异' } } }));
  assert.match(legacy, /未验证/);
  assert.doesNotMatch(legacy, /已通过|未发现回归差异|只重采缺失项/);
});

test('only a confirmed empty package list shows zero', () => {
  const { BaselineCoverage } = view();
  const render = item => renderToStaticMarkup(createElement(BaselineCoverage, { item }));
  assert.doesNotMatch(render({ packageCount: null, coverageMissing: 1 }), /0 个应用/);
  assert.doesNotMatch(render({ packageCount: 0 }), /0 个应用/);
  assert.match(render({ coverage: [{ key: 'packages', state: 'collected' }], packageCount: 0, coverageMissing: 0 }), /0 个应用/);
});
