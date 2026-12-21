import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';

const name = 'LabAccessHelp';
const source = readFileSync(new URL('../src/components/LabAccessHelp.jsx', import.meta.url), 'utf8')
  .replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
const { code } = transformSync(name + '.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } });

test('help explains pairing and task authorization without fetching local station data or offering legacy setup', () => {
  const render = runInNewContext(code + '\n' + name, {
    tr: text => text, useLocale() {},
    jsx: (_type, _props, ...children) => children.join(' '),
  });
  const text = render();
  assert.match(text, /创建管理端/);
  assert.match(text, /加入管理端/);
  assert.match(text, /配对码/);
  assert.match(text, /自动运行/);
  assert.doesNotMatch(text, /旧版配置接入|JSON|复制工位 ID|私钥/);
});

test('dashboard has no legacy import action, but still exposes quick pairing and help', () => {
  const dashboard = readFileSync(new URL('../src/components/LabDashboard.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(dashboard, /旧版配置接入|使用上次配置|选择配置并连接|call\(['"](?:enable|reuse|forget)['"]/);
  assert.match(dashboard, /<LabQuickPanel /);
  assert.match(dashboard, /<LabAccessHelp/);
});
