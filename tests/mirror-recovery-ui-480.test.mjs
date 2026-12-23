import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';

const nodes = node => !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : !node || typeof node !== 'object' ? '' : [node.props?.children].flat(Infinity).map(text).join(' ');
const theme = { text: '', textMuted: '', button: { secondary: '' } };
function component(name, translate, api) {
  const source = fs.readFileSync(new URL('../src/components/' + name + '.jsx', import.meta.url), 'utf8').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  const code = transformSync(name + '.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  let mounted, index;
  const view = vm.runInNewContext(code + '\n' + name, { useLocale() {}, window: { electronAPI: api },
    Loader2:'icon', RotateCcw:'icon', FileText:'icon', X:'icon', ScanLine:'icon', MonitorX:'icon',
    CircleCheck:'icon', CircleMinus:'icon', CircleAlert:'icon',
    useState(initial) {
      const slot = mounted.slots[index++] ??= { value: initial };
      return [slot.value, value => { slot.value = value; }];
    },
    useRef(initial) { return mounted.slots[index++] ??= { current: initial }; },
    tr: translate || ((value, args = {}) => value.replace(/\{(\d+)\}/g, (whole, key) => args[key] ?? whole)),
    jsx: (type, props, ...children) => {
      if (typeof type !== 'function') return { type, props: { ...props, children } };
      if (props.key != null && mounted?.key !== props.key) mounted = { key: props.key, slots: [] };
      return type({ ...props, children });
    },
  });
  return props => {
    index = 0;
    const tree = view(props);
    if (!tree) mounted = null;
    return tree;
  };
}
const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node).trim() === label);

test('only failed mirrors take up card space; active sessions and all profile states stay silent', () => {
  const View = component('DeviceMirrorStatus'), actions = [], device = { id: 'A', generation: 1, status: 'device' };
  const session = { id: 'session', deviceId: 'A', generation: 1, transport: 'adb', phase: 'running', readiness: 'texture' };
  const render = patch => View({ session: { ...session, ...patch }, device, theme,
    onRetry: mode => actions.push(mode), onDiagnostics: () => actions.push('diagnostic') });
  for (const phase of ['starting','unconfirmed','running']) {
    for (const profileStatus of ['none','available','saving','changed','saved','unavailable','error']) {
      for (const pictureConfirmed of [false,true]) assert.equal(render({ phase, profileStatus, pictureConfirmed }), null);
    }
  }
  assert.deepEqual(actions, []);
  assert.equal(render({ phase: 'failed', generation: 2 }), null);
  const failed = render({ phase: 'failed', profileStatus: 'saved' });
  assert.doesNotMatch(text(failed), /记住配置|忘记配置|已记住/);
  button(failed, '查看全局诊断').props.onClick();
  button(failed, '重试投屏').props.onClick();
  button(failed, '使用全局设置重试').props.onClick();
  assert.deepEqual(actions, ['diagnostic', 'remembered', 'global']);
  const exhausted = render({ phase: 'exited', exitCode: 1, profileStatus: 'available', globalFallback: true, readiness: 'none' });
  assert.match(text(exhausted), /已使用全局设置重试/);
  assert.equal(button(exhausted, '使用全局设置重试'), undefined);
  button(exhausted, '重试投屏').props.onClick();
  assert.equal(actions.at(-1), 'global');
});

test('successful Android and Harmony exits are hidden, but early exits and renderer failures can be dismissed', () => {
  const View = component('DeviceMirrorStatus'), dismissed = [];
  const device = { id: 'A', generation: 1, status: 'device' };
  const base = { id: 'previous-session', deviceId: 'A', generation: 1, phase: 'exited' };
  const render = session => View({ session, device, theme, onDismiss: id => dismissed.push(id) });
  const collapse = tree => nodes(tree).find(node => node.type === 'button' && node.props['aria-label'] === '收起');

  assert.equal(render({ ...base, reason: 'CLEAN_EXIT', exitCode: 0 }), null);
  assert.equal(render({ ...base, reason: 'WINDOW_CLOSED' }), null);
  assert.equal(render({ ...base, reason: 'USER_STOP' }), null);
  const early = render({ ...base, reason: 'EARLY_EXIT', exitCode: 0 });
  assert.match(text(early), /异常结束/);
  collapse(early).props.onClick();
  const crashed = render({ ...base, id: 'new-session', phase: 'failed', reason: 'WINDOW_CLOSED' });
  assert.match(text(crashed), /异常结束/);
  collapse(crashed).props.onClick();
  assert.deepEqual(dismissed, ['previous-session', 'new-session']);
  assert.equal(collapse(render({ ...base, phase: 'running' })), undefined);
});

function recovery(mirrorDiagnose, onRetry) {
  const View = component('DeviceMirrorStatus', null, { mirrorDiagnose });
  const device = { id:'A', generation:2, status:'device' };
  const session = { id:'s2', deviceId:'A', generation:2, transport:'adb', phase:'exited', reason:'ADB_SYNC_CLOSED',
    transferRetry:true, exitCode:1, readiness:'none' };
  return (patch, devicePatch) => View({ session:{ ...session, ...patch }, device:{ ...device, ...devicePatch }, onRetry });
}

test('closed push explains the last failure, checks only on demand, and never presents a healthy probe as a successful mirror', async () => {
  const calls = [];
  let complete;
  const render = recovery(request => {
    calls.push({ ...request });
    return new Promise(resolve => { complete = resolve; });
  }, mode => calls.push(mode));
  const initial = render();
  assert.match(text(initial), /文件传输通道已关闭/);
  assert.match(text(initial), /已自动重试 1 次/);
  assert.doesNotMatch(text(initial), /本次诊断/);
  assert.doesNotMatch(text(render({ globalFallback:true })), /已使用全局设置重试/);
  assert.deepEqual(calls, []);
  const check = button(initial, '一键诊断');
  const pending = check.props.onClick();
  await check.props.onClick();
  await button(initial, '重试投屏').props.onClick();
  assert.deepEqual(calls, [{ deviceId: 'A', sessionId: 's2' }]);
  assert.ok(button(render(), '正在诊断…').props.disabled);
  assert.ok(button(render(), '重试投屏').props.disabled);
  complete({ ok:true, connection:'ok', transfer:'ok', directory:'ok', reason:'NONE' });
  await pending;
  const result = render();
  assert.match(text(result), /文件传输通道已关闭.*本次诊断.*设备连接.*文件传输.*临时目录.*可重试投屏/);
  assert.doesNotMatch(text(result), /投屏成功|已恢复/);
  assert.equal(button(result, '重试投屏').props.disabled, false);
  assert.ok(button(result, '重新诊断'));
  assert.equal(calls.length, 1);
});

test('diagnostics and retries stay local to the selected online failure and ignore obsolete replies', async () => {
  let complete, calls = 0;
  const render = recovery(() => { calls++; return new Promise(resolve => { complete = resolve; }); }, () => calls++);
  assert.equal(button(render({ transport:'hdc' }), '一键诊断'), undefined);
  const offline = render({}, { status:'offline' });
  for (const label of ['一键诊断', '重试投屏']) {
    assert.ok(button(offline, label).props.disabled);
    await button(offline, label).props.onClick();
  }
  assert.equal(calls, 0);
  const pending = button(render(), '一键诊断').props.onClick();
  const next = { id:'s3', reason:'VIDEO_ENCODER', transferRetry:false };
  assert.match(text(render(next)), /视频编码失败/);
  complete({ ok:true, connection:'ok', transfer:'failed', directory:'unknown', reason:'ADB_PUSH_FAILED' });
  await pending;
  assert.doesNotMatch(text(render(next)), /本次诊断|自动重试|传输通道/);
  assert.equal(button(render(next), '一键诊断').props.disabled, false);
});

test('diagnostics distinguish permissions from connectivity and never print backend errors', async () => {
  let count = 0;
  const render = recovery(async () => {
    if (++count > 1) throw new Error('hidden stderr');
    return { ok:true, connection:'ok', transfer:'unknown', directory:'failed', reason:'ADB_WRITE_DENIED' };
  });
  await button(render(), '一键诊断').props.onClick();
  assert.match(text(render()), /设备连接.*正常.*文件传输.*未确认.*临时目录.*异常.*调试权限/);
  await button(render(), '重新诊断').props.onClick();
  assert.match(text(render()), /诊断未完成/);
  assert.doesNotMatch(text(render()), /hidden stderr|调试权限/);
  for (const [reason, expected] of [['ADB_TIMEOUT',/超时/],['ADB_STORAGE_FULL',/空间不足/],
    ['AUTHORIZATION',/授权/],['ADB_PUSH_FAILED',/未能传到设备/],['VIDEO_DECODER',/解码失败/]]) {
    assert.match(text(render({ id:reason, reason })), expected);
  }
});
