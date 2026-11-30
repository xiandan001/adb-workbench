import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { sampleMainTitleBarColor, titleBarBackground } from '../src/shared/mainWindowTitleBar.js';

test('titlebar uses rendered solid colors or the rendered first gradient stop', () => {
  const style = { backgroundImage: 'none', backgroundColor: 'rgb(33, 33, 33)', getPropertyValue: () => 'oklch(0.9 0.1 20)' };
  assert.equal(titleBarBackground(style), 'rgb(33, 33, 33)');
  style.backgroundImage = 'linear-gradient(to right, ...)';
  assert.equal(titleBarBackground(style), 'oklch(0.9 0.1 20)');
  style.getPropertyValue = () => '';
  assert.equal(titleBarBackground(style), 'rgb(33, 33, 33)');
});

test('color sampling delegates CSS conversion to canvas and composites over the actual shell', () => {
  const colors = [], context = { fillRect: () => colors.push(context.fillStyle), getImageData: () => ({ data: [9, 33, 255, 255] }) };
  const canvas = { getContext: type => { assert.equal(type, '2d'); return context; } };
  const surface = {}, style = { backgroundColor: 'rgba(30, 41, 59, 0.8)', backgroundImage: 'none', getPropertyValue: () => '' };
  const document = { createElement: tag => { assert.equal(tag, 'canvas'); return canvas; },
    defaultView: { getComputedStyle: element => element === surface ? { backgroundColor: 'rgb(32, 33, 36)' } : style } };
  assert.equal(sampleMainTitleBarColor({ ownerDocument: document }, surface), '#0921ff');
  assert.deepEqual(colors, ['#ffffff', 'rgb(32, 33, 36)', 'rgba(30, 41, 59, 0.8)']);
  assert.equal(canvas.width, 1); assert.equal(canvas.height, 1);
  assert.equal(sampleMainTitleBarColor(null, surface), null);
  assert.equal(sampleMainTitleBarColor({ ownerDocument: document }, null), null);
});

function rendererFixture(initial = { color: '#212121', symbolColor: '#ffffff', height: 32 }) {
  let source = fs.readFileSync(new URL('../src/components/MainWindowTitleBar.jsx', import.meta.url), 'utf8')
    .replace(/^import .+;\n/gm, '').replace('export default function', 'function');
  source = source.slice(0, source.indexOf('  if (!appearance) return null;')) + '  return appearance;\n}';
  const refs = [], requests = [], changes = [];
  let refIndex = 0, effects = [], state, initialized = false, color = '#212121';
  const component = vm.runInNewContext(source + '\nMainWindowTitleBar', {
    window: { electronAPI: { initialMainTitleBar: initial, setMainTitleBarTheme: value => new Promise((resolve, reject) => requests.push({ value, resolve, reject })) } },
    document: { querySelector: () => ({}) }, sampleMainTitleBarColor: () => color,
    useState: initialize => { if (!initialized) { state = initialize(); initialized = true; } return [state, value => { state = value; changes.push(value); }]; },
    useRef: value => { const index = refIndex++; return refs[index] ||= { current: value }; },
    useLocale: () => 'zh-CN',
    useEffect: callback => effects.push(callback),
  });
  return {
    requests, changes, setColor: value => { color = value; },
    render(ready = true) { refIndex = 0; effects = []; component({ theme: {}, ready }); return effects; },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const appearance = color => ({ color, symbolColor: '#ffffff', height: 32 });

test('non-Windows capability and pending custom themes do not synchronize fallback colors', async () => {
  for (const [initial, ready] of [[null, true], [appearance('#212121'), false]]) {
    const fixture = rendererFixture(initial); fixture.setColor('#ffffff');
    const [mount, synchronize] = fixture.render(ready); mount(); synchronize(); await settle();
    assert.equal(fixture.requests.length, 0); assert.equal(fixture.changes.length, 0);
  }
  const app = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /ready=\{customThemesLoaded \|\| Object\.hasOwn\(themes, currentTheme\)\}/);
});

test('same colors avoid IPC and StrictMode effect replay keeps the first pending response', async () => {
  const fixture = rendererFixture(); let [mount, synchronize] = fixture.render();
  let unmount = mount(); synchronize(); await settle(); assert.equal(fixture.requests.length, 0);
  fixture.setColor('#ffffff'); [, synchronize] = fixture.render(); synchronize(); await settle();
  assert.equal(fixture.requests.length, 1);
  unmount(); [mount, synchronize] = fixture.render(); unmount = mount(); synchronize(); await settle();
  assert.equal(fixture.requests.length, 1);
  fixture.requests[0].resolve(appearance('#ffffff')); await settle();
  assert.equal(fixture.changes.at(-1).color, '#ffffff'); unmount();
});

test('late responses cannot overwrite a newer theme or an unmounted titlebar', async () => {
  const fixture = rendererFixture(); fixture.setColor('#ffffff');
  const [mount, synchronize] = fixture.render(); const unmount = mount(); synchronize(); await settle();
  fixture.setColor('#fce7f3'); fixture.render()[1](); await settle();
  fixture.requests[1].resolve(appearance('#fce7f3')); await settle();
  fixture.requests[0].resolve(appearance('#ffffff')); await settle();
  assert.deepEqual(fixture.changes.map(value => value.color), ['#fce7f3']);
  fixture.setColor('#212121'); fixture.render()[1](); await settle(); unmount();
  fixture.requests[2].resolve(appearance('#212121')); await settle();
  assert.equal(fixture.changes.length, 1);
});

test('native safe-area geometry and remaining viewport height stay scoped to the main caption', () => {
  const css = fs.readFileSync(new URL('../src/styles/workbenchLayout.css', import.meta.url), 'utf8');
  assert.match(css, /\.main-window-titlebar-content[^}]+env\(titlebar-area-x,[^}]+env\(titlebar-area-width,[^}]+app-region: drag/);
  assert.match(css, /\.workbench-window-chrome \{ height: calc\(100dvh - env\(titlebar-area-height, 32px\)\); \}/);
  assert.match(css, /\.workbench-window-chrome \.workbench-main \{ height: 100%; \}/);
});

test('caption and color probe cannot inherit reduced-motion transitions that expose the previous theme', () => {
  const css = fs.readFileSync(new URL('../src/styles/workbenchLayout.css', import.meta.url), 'utf8');
  for (const name of ['main-window-titlebar', 'main-window-titlebar-sample']) {
    const declarations = css.match(new RegExp('\\.' + name + ' \\{([^}]+)\\}'))?.[1];
    assert.match(declarations, /transition-property:\s*none\s*!important\s*;/);
  }
});
