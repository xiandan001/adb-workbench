import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'rolldown/utils';

const jsx = readFileSync(new URL('../src/components/TaskStressProgress.jsx', import.meta.url), 'utf8')
  .replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
const code = transformSync('TaskStressProgress.jsx', jsx, { jsx: { runtime: 'classic', pragma: 'React.createElement' } }).code;
const start = Date.parse('2026-01-01T00:00:00Z');
const time = seconds => new Date(start + seconds * 1000).toISOString();
const run = { deviceId: 'A', status: 'running', startedAt: time(0), completedRounds: 8, failedRounds: 2 };
const task = { mode: 'stress', status: 'running', startedAt: time(0), stressDurationMs: 60000, deviceRuns: [run] };
function fixture(seconds = 15) {
  const effects = [], timers = new Map(), listeners = new Map();
  const document = { hidden: false, addEventListener: (id, callback) => listeners.set(id, callback), removeEventListener: id => listeners.delete(id) };
  const Progress = runInNewContext(code + '\nTaskStressProgress', {
    React, useLocale: () => 'zh-CN', useEffect: fn => effects.push(fn), useState: React.useState,
    tr: (msg, args) => msg.replace(/\{(\d+)\}/g, (_, index) => args[index]),
    Date: class extends Date { static now() { return start + seconds * 1000; } },
    document, setInterval(fn) { timers.set(fn, fn); return fn; }, clearInterval: id => timers.delete(id),
  });
  return { render: input => renderToStaticMarkup(React.createElement(Progress, { task: input })), effects, timers, listeners,
    hide: hidden => { document.hidden = hidden; listeners.get('visibilitychange')(); } };
}

test('elapsed, time remaining, completed rounds and real live rate share one active clock', () => {
  const f = fixture(), html = f.render(task);
  for (const field of ['00:15', '00:45', '10 轮', '80%']) assert.ok(html.includes(field), field);
  assert.match(html, /<progress [^>]*aria-label="A" value="0\.25" max="1"/);
  f.render(task);
  const cleanups = f.effects.map(effect => effect());
  assert.equal(f.listeners.size, 1); assert.equal(f.timers.size, 1);
  f.hide(true); assert.equal(f.timers.size, 0);
  f.hide(false); assert.equal(f.timers.size, 1);
  cleanups[0](); assert.equal(f.timers.size, 1);
  cleanups[1](); assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0);
});

test('concurrent target clocks use each real start, queued devices do not count down, and round limits may finish first', () => {
  const f = fixture();
  const html = f.render({ ...task, stressRoundLimit: 20, deviceRuns: [run, { ...run, deviceId: 'B', startedAt: time(10) }, { status: 'queued', deviceId: 'C' }] });
  for (const field of ['00:15', '00:05', '00:45', '00:55', '已完成 20 轮', '最多 20 轮', '等待启动：1 台']) assert.ok(html.includes(field), field);
  assert.equal((html.match(/<progress [^>]*value="0\.5" max="1"/g) || []).length, 2);
});

test('empty, expired and cancelled schedules never invent success or a negative countdown', () => {
  const f = fixture(70);
  const blank = f.render({ ...task, deviceRuns: [{ ...run, completedRounds: 0, failedRounds: 0, startedAt: time(75) }] });
  assert.match(blank, /成功率 —/); assert.match(blank, /已运行 00:00/);
  assert.doesNotMatch(blank, /100%|NaN|Infinity/);
  const elapsed = f.render(task);
  assert.match(elapsed, /本轮结束后停止/); assert.match(elapsed, /<progress [^>]*value="1" max="1"/);
  const cancelled = f.render({ ...task, status: 'cancelled', endedAt: time(27) });
  assert.match(cancelled, /已运行 00:27/); assert.doesNotMatch(cancelled, /剩余|<progress /);
  assert.equal(f.effects.at(-1)(), undefined); assert.equal(f.timers.size, 0);
});
