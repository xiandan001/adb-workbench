import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { historyIndex,bindHistoryWindow } from '../src/shared/aiHistoryWindow.js';
import { retainHistoryLayout } from '../src/shared/aiHistoryLayout.js';

const jsx = (type, props, ...children) => typeof type === 'function'
  ? type({ ...props, children: children.length === 1 ? children[0] : children })
  : { type, ...props, children: children.flat(Infinity) };
const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : [];
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : node?.children?.map(text).join('') || '';
const runtime = {
  historyIndex,bindHistoryWindow,retainHistoryLayout,
  jsx, memo: fn => fn, useLocale() {}, useRef: current => ({ current }), useEffect() {}, useLayoutEffect() {}, useId: () => 'details',
  formatDateTime: String, tr: (key, params) => key.replace(/\{(\d)\}/g, (_, n) => params[n]),
  workspaceCitation: assert.fail, AiWorkspaceEvidence: assert.fail, AiWorkspaceUsage: 'Usage',
  Fragment: 'fragment', Sparkles: 'icon', ChevronDown: 'icon', ChevronUp: 'icon', TriangleAlert: 'icon',
};
function compile(name) {
  const source = fs.readFileSync(new URL('../src/components/' + name + '.jsx', import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replace(/export (?:default )?function /g, 'function ');
  return transformSync(name + '.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'Fragment' } }).code;
}
function harness() {
  const values = [];
  const panel = { scrollTop: 120, clientHeight: 480 };
  const first = { isConnected: true, top: 0, getBoundingClientRect() { return { top: this.top }; } };
  const marker = { nextElementSibling: first };
  const logRef = { current: panel };
  let index, layout, effects, cleanup, observer;
  const Earlier = vm.runInNewContext(compile('AiWorkspaceResults') + '\n' + compile('AiWorkspaceChat') + '\n;EarlierExchanges', {
    ...runtime,
    IntersectionObserver: class {
      constructor(notify, options) { this.notify = notify; this.options = options; }
      observe(target) { assert.equal(target, marker); observer = this; }
      disconnect() { if (observer === this) observer = null; }
    },
    useLayoutEffect(fn) { layout.push(fn); },
    useEffect(fn) { effects.push(fn); },
    useRef(current) { return values[index++] ??= { current }; },
    useState(initial) {
      const key = index++;
      if (!(key in values)) values[key] = typeof initial === 'function' ? initial() : initial;
      return [values[key], value => { values[key] = typeof value === 'function' ? value(values[key]) : value; }];
    },
  });
  const render = (entries, active = true, reading) => {
    cleanup?.();
    index = 0; layout = []; effects = [];
    const tree = Earlier({ entries, theme: {}, active, logRef, reading });
    const edge = nodes(tree).find(item => item['data-ai-history-edge']);
    if (edge) edge.ref.current = marker;
    layout.forEach(fn => fn());
    const disposers = effects.map(fn => fn()).filter(Boolean);
    cleanup = () => disposers.forEach(fn => fn());
    return tree;
  };
  return Object.assign(render, { observer: () => observer, panel, first });
}

test('a long thread progressively restores all turns in order, including legacy summary-only answers', () => {
  const entries = Array.from({ length: 53 }, (_, i) => ({
    id: 't' + i, question: 'Question ' + i, summary: 'Answer ' + i, nextSteps: ['Step ' + i],
  }));
  const render = harness();
  let shown;
  for (const count of [24, 32, 40, 48, 53]) {
    const tree = render(entries);
    shown = nodes(tree).filter(item => item.className === 'ai-exchange');
    assert.equal(shown.length, count);
    assert.doesNotMatch(text(tree), /加载更早的对话/);
    const watch = render.observer();
    if (count < 53) {
      assert.equal(watch.options.root, render.panel);
      watch.notify([{ isIntersecting: true }]);
      watch.notify([{ isIntersecting: true }]);
    }
    assert.equal(render.observer(), null);
  }
  shown.forEach((item, i) => {
    assert.ok(text(item).includes('Question ' + i));
    assert.ok(text(item).includes('Answer ' + i));
    assert.ok(text(item).includes('Step ' + i));
  });
});

test('loading shifts the scroll offset only by the uncorrected displacement of the original first answer', () => {
  const entries = Array.from({ length: 41 }, (_, i) => ({ id: 't' + i, summary: 'A' }));
  const render = harness();
  render(entries);
  const watch = render.observer();
  watch.notify([{ isIntersecting: false }]);
  assert.equal(render.observer(), watch);
  render.first.top = -42;
  watch.notify([{ isIntersecting: true }]);
  render.first.top += 815.5;
  render(entries);
  assert.equal(render.panel.scrollTop, 935.5);
  render.observer().notify([{ isIntersecting: true }]);
  // Native anchoring already kept the article at the original screen position.
  render(entries);
  assert.equal(render.panel.scrollTop, 935.5);
});

test('a hidden conversation disconnects the observer and ignores queued callbacks', () => {
  const entries = Array.from({ length: 55 }, (_, i) => ({ id: 't' + i, summary: 'A' }));
  const render = harness();
  render(entries);
  const old = render.observer();
  render(entries, false);
  assert.equal(render.observer(), null);
  old.notify([{ isIntersecting: true }]);
  const visible = render(entries);
  assert.equal(nodes(visible).filter(item => item.className === 'ai-exchange').length, 24);
  assert.notEqual(render.observer(), old);
});

test('a paused reader can return to a turn outside the usual initial history window', () => {
  const entries = Array.from({ length: 83 }, (_, i) => ({ id: 't' + i, summary: 'A' }));
  const tree = harness()(entries, true, { current: { turnId: 't31' } });
  const turns = nodes(tree).filter(item => item.className === 'ai-exchange');
  assert.ok(turns.some(item => item['data-ai-turn'] === 't31'));
  assert.equal(turns.length, 24);
});

test('a deep jump into 20k turns mounts only the indexed viewport, not the whole suffix',()=>{
  const entries=Array.from({length:20000},(_,i)=>({id:'row'+i,question:'Q',summary:'A'}));
  for(const focus of [0,125,11307,19998]){
    const tree=harness()(entries,true,{current:{turnId:'row'+focus}});
    const shown=nodes(tree).filter(row=>row.className==='ai-exchange');
    assert.ok(shown.some(row=>row['data-ai-turn']==='row'+focus));
    assert.equal(shown.length,24);
  }
});

test('an earlier answer displays its own details, usage and static line references without the latest evidence', () => {
  const result = {
    summary: 'Earlier answer', nextSteps: ['Observe again'], hypotheses: ['Earlier hypothesis'], limitations: ['Earlier limit'],
    findings: [{ title: 'Old observation', detail: 'Old detail', evidenceIds: ['E7'],
      citations: [{ evidenceId: 'E7', startLine: 72, endLine: 74 }] }],
    verificationChecks: [{ title: 'Old check', checkIds: ['device_info'], expectedObservation: 'Earlier behavior' }],
  };
  const entries = [{ id: 'old', question: 'Earlier question', result, usage: { inputTokens: 10 } }];
  const render = harness();
  const before = render(entries);
  assert.match(text(before), /Earlier answer/);
  assert.match(text(before), /Observe again/);
  assert.equal(nodes(before).find(node => node.type === 'Usage').usage.inputTokens, 10);
  for (const [title, expected] of [['证据与发现', 'Old detail'], ['待验证的推测', 'Earlier hypothesis'],
    ['可以准备的验证检查', 'Earlier behavior'], ['分析限制', 'Earlier limit']]) {
    nodes(render(entries)).find(item => item.type === 'button' && text(item).includes(title)).onClick();
    const tree = render(entries);
    assert.ok(text(tree).includes(expected), title);
    assert.doesNotMatch(text(tree), /核对原始证据与引用|准备这项验证/);
    if (title === '证据与发现') {
      assert.match(text(tree), /\[E7\]E7 第 72–74 行/);
      assert.equal(nodes(tree).some(item => item.type === 'button' && text(item).includes('E7')), false);
    }
  }
});
