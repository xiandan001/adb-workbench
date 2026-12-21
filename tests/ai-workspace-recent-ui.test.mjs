import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { sessionConversations, workspaceReportKey } from '../src/components/AiWorkspaceState.js';

const jsx = (type, props, ...children) => ({ type, ...props, children: children.flat(Infinity) });
const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : [];
const label = node => typeof node === 'string' ? node : node?.children?.map(label).join('') || '';
const source = fs.readFileSync(new URL('../src/components/AiWorkspaceHistory.jsx', import.meta.url), 'utf8')
  .replace(/^import .+;\r?\n/gm, '').replace(/export (?:default )?function /g, 'function ');
const code = transformSync('AiWorkspaceHistory.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx', pragmaFrag: 'Fragment' } }).code;
const { AiWorkspaceHistory, AiWorkspaceReportActions, AiWorkspaceComparison } = vm.runInNewContext(
  code + '\n;({AiWorkspaceHistory,AiWorkspaceReportActions,AiWorkspaceComparison})', {
    jsx, useState: initial => [initial, () => {}], useLocale() {}, isDarkTheme: () => true, sessionConversations, workspaceReportKey, formatDateTime: String,
    tr: (text, params) => text.replace(/\{(\d)\}/g, (_, i) => params[i]),
    ...Object.fromEntries('ArrowLeftRight Copy Download FolderOpen History Save Trash2 SelectMenu Fragment'.split(' ').map(k => [k, k])),
  });
const theme = { button: {} };
function fixture() {
  const recent = [{ id: 'recent-1', turnId: 'turn-1', name: 'Recent', question: 'Matching question', recent: true }];
  const current = { turns: [{ id: 'turn-1', preview: { question: 'Duplicate' } }, { id: 'turn-2', preview: { question: 'Local only' } }],
    caseId: 'case', preview: { id: 'completed' }, reportView: { report: recent[0], reportRef: { historyId: recent[0].id } } };
  const calls = [];
  const state = { current, cases: { analysis: current }, recent, history: [{ id: 'manual', name: 'Saved' }], casebook: [],
    loadHistory: id => calls.push(['open', id]), deleteHistory: id => calls.push(['delete', id]), saveReport: name => calls.push(['save', name]),
    selectTurn: id => calls.push(['session', id]), showPreview: () => calls.push(['preview']) };
  return { state, calls };
}

test('recent entries open and delete directly, with no duplicate turn or completed preview action', () => {
  const { state, calls } = fixture();
  const tree = AiWorkspaceHistory({ state, theme });
  assert.doesNotMatch(label(tree), /Duplicate|返回当前发送预览/);
  assert.match(label(tree), /Matching question/);
  assert.match(label(tree), /Local only/);
  const all = nodes(tree);
  all.find(item => item['data-ai-recent-id'] === 'recent-1').onClick();
  all.find(item => item['data-ai-delete-recent'] === 'recent-1').onClick();
  all.find(item => item.type === 'button' && label(item).includes('Local only')).onClick();
  assert.equal(all.find(item => item.type === 'SelectMenu').options.map(item => item.value).join(','), ',manual');
  state.pendingPreview = true;
  nodes(AiWorkspaceHistory({ state, theme })).find(item => label(item) === '返回当前发送预览').onClick();
  assert.deepEqual(calls, [['open', 'recent-1'], ['delete', 'recent-1'], ['session', 'turn-2'], ['preview']]);
});

test('a recent report can be saved independently and used as a comparison baseline after restart', () => {
  const { state, calls } = fixture();
  const actions = () => nodes(AiWorkspaceReportActions({ view: state.current.reportView, state, theme }));
  actions().find(item => item.type === 'button' && label(item) === '保存本地历史').onClick();
  assert.deepEqual(calls, [['save', 'Recent']]);
  state.current.reportView = { report: state.history[0], reportRef: { historyId: 'manual' } };
  assert.equal(actions().some(item => label(item) === '保存本地历史'), false);
  state.current.turns = [];
  const menu = nodes(AiWorkspaceComparison({ state, theme })).find(item => item.type === 'SelectMenu');
  assert.equal(menu.options.map(item => item.value).join(','), ',history:recent-1');
});

test('conversation rows group persisted and in-memory answers by identity and keep independent same-title conversations', () => {
  const { state, calls } = fixture();
  const thread = { ...state.recent[0], conversationId: 'thread', turnId: 'last', turnCount: 9 };
  const other = { ...thread, id: 'other', conversationId: 'other-thread', turnId: 'other-turn', turnCount: 1 };
  state.recent = [thread, other];
  state.current.turns = [
    { id: 'last', conversationId: 'thread', preview: { question: 'Do not create a follow-up row' } },
    { id: 'first', conversationId: 'thread', preview: { question: 'First' } },
    { id: 'local-last', conversationId: 'local', conversation: [{ question: 'First local' }], preview: { question: 'Second local' } },
    { id: 'local-first', conversationId: 'local', preview: { question: 'First local' } },
  ];
  state.current.reportView = { reportRef: { caseId: 'case', turnId: 'first' }, report: state.current.turns[1] };
  const history = AiWorkspaceHistory({ state, theme });
  const recent = nodes(history).filter(row => row['data-ai-recent-id']);
  assert.equal(recent.length, 2);
  assert.match(label(recent[0]), /Matching question9 轮/);
  assert.equal(recent[0]['aria-current'], 'true');
  assert.match(label(recent[1]), /Matching question1 轮/);
  assert.doesNotMatch(label(history), /follow-up row|Second local/);
  const session = nodes(history).filter(row => row.type === 'button' && label(row).includes('仅本次会话'));
  assert.equal(session.length, 1);
  assert.match(label(session[0]), /First local/);
  session[0].onClick(); recent[0].onClick();
  assert.deepEqual(calls, [['session', 'local-last'], ['open', 'recent-1']]);
  const menu = nodes(AiWorkspaceComparison({ state, theme })).find(item => item.type === 'SelectMenu');
  assert.equal(menu.options.map(item => item.value).join(','), ',turn:case:local-last,history:other,history:manual');
});
