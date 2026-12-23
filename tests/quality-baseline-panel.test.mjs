import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'rolldown/utils';
import { emptyBaselinePage } from '../src/shared/baselinePages.js';
import { tr } from '../src/shared/i18n.js';

const source = readFileSync(new URL('../src/components/BaselineLibrary.jsx',import.meta.url),'utf8')
  .replace(/^import .+;\r?\n/gm,'').replace('export default function','function');
const code = transformSync('BaselineLibrary.jsx',source,{jsx:{runtime:'classic',pragma:'jsx'}}).code;
const icon = () => null;
const Library = runInNewContext(code+'\nBaselineLibrary;', {
  tr, jsx:createElement, useLocale:()=>{}, formatDateTime:()=>'', SelectMenu:icon, BaselineCoverage:icon,
  Circle:icon, CircleCheck:icon, Copy:icon, Database:icon, Loader2:icon, RefreshCw:icon, Trash2:icon,
});
const render = state => renderToStaticMarkup(createElement(Library,{
  index:{...emptyBaselinePage, deviceId:'A', ...state}, pages:{},
}));

test('empty baseline library omits inert search, retains actionable filters and scan recovery', () => {
  const empty = render({});
  assert.match(empty,/当前设备暂无基线/);
  assert.doesNotMatch(empty,/type="search"|重新扫描|选择一个基线/);
  assert.match(render({deviceId:''}),/请先选择在线设备/);
  assert.match(render({query:'missing'}),/type="search".*清除筛选.*未找到匹配的基线/);
  assert.match(render({cancelled:true}),/重新扫描/);
  assert.match(render({loading:true}),/取消扫描/);
});

test('selection stays bound to the path even with duplicate baseline names', () => {
  const rows=['a','b'].map(path=>({path,name:'snapshot',deviceId:'A',project:'QA',build:'123'}));
  const html=render({rows,selected:rows[1],total:2});
  assert.match(html,/type="search"/);
  assert.match(html,/aria-pressed="false" title="a"/);
  assert.match(html,/aria-pressed="true" title="b"/);
  assert.match(html,/QA · 123 · A/);
  assert.equal((html.match(/aria-label="复制路径"/g)||[]).length,2);
});
