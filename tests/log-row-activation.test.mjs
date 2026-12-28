import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import React from 'react';
import { logListPreview } from '../src/shared/logSessionSnapshot.js';
import { logEntryTimestamp } from '../src/shared/logWorkbenchModel.js';

const source = readFileSync(new URL('../src/components/LogAnalyzer.jsx', import.meta.url), 'utf8');
const row = source.slice(source.indexOf('const LogRow = memo('), source.indexOf('const AiMarkdownRender = memo('));
const { code } = transformSync('LogRow.jsx', row, { jsx: { runtime: 'classic' } });
const render = runInNewContext(code + '\nLogRow', {
  React, memo: fn => fn, useLocale() {}, tr: text => text, logListPreview, logEntryTimestamp,
  BookmarkPlus: 'svg', levelColors: {}, levelBgColors: {}, LOG_ROW_HEIGHT: 30,
});

test('only a double-click or keyboard activation opens the log, never a pointer click or quick action', () => {
  const entry = { id: 'r1', raw: 'sample', pkg: 'com.example', tag: 'System' };
  const opened = [], actions = [];
  const root = render({ entry, onDetail: item => opened.push(item),
    onFilter: filter => actions.push(filter.field), onMark: () => actions.push('mark') });
  const [time, , pkg, tag, message] = root.props.children;
  assert.equal(root.props.onClick, undefined);
  assert.equal(message.type, 'button');
  assert.match(message.props.title, /双击/);
  const doubleClick = node => root.props.onDoubleClick({ target: { closest(selector) {
    assert.equal(selector, 'button:not([data-log-detail])');
    return node.type === 'button' && !Object.hasOwn(node.props, 'data-log-detail') ? node : null;
  } } });
  for (const node of [time.props.children[0], pkg, tag]) {
    node.props.onClick({ detail: 1, stopPropagation() {} });
    doubleClick(node);
  }
  assert.deepEqual(actions, ['mark', 'pkg', 'tag']);
  message.props.onClick({ detail: 1 });
  message.props.onClick({ detail: 2 });
  assert.deepEqual(opened, []);
  doubleClick(message);
  doubleClick(time);
  message.props.onClick({ detail: 0 });
  assert.deepEqual(opened, [entry, entry, entry]);
});
