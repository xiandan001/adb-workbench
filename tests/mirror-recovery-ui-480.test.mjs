import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';

const nodes = node => !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : !node || typeof node !== 'object' ? '' : [node.props?.children].flat(Infinity).map(text).join(' ');
const theme = { text: '', textMuted: '', button: { secondary: '' } };
function component(name, translate) {
  const source = fs.readFileSync(new URL('../src/components/' + name + '.jsx', import.meta.url), 'utf8').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  const code = transformSync(name + '.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  return vm.runInNewContext(code + '\n' + name, { useLocale() {}, Loader2: 'icon', RotateCcw: 'icon', FileText: 'icon', Check: 'icon', X: 'icon',
    tr: translate || ((value, args = {}) => value.replace(/\{(\d+)\}/g, (whole, key) => args[key] ?? whole)), jsx: (type, props, ...children) => ({ type, props: { ...props, children } }) });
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
