import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { workspaceCitation } from '../src/components/AiWorkspaceState.js';

const source = readFileSync(new URL('../src/components/AiWorkspaceResults.jsx', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/export function /g, 'function ');
const { code } = transformSync('AiWorkspaceResults.jsx', source, { jsx: { runtime: 'classic' } });
const flatten = node => typeof node !== 'object' || !node ? [] : [node, ...node.children.flatMap(flatten)];
const text = node => typeof node === 'string' ? node : node?.children?.map(text).join('') || '';

function fixture(chat = true) {
  const slots = [], calls = [];
  let cursor, tree;
  const runtime = {
    tr: (label, values = {}) => label.replace(/\{(\d+)\}/g, (_, key) => values[key]),
    useLocale() {}, workspaceCitation, useId: () => 'detail',
    useState(value) {
      const n = cursor++;
      if (!(n in slots)) slots[n] = value;
      return [slots[n], update => { slots[n] = typeof update === 'function' ? update(slots[n]) : update; }];
    },
    React: { Fragment: 'fragment', createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }) },
    CheckCircle2: 'check', FileCheck2: 'file-check', ChevronDown: 'arrow', TriangleAlert: 'warn', AiWorkspaceEvidence: 'evidence', AiWorkspaceUsage: 'usage',
  };
  const render = node => {
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return render(node.type(node.props));
    return { ...node, children: node.children.map(render) };
  };
  const Report = runInNewContext(code + '\nAiWorkspaceReport', runtime);
  const props = { chat, theme: { input: 'input', button: { secondary: 'secondary' } },
    onPrepareVerification: i => calls.push(['verify', i]), onRegression: i => calls.push(['regress', i]),
    preview: { entries: [{ id: 'E1', text: 'a\nb\nc' }] },
    result: { summary: 'summary line one\nline two', verdict: 'regressed', nextSteps: ['one!', 'two!', 'three!'],
      hypotheses: ['hypothesis body'], limitations: ['limitation body'],
      verificationChecks: [{ title: 'verify title', checkIds: ['cpu'], expectedObservation: 'expected observation' }],
      findings: [{ title: 'sample finding', detail: 'finding body', evidenceIds: ['E1'], citations: [
        { evidenceId: 'E1', startLine: 2, endLine: 3 }, { evidenceId: 'E1', startLine: 3, endLine: 4 }] }] } };
  const draw = () => { cursor = 0; tree = render(Report(props)); };
  const button = label => flatten(tree).find(node => node.type === 'button' && text(node).includes(label));
  draw();
  return { calls, button, content: () => text(tree), evidence: () => flatten(tree).find(node => node.type === 'evidence'),
    click(label) { const target = button(label); assert.ok(target, label); target.props.onClick(); draw(); } };
}

test('chat keeps summary and verdict visible; extra steps and secondary content are on demand', () => {
  const h = fixture();
  assert.match(h.content(), /出现退化[\s\S]*summary line one\nline two[\s\S]*one!two!/);
  assert.doesNotMatch(h.content(), /three!|finding body|hypothesis body|limitation body|expected observation/);
  assert.equal(h.evidence(), undefined);
  h.click('更多建议'); assert.match(h.content(), /three!/);
  h.click('收起建议'); assert.doesNotMatch(h.content(), /three!/);
  h.click('待验证的推测'); assert.match(h.content(), /hypothesis body/);
  h.click('分析限制'); assert.doesNotMatch(h.content(), /hypothesis body/); assert.match(h.content(), /limitation body/);
  h.click('可以准备的验证检查'); h.click('准备这项验证');
  h.click('证据与发现'); h.click('以此发现准备回归');
  assert.deepEqual(h.calls, [['verify', 0], ['regress', 0]]);
});

test('chat opens read-only evidence at the cited range on each click; invalid citations are excluded', () => {
  const h = fixture();
  h.click('定位证据');
  assert.equal(h.evidence().props.highlight.startLine,2);
  assert.equal(h.evidence().props.highlight.endLine,3);
  for (const nonce of [2, 3]) {
    h.click('证据与发现');
    assert.equal(h.button('第 3–4 行'), undefined);
    h.click('第 2–3 行');
    assert.equal(h.evidence().props.readOnly, true);
    assert.deepEqual({ ...h.evidence().props.highlight }, { evidenceId: 'E1', startLine: 2, endLine: 3, nonce });
    assert.equal(h.button('核对原始证据与引用').props['aria-expanded'], true);
  }
});

test('the first validated finding can open its own evidence directly', () => {
  const h = fixture();
  h.click('定位证据');
  assert.equal(h.evidence().props.readOnly, true);
  assert.equal(h.evidence().props.highlight.startLine, 2);
});

test('non-chat reports retain all steps, findings and the original evidence disclosure', () => {
  const h = fixture(false);
  assert.match(h.content(), /three![\s\S]*finding body[\s\S]*expected observation/);
  assert.equal(h.button('更多建议'), undefined);
  h.click('[E1]'); assert.equal(h.evidence().props.highlight.startLine, 1);
});
