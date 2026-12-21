import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { titleBarSymbolColor } from '../electron/lib/main-titlebar-contrast.mjs';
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
  source = source.slice(0, source.indexOf('  if (!appearance) return null;')) + '  return { maximized, snapState };\n}';
  const refs = [], states = [], requests = [], changes = [], sentBounds = [];
  const layoutEffects = new Set(), frames = new Map();
  let frameId = 0;
  const windowListeners = new Map(), documentListeners = new Map();
  const document = { querySelector: () => ({}), visibilityState: 'visible',
    addEventListener: (event, listener) => documentListeners.set(event, listener), removeEventListener: event => documentListeners.delete(event) };
  let refIndex = 0, stateIndex = 0, effects = [], color = '#212121', listener, resize, resolutionChanged, snapshot;
  let rect = { right: 1154, top: 0, width: 46, height: 32 };
  const button = { isConnected: true, getBoundingClientRect: () => rect };
  const window = { innerWidth: 1200, devicePixelRatio: 1,
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener: (event, callback) => windowListeners.set(event, callback), removeEventListener: event => windowListeners.delete(event),
    matchMedia: () => ({
      addEventListener: (event, callback) => { assert.equal(event, 'change'); resolutionChanged = callback; },
      removeEventListener: (event, callback) => { assert.equal(event, 'change'); if (resolutionChanged === callback) resolutionChanged = null; }
    }),
    electronAPI: {
      initialMainTitleBar: initial,
      setMainTitleBarTheme: value => new Promise((resolve, reject) => requests.push({ value, resolve, reject })),
      onMainTitleBarState: callback => { listener = callback; return () => { listener = null; }; },
      setMainTitleBarMaximizeBounds: async bounds => { sentBounds.push(bounds && { ...bounds }); return true; },
    },
  };
  const component = vm.runInNewContext(source + '\nMainWindowTitleBar', {
    window, document, titleBarSymbolColor, sampleMainTitleBarColor: () => color,
    ResizeObserver: class {
      constructor(callback) { resize = callback; }
      observe(target) { assert.equal(target, button); }
      disconnect() { resize = null; }
    },
    useState: initialize => {
      const index = stateIndex++;
      if (!(index in states)) states[index] = initialize();
      return [states[index], value => {
        states[index] = typeof value === 'function' ? value(states[index]) : value;
        if (index === 0) changes.push(states[index]);
      }];
    },
    useRef: value => { const index = refIndex++; return refs[index] ||= { current: value }; },
    useLocale: () => 'zh-CN',
    useLayoutEffect: callback => { layoutEffects.add(callback); effects.push(callback); },
    useEffect: callback => effects.push(callback),
  });
  return {
    requests, changes, sentBounds, setColor: value => { color = value; },
    layoutEffects,
    frame() {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
    },
    state: () => ({ ...snapshot }),
    emitState: value => listener?.(value),
    resizeButton: value => { rect = value; resize?.(); },
    resizeWindow: value => { window.innerWidth = value; windowListeners.get('resize')?.(); },
    changeResolution: value => { window.devicePixelRatio = value; resolutionChanged?.(); },
    setVisible(visible) { document.visibilityState = visible ? 'visible' : 'hidden'; documentListeners.get('visibilitychange')?.(); },
    render(ready = true) {
      refIndex = stateIndex = 0; effects = [];
      snapshot = component({ theme: {}, ready });
      refs.at(-1).current = button;
      return effects;
    },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const appearance = color => ({ color, symbolColor: '#ffffff', height: 32 });

test('custom caption switches with the workspace before the native frame can brighten', async () => {
  const initial = { ...appearance('#212121'), customControls: true, maximized: true, snapState: 2 };
  const fixture = rendererFixture(initial);
  fixture.setColor('#ffffff');
  const [mount, synchronize] = fixture.render();
  assert.ok(fixture.layoutEffects.has(mount), 'the overlay must accept replies before passive effects');
  mount();
  assert.ok(fixture.layoutEffects.has(synchronize), 'custom caption must update before first paint');
  synchronize();
  assert.deepEqual({ ...fixture.changes.at(-1) }, { ...initial, color: '#ffffff', symbolColor: '#000000' });
  fixture.frame(); await settle();
  assert.equal(fixture.requests.length, 0, 'first light frame paints with the original dark border');
  fixture.frame(); await settle();
  assert.deepEqual(fixture.requests.map(item => item.value), ['#ffffff']);
  fixture.setColor('#212121');
  fixture.render()[1](); await settle();
  assert.deepEqual(fixture.requests.map(item => item.value), ['#ffffff', '#212121'], 'darkening does not wait');
  fixture.requests[0].resolve({ ...initial, color: '#ffffff', symbolColor: '#000000' }); await settle();
  assert.deepEqual({ ...fixture.changes.at(-1) }, initial);
});

test('rapid dark reversal and unmount cancel a queued light border, including after StrictMode replay', async () => {
  const initial = { ...appearance('#212121'), customControls: true };
  const fixture = rendererFixture(initial);
  fixture.setColor('#ffffff');
  let [mount, synchronize] = fixture.render();
  const unmount = mount(), cancel = synchronize();
  fixture.frame();
  cancel(); unmount();
  [mount, synchronize] = fixture.render();
  const dispose = mount(), cancelReplay = synchronize();
  fixture.frame(); await settle();
  assert.equal(fixture.requests.length, 0);
  cancelReplay();
  fixture.setColor('#212121');
  fixture.render()[1]();
  fixture.frame(); fixture.frame(); await settle();
  assert.deepEqual({ ...fixture.changes.at(-1) }, initial);
  assert.equal(fixture.requests.length, 0, 'the native border never left dark mode');
  fixture.setColor('#ffffff');
  const cancelLast = fixture.render()[1]();
  cancelLast(); dispose();
  fixture.frame(); fixture.frame(); await settle();
  assert.equal(fixture.requests.length, 0);
});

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

test('custom maximize state follows native events and stops updating after teardown', () => {
  const fixture = rendererFixture({ ...appearance('#212121'), customControls: true, maximized: true });
  const [, , subscribe] = fixture.render(); const unsubscribe = subscribe();
  assert.deepEqual(fixture.state(), { maximized: true, snapState: 0 });
  fixture.emitState({ maximized: false, snapState: 1 }); fixture.render();
  assert.deepEqual(fixture.state(), { maximized: false, snapState: 1 });
  fixture.emitState({ maximized: true, snapState: 2 }); fixture.render();
  assert.deepEqual(fixture.state(), { maximized: true, snapState: 2 });
  unsubscribe();
  fixture.emitState({ maximized: false, snapState: 0 }); fixture.render();
  assert.deepEqual(fixture.state(), { maximized: true, snapState: 2 });
});

test('maximize hit target measures CSS bounds and clears when hidden or detached', () => {
  const fixture = rendererFixture({ ...appearance('#212121'), customControls: true });
  const [, , , bind] = fixture.render(); const unbind = bind();
  assert.deepEqual(fixture.sentBounds.at(-1), { rightOffset: 46, top: 0, width: 46, height: 32 });
  fixture.resizeButton({ right: 1152, top: 1, width: 45, height: 31 });
  assert.deepEqual(fixture.sentBounds.at(-1), { rightOffset: 48, top: 1, width: 45, height: 31 });
  fixture.setVisible(false); assert.equal(fixture.sentBounds.at(-1), null);
  fixture.resizeWindow(1202); assert.equal(fixture.sentBounds.at(-1), null);
  fixture.setVisible(true);
  assert.deepEqual(fixture.sentBounds.at(-1), { rightOffset: 50, top: 1, width: 45, height: 31 });
  const beforeScale = fixture.sentBounds.length;
  fixture.changeResolution(1.25); fixture.changeResolution(1);
  assert.equal(fixture.sentBounds.length, beforeScale + 2, 'report again even when CSS geometry did not resize');
  unbind(); assert.equal(fixture.sentBounds.at(-1), null);
  const calls = fixture.sentBounds.length;
  fixture.setVisible(true); fixture.resizeWindow(1230); fixture.resizeButton({ right: 1184, top: 0, width: 46, height: 32 });
  fixture.changeResolution(2);
  assert.equal(fixture.sentBounds.length, calls);
});

test('custom controls do not drag and titlebar shadow cannot block the workspace', () => {
  const css = fs.readFileSync(new URL('../src/styles/workbenchLayout.css', import.meta.url), 'utf8');
  assert.match(css, /\.main-window-titlebar-controls, \.main-window-titlebar-control \{[^}]+app-region: no-drag/);
  assert.match(css, /\[data-custom-controls\]::after \{[^}]+pointer-events: none/);
  assert.match(css, /\[data-caption-tone="dark"\] \{ --caption-shadow:/);
  assert.match(css, /\.main-window-titlebar-control \{[^}]+width: 46px/);
  assert.match(css, /\.main-window-titlebar-control::before \{[^}]+border-radius:[^}]+pointer-events: none/);
  assert.match(css, /\.main-window-titlebar-control:focus-visible::before \{ outline: 2px/);
  assert.match(css, /\[data-snap-state="1"\]/);
  assert.match(css, /\[data-snap-state="2"\]/);
  const jsx = fs.readFileSync(new URL('../src/components/MainWindowTitleBar.jsx', import.meta.url), 'utf8');
  assert.match(jsx, /<span ref=\{sample\}[^>]+data-theme-preserve/, 'previous graphite scope cannot tint the new white probe');
  for (const action of ['minimize', 'toggle-maximize', 'close']) {
    assert.match(jsx, new RegExp(`data-caption-action="${action}"`));
    assert.match(jsx, new RegExp(`captionCommand\\('${action}'\\)`));
  }
  assert.match(jsx, /type=\{maximized \? 'restore' : 'maximize'\}/);
});

test('caption and color probe cannot inherit reduced-motion transitions that expose the previous theme', () => {
  const css = fs.readFileSync(new URL('../src/styles/workbenchLayout.css', import.meta.url), 'utf8');
  for (const name of ['main-window-titlebar', 'main-window-titlebar-sample']) {
    const declarations = css.match(new RegExp('\\.' + name + ' \\{([^}]+)\\}'))?.[1];
    assert.match(declarations, /transition-property:\s*none\s*!important\s*;/);
  }
});
