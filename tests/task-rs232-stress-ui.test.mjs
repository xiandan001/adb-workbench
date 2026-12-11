import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createElement, Fragment, isValidElement } from 'react';
import { transformSync } from 'rolldown/utils';

const tr = (message, values = {}) => message.replace(/\{(\d+)\}/g, (match, index) => values[index] ?? match);
const theme = { input: '', textMuted: '', button: { primary: '', secondary: '' } };
const icons = Object.fromEntries(['AlertTriangle', 'ArrowUpRight', 'CheckCircle2', 'Loader2', 'Play', 'RefreshCw', 'X'].map(name => [name, 'i']));
const text = node => isValidElement(node) ? text(node.props.children)
  : Array.isArray(node) ? node.map(text).join('') : ['string', 'number'].includes(typeof node) ? String(node) : '';

function renderable(file, component, globals = {}, select = source => source) {
  const source = readFileSync(new URL(`../src/components/${file}.jsx`, import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  const { code } = transformSync(`${file}.jsx`, select(source), { jsx: { runtime: 'classic', pragma: 'jsx' } });
  return runInNewContext(`${code}\n${component}`, { jsx: createElement, React: { Fragment }, tr, useLocale: () => 'zh-CN', ...icons, ...globals });
}

test('saved run review describes time-only, rounds-only, and combined RS232 limits accurately', () => {
  const Dialog = renderable('TaskSavedRunDialog', 'TaskSavedRunDialog', {
    useMemo: fn => fn(), useEffect() {}, useState: value => [value, () => {}], useRef: current => ({ current }),
    isDarkTheme: () => false, isSerialOnlyTask: () => true, listProtocolCommands: () => [], trapAppMessageFocus() {},
    TaskSerialConnection: 'serial', TaskRunPreflight: 'preflight', TaskRs232WriteReview: 'write-review',
  });
  const review = loop => text(Dialog({ request: { script: { name: 'Fixture', mode: 'stress', loop, steps: [{ type: 'rs232Query' }] }, deviceIds: [] }, devices: [], theme }));
  const durationOnly = review({ count: 0, durationMs: 90000, intervalMs: 0 });
  assert.match(durationOnly, /按时长运行：90000 ms · 间隔 0 ms/);
  assert.doesNotMatch(durationOnly, /运行 1 轮/);
  assert.match(review({ count: 101, intervalMs: 65000 }), /运行 101 轮 · 间隔 65000 ms/);
  assert.match(review({ times: 3 }), /运行 3 轮 · 间隔 1000 ms/);
  assert.match(review({ count: 150, durationMs: 90000, intervalMs: 0 }), /最多 150 轮 · 最长 90000 ms · 间隔 0 ms/);
});

test('write review shows a duration-based permission without inventing an attempt count', () => {
  const Review = renderable('TaskRs232WriteReview', 'TaskRs232WriteReview', { formatHex: value => value });
  const render = attempts => text(Review({ commands: [{ commandId: 'fixture', stepId: 'step', stepIndex: 0, hex: 'aabb', attempts }],
    confirmed: [], theme, commandName: () => 'Fixture command' }));
  assert.match(render(null), /按本次压测时长发送/);
  assert.doesNotMatch(render(null), /本次最多发送/);
  assert.match(render(101), /本次最多发送 101 次/);
});

test('IP-only and mixed run reviews show one common summary and accurate IP attempts', () => {
  const preflight = { ipTarget: { mode: 'tcp-client', host: 'fixture', port: 1234 }, ipCommands: [
    { commandId: 'fixture-timed', stepId: 'timed', hex: 'aabb', attempts: null },
    { commandId: 'fixture-counted', stepId: 'counted', hex: 'ccdd', attempts: 101 },
  ] };
  const Dialog = renderable('TaskSavedRunDialog', 'TaskSavedRunDialog', {
    useMemo: fn => fn(), useEffect() {}, useState: value => [value, () => {}], useRef: current => ({ current }),
    isDarkTheme: () => false, isSerialOnlyTask: () => true, listProtocolCommands: () => [], trapAppMessageFocus() {},
    TaskSerialConnection: 'serial', TaskRunPreflight: 'preflight', TaskRs232WriteReview: 'write-review', preflight,
  }, source => source.replace(/function useRunPreflight\([\s\S]*?(?=function TaskSavedRunDialog\()/,
    'function useRunPreflight() { return { check: { result: preflight } }; }\n'));
  for (const stepTypes of [['ipControlQuery'], ['ipControlQuery', 'rs232Query']]) {
    const script = { name: 'Fixture', mode: 'stress', loop: { count: 0, durationMs: 80000, intervalMs: 0 }, steps: stepTypes.map(type => ({ type })) };
    const review = text(Dialog({ request: { script, deviceIds: [] }, devices: [], theme }));
    assert.equal(review.match(/按时长运行：80000 ms · 间隔 0 ms/g)?.length, 1);
    assert.match(review, /fixture-timed · aabb 按本次压测时长发送/);
    assert.match(review, /fixture-counted · ccdd × 101/);
    assert.doesNotMatch(review, /× null|运行 1 轮/);
  }
});

test('all stress settings share one loop hint and preflight keeps UDP ambiguity guidance', () => {
  const Config = renderable('TaskCenter', 'StressConfig', {
    isSerialOnlyTask: () => true, NumberField: 'number-field', CheckOption: 'check-option',
  }, source => source.slice(source.indexOf('function StressConfig('), source.indexOf('function CheckOption(')));
  const render = types => text(Config({ script: { steps: types.map(type => ({ type })) } }));
  for (const stepTypes of [['rs232Query'], ['ipControlQuery'], ['rs232Query', 'ipControlQuery'], ['delay']]) {
    assert.match(render(stepTypes), /循环次数填 0；不需要轮次等待时，间隔填 0/);
    assert.doesNotMatch(render(stepTypes), /100 条|1–60 秒/);
  }

  const Preflight = renderable('TaskRunPreflight', 'TaskRunPreflight');
  const message = code => text(Preflight({ check: { result: { issues: [{ code, section: 'stress' }] } }, theme }));
  assert.match(message('TASK_RS232_LIMIT'), /请核对压测轮数、最长时长和轮次间隔/);
  assert.doesNotMatch(message('TASK_RS232_LIMIT'), /100 条|1–60 秒/);
  assert.equal(message('TASK_IP_LIMIT'), message('TASK_RS232_LIMIT'));
  assert.match(message('TASK_IP_UDP_AMBIGUOUS'), /重复压测请使用 TCP/);
  assert.match(message('TASK_RS232_SINGLE_ONLY'), /只能单次运行/);
});
