import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';

const source = readFileSync(new URL('../src/components/PostFlashAcceptance.jsx', import.meta.url), 'utf8')
  .replace(/^import .+;\n/gm, '').replace('export default function', 'function');
const { code } = transformSync('PostFlashAcceptance.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } });
const props = { platform: 'mtk', firmwareId: 'image', job: { id: 'new', phase: 'written' },
  theme: { textMuted: '', input: '', button: { secondary: '' } } };
const base = { platform: 'mtk', firmwareId: 'image', jobId: 'new', runId: 'check', automatic: true,
  phase: 'waiting', checks: {}, boot: 'unknown', functional: 'unknown', adb: 'unknown' };

async function render(run) {
  const calls = [], slots = [], effects = [], buttons = {};
  let cursor = 0, reported;
  const context = {
    tr: key => key, useLocale() {}, isDarkTheme: () => false, SelectMenu: 'selection',
    window: { electronAPI: { firmwareAcceptance: async (platform, input) => {
      calls.push({ platform, ...input });
      return { ok: true, run, busy: run.phase === 'waiting' };
    } } },
    setTimeout() {}, clearTimeout() {},
    useEffect: effect => effects.push(effect),
    useState: value => {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = value;
      return [slots[slot], next => { slots[slot] = next; }];
    },
    jsx: (type, attrs, ...children) => {
      if (typeof type === 'function') return type(attrs);
      const label = children.flat(Infinity).filter(Boolean).join('');
      if (type === 'button') buttons[label] = attrs.onClick;
      return label;
    },
  };
  const panel = runInNewContext(code + '\nPostFlashAcceptance', context);
  const view = () => panel({ ...props, onAcceptance: row => { reported = row; } });
  view();
  for (const effect of effects.splice(0)) effect();
  await new Promise(resolve => setImmediate(resolve));
  cursor = 0;
  const text = view();
  effects[0]();
  return { calls, buttons, text, reported };
}

test('a pending check explains authorization and can be cancelled separately from writing', async () => {
  const ui = await render({ ...base, reason: 'unauthorized' });
  assert.match(ui.text, /请在设备上允许 USB 调试/);
  assert.doesNotMatch(ui.text, /验收通过/);
  assert.equal(ui.reported.phase, 'waiting');
  await ui.buttons['取消检查']();
  assert.deepEqual(ui.calls.map(row => row.action), ['state', 'cancel']);
  assert.equal(ui.calls[1].jobId, 'new');
});

test('boot, system version, standby and failed checks are visible; retry does not replay a write', async () => {
  const ui = await render({ ...base, phase: 'done', boot: 'pass', adb: 'pass', functional: 'fail',
    checks: { wake: { actual: 'Dozing' }, build: { actual: 'v1', status: 'observed' },
      android: { actual: '14', status: 'observed' }, packages: { status: 'fail' } } });
  for (const text of ['Android 14', 'v1', '待机', '部分检查未通过', '包管理服务 · 失败']) assert.ok(ui.text.includes(text));
  await ui.buttons['仅重新验收']();
  assert.deepEqual(ui.calls.map(row => row.action), ['state', 'recheck']);
  assert.equal(ui.calls[1].runId, 'check');
  assert.equal(ui.calls[1].suite, undefined);
});

test('previous jobs, firmware selections or platforms never populate the current result', async () => {
  for (const stale of [{ jobId: 'old' }, { firmwareId: 'old' }, { platform: 'rk' }]) {
    const ui = await render({ ...base, phase: 'done', functional: 'pass', ...stale });
    assert.doesNotMatch(ui.text, /验收通过/);
    assert.equal(ui.reported, null);
  }
});
