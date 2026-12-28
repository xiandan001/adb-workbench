import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as intelligence from '../src/shared/logIncidentIntelligence.js';
import { logEntryTimestamp } from '../src/shared/logWorkbenchModel.js';

const source = readFileSync(new URL('../src/components/LogIssueInbox.jsx', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace('export default function', 'function');
const { code } = transformSync('LogIssueInbox.jsx', source, { jsx: { runtime:'classic' } });
const { LogIssueInbox, matchesIssue } = runInNewContext(code + '\n({LogIssueInbox, matchesIssue})', {
  ...React, React, ...intelligence, useLocale: () => 'zh-CN', tr: key => key, logEntryTimestamp,
  logClockLabel: () => 'source', logTimeText: () => 'time',
  ...Object.fromEntries('AlertTriangle BookmarkPlus ChevronDown CircleAlert CircleDot ClipboardList Link2 ListFilter Monitor Search Sparkles Timer X'.split(' ').map(k => [k, 'svg'])),
  incidentChain() { assert.fail('chain lookup must be requested explicitly'); },
  normalSamples() { assert.fail('comparison must be requested explicitly'); },
});
const entry = {id:'id', pkg:'app.board', tag:'AndroidRuntime', pid:78, level:'F', message:'FATAL EXCEPTION: main', raw:'fatal', ts:1234, clockBasis:'explicit-offset'};
const group = {id:'g1', representative:entry, count:2000, signature:'sig', context:[entry], firstTime:entry.ts, lastTime:entry.ts+30};
const render = (tab, extra={}) => renderToStaticMarkup(React.createElement(LogIssueInbox, {
  desk:{ tab, events:[], eventPanel:'event-options', specialtyPanel:'display-scan' },
  mode:true, rows:[entry], groups:[group], ...extra,
}));

test('issue overview lists counts and direct actions without starting specialty or evidence scans', () => {
  const html = render('issues');
  assert.match(html,/×2000/);
  assert.match(html,/FATAL EXCEPTION/);
  assert.match(html,/分析此问题/);
  assert.doesNotMatch(html,/display-scan|定位末次/);
  assert.match(render('display'),/display-scan/);
  assert.doesNotMatch(render('events'),/FATAL EXCEPTION/);
});

test('search matches category, representative text, package, pid and tag without reading neighboring logs', () => {
  const item = {category:'java', group:{...group, get context() { assert.fail('issue search scanned context'); }}};
  for (const word of ['应用崩溃','fatal','board','78','androidruntime']) assert.equal(matchesIssue(item, word),true);
  assert.equal(matchesIssue(item,'unknown'),false);
});

test('expanding only the requested signature displays timestamped members; partial and split state stay visible', () => {
  const props = {groups:[{...group,members:[entry]}], split:['sig'], truncated:true};
  assert.doesNotMatch(render('issues',{...props,page:{signature:'another',offset:0}}),/li-member-list/);
  const expanded = render('issues',{...props,page:{signature:'sig',offset:0}});
  assert.match(expanded,/li-member-list/);
  assert.match(expanded,/\.234<\/time>/);
  assert.match(expanded,/撤销拆分/);
  assert.match(expanded,/仅统计当前保留范围/);
});
