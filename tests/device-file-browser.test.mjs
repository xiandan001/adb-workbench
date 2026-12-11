import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import * as icons from 'lucide-react';
import { transformWithOxc } from 'vite';

const source = ['WindowedDeviceList', 'DeviceFileBrowser'].map(name =>
  readFileSync(new URL(`../src/components/${name}.jsx`, import.meta.url), 'utf8')
    .replace(/^import .+;\n/gm, '').replace('export default function', 'function')).join('\n');
const { code } = await transformWithOxc(source + '\nglobalThis.component = DeviceFileBrowser;', 'file-browser.jsx', { jsx: { runtime: 'classic' } });
const text = n => !n || typeof n !== 'object' ? String(n || '') : n.children.map(text).join('');
const all = n => !n || typeof n !== 'object' ? [] : [n, ...n.children.flatMap(all)];
const entries = ['.', '..', 'AndroidDeveloperVerifier', 'App.apk'].map((name, i) => ({ name, isDirectory: i < 3, path: '/product/priv-app/' + name, size: '820' }));
function fixture(overrides = {}) {
  let cursor = 0, observer;
  const slots = [], effects = [], browsed = [], pulled = [], copied = [], toasts = [];
  const props = { theme: { text: '', textMuted: '', card: '', input: '', button: { secondary: '' } }, isOnline: true, isHarmony: false,
    path: '/product/priv-app', items: entries, loaded: true, onBrowsePath: p => browsed.push(p), onPullFile: p => pulled.push(p), isPulling: () => false,
    showToast: s => toasts.push(s), ...overrides };
  const api = { ...icons, isDarkTheme: () => true, useLocale() {}, tr: (s, data) => s.replace('{0}', data?.[0] ?? ''),
    React: { createElement(type, props, ...children) {
      if (type?.name === 'WindowedDeviceList') return type({ ...props, children: children[0] });
      return { type, props: props || {}, children: children.flat(Infinity) };
    } },
    navigator: { clipboard: { writeText: async s => copied.push(s) } },
    IntersectionObserver: class { constructor(callback) { observer = callback; } observe() {} disconnect() {} },
    useMemo: cb => cb(), useRef: value => slots[cursor++] ??= { current: value },
    useState(initial) { const cell = slots[cursor++] ??= { value: initial }; return [cell.value, value => { cell.value = value; }]; },
    useEffect(cb) { effects.push(cb); }, useLayoutEffect(cb) { effects.push(cb); },
  };
  runInNewContext(code, api);
  const draw = () => {
    cursor = 0; const tree = api.component(props); const nodes = all(tree);
    for (const n of nodes) if (n.props.ref) n.props.ref.current = {};
    for (const cb of effects.splice(0)) cb();
    const button = name => nodes.find(x => x.type === 'button' && (x.props['aria-label'] === name || text(x) === name));
    return { tree, nodes, button, input: nodes.find(n => n.type === 'input') };
  };
  return { props, draw, browsed, pulled, copied, toasts, visible: yes => observer?.([{ isIntersecting: yes }]) };
}

test('directory rows are keyboard buttons, omit dot entries, and breadcrumbs jump directly to ancestors', async () => {
  const f = fixture(), v = f.draw();
  assert.equal(v.button('当前目录'), undefined); assert.equal(v.button('上一级目录'), undefined);
  v.button('product').props.onClick(); assert.deepEqual(f.browsed, ['/product']);
  v.button('AndroidDeveloperVerifier').props.onClick(); assert.equal(f.browsed.at(-1), entries[2].path);
  v.button('拉取').props.onClick(); assert.deepEqual(f.pulled, [entries[3].path]);
  await v.button('复制路径').props.onClick(); assert.deepEqual(f.copied, [f.props.path]);
  assert.ok(v.button('/product/priv-app'));
});

test('filtering and clearing names is local, case-insensitive and preserves the current path', () => {
  const f = fixture(); f.draw().input.props.onChange({ target: { value: '  VERIFIER' } });
  assert.ok(f.draw().button('AndroidDeveloperVerifier')); assert.doesNotMatch(text(f.draw().tree), /App\.apk/);
  f.draw().input.props.onChange({ target: { value: 'absent' } }); assert.match(text(f.draw().tree), /没有匹配的文件或目录/);
  f.draw().button('清除筛选').props.onClick(); assert.match(text(f.draw().tree), /App\.apk/); assert.deepEqual(f.browsed, []);
});

test('first read is visibility-gated and does not loop on error; explicit retry uses the failed path', () => {
  const f = fixture({ loaded: false, items: [] }); f.draw(); f.visible(false); assert.deepEqual(f.browsed, []);
  f.visible(true); f.visible(true); assert.deepEqual(f.browsed, ['/product/priv-app']);
  f.props.loaded = true; f.draw().button('/system/app').props.onClick();
  f.props.error = 'Permission denied'; const v = f.draw();
  assert.match(text(v.tree), /Permission denied/); v.button('重试').props.onClick(); assert.equal(f.browsed.at(-1), '/system/app');
  const offline = fixture({ isOnline: false, loaded: false, isHarmony: true }); const o = offline.draw(); offline.visible(true);
  assert.equal(o.button('/system/app'), undefined); assert.equal(o.button('/data/local/tmp').props.disabled, true);
  assert.deepEqual(offline.browsed, []);
});

test('5,000 file rows mount only the viewport and still allow a filtered last-row operation', () => {
  const items = Array.from({ length: 5000 }, (_, index) => ({ name: 'file-' + index, path: '/dir/file-' + index }));
  const f = fixture({ items, path: '/dir' }), first = f.draw();
  const rows = view => view.nodes.filter(node => node.props['data-file-row'] !== undefined);
  assert.ok(rows(first).length < 30);
  assert.match(text(first.tree), /file-0/);
  assert.doesNotMatch(text(first.tree), /file-4999/);
  const viewport = first.nodes.find(node => node.props['data-windowed-list'] !== undefined);
  viewport.props.onScroll({ currentTarget: { scrollTop: 44 * items.length - 288 } });
  const end = f.draw();
  assert.match(text(end.tree), /file-4999/);
  assert.ok(rows(end).length < 30);
  end.input.props.onChange({ target: { value: 'FILE-4999' } });
  const filtered = f.draw();
  assert.equal(rows(filtered).length, 1);
  filtered.button('拉取').props.onClick();
  assert.deepEqual(f.pulled, ['/dir/file-4999']);
  assert.equal(f.browsed.length, 0);
});
