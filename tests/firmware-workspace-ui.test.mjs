import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { firmwareDriverAction } from '../src/components/FirmwareWorkspaceState.js';
import { mount as mountDirect, button, copy } from './helpers/firmware-direct-ui-harness.mjs';

const source = readFileSync(new URL('../src/components/FirmwareWorkspaceState.js', import.meta.url), 'utf8')
  .replace(/^import .+;\n/gm, '').replaceAll('export function ', 'function ');
const flush = () => new Promise(resolve => setImmediate(resolve));

function mount(electronAPI, entryDevice, values = new Map()) {
  let cursor = 0;
  let props = { active: true, entryDevice };
  const slots = [], effects = [];
  const copied = [];
  const timers = new Set();
  function changed(old = [], next = []) {
    return old.length !== next.length || next.some((value, index) => !Object.is(value, old[index]));
  }
  const runtime = {
    tr: value => value,
    window: { electronAPI },
    localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
    navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
    setTimeout: callback => timers.add(callback) && callback,
    clearTimeout: callback => timers.delete(callback),
    useCallback(fn, deps) {
      const index = cursor++;
      if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { fn, deps };
      return slots[index].fn;
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || changed(previous.deps, deps)) effects.push(() => {
        previous?.cleanup?.();
        slots[index] = { deps, cleanup: effect() };
      });
    },
    useRef: value => (slots[cursor++] ??= { current: value }),
    useState(initial) {
      const slot = slots[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
    },
  };
  const model = runInNewContext(`(function(){${source};return { useFirmwareWorkspace, readFirmwarePlatform };})()`, runtime);
  const view = () => {
    cursor = 0;
    const value = model.useFirmwareWorkspace(props);
    for (const effect of effects.splice(0)) effect();
    for (const timer of Array.from(timers)) { timers.delete(timer); timer(); }
    return value;
  };
  view();
  return {
    view, model, copied,
    entry: next => { props = { ...props, entryDevice: next }; },
    active: next => { props = { ...props, active: next }; },
    unmount: () => slots.forEach(slot => slot?.cleanup?.()),
  };
}

const vendorStatus = state => ({ ok: true, state, devices: [], installer: { available: true }, tool: { available: true } });

test('the tools disclosure remembers both choices across platforms, page reentry and a fresh workspace', async () => {
  const storage = new Map();
  const api = { firmwareStatus: async () => vendorStatus('installed') };
  const key = 'firmware-workspace-tools-expanded';
  const ui = mount(api, { platformHint: 'rk', requestId: 'rk-start' }, storage);
  assert.equal(ui.view().supportExpanded, undefined);
  assert.equal(storage.has(key), false);
  ui.view().setSupportExpanded(true);
  assert.equal(storage.get(key), 'true');
  ui.view().changePlatform('mtk');
  assert.equal(ui.view().platform, 'mtk');
  assert.equal(ui.view().supportExpanded, true);
  ui.active(false);
  ui.view();
  ui.active(true);
  assert.equal(ui.view().supportExpanded, true);
  ui.unmount();

  const remounted = mount(api, { platformHint: 'rk', requestId: 'rk-remount' }, storage);
  assert.equal(remounted.view().platform, 'rk');
  assert.equal(remounted.view().supportExpanded, true);
  remounted.view().setSupportExpanded(false);
  assert.equal(storage.get(key), 'false');
  remounted.view().changePlatform('mtk');
  assert.equal(remounted.view().supportExpanded, false);
  remounted.unmount();

  const restarted = mount(api, undefined, new Map(storage));
  assert.equal(restarted.view().supportExpanded, false);
  await flush();
  restarted.unmount();
});

test('invalid or blocked tool disclosure storage leaves the default and the current session usable', () => {
  const key = 'firmware-workspace-tools-expanded';
  const malformed = mount({}, undefined, new Map([[key, 'not-a-boolean']]));
  assert.equal(malformed.view().supportExpanded, undefined);
  malformed.unmount();

  const blocked = mount({}, undefined, {
    get() { throw Error('storage blocked'); },
    set() { throw Error('storage blocked'); },
  });
  assert.equal(blocked.view().supportExpanded, undefined);
  blocked.view().setSupportExpanded(true);
  assert.equal(blocked.view().supportExpanded, true);
  blocked.view().setSupportExpanded(false);
  assert.equal(blocked.view().supportExpanded, false);
  blocked.unmount();
});

test('last firmware restoration is read-only, does not block the picker and cannot overwrite a new choice', async () => {
  let sendOld;
  const restoring = new Promise(resolve => { sendOld = resolve; });
  const calls = [];
  const ui = mount({
    firmwareStatus: async () => vendorStatus('installed'),
    firmwareRestoreFile: platform => { calls.push(['restore', platform]); return restoring; },
    firmwareChooseFile: async platform => { calls.push(['choose', platform]); return { ok: true, fileName: 'new.img' }; },
  });
  await flush();
  assert.equal(ui.view().restoringFile, true);
  assert.equal(ui.view().busy, '');
  assert.deepEqual(calls, [['restore', 'rk']]);
  await ui.view().act('file');
  assert.equal(ui.view().file.fileName, 'new.img');
  sendOld({ ok: true, fileName: 'old.img' });
  await flush();
  assert.equal(ui.view().restoringFile, false);
  assert.equal(ui.view().file.fileName, 'new.img');
  assert.deepEqual(calls, [['restore', 'rk'], ['choose', 'rk']]);
});

test('reselection launches a fresh check even at the same path; cancellation and late results cannot change the current file', async () => {
  const checks = [];
  const file = firmwareId => ({ ok: true, fileName: 'update.img', filePath: 'C:/firmware/update.img', firmwareId });
  let selected = file('first');
  const ui = mount({
    firmwareRestoreFile: async () => file('restored'),
    firmwareChooseFile: async () => selected,
    firmwareDirectValidateFile: (platform, { firmwareId }) => firmwareId === 'restored'
      ? Promise.resolve({ ok: true, modes: ['upgrade'] }) : new Promise(resolve => checks.push({ platform, firmwareId, resolve })),
    firmwareDirectArm: async () => assert.fail('Choosing a file must not arm a firmware job'),
  });
  await flush();
  assert.equal(ui.view().file.firmwareId, 'restored');
  assert.equal(ui.view().file.verification?.phase, 'passed');
  assert.equal(checks.length, 0);

  await ui.view().act('file');
  assert.equal(ui.view().busy, '', 'A content check does not lock the native picker');
  assert.equal(ui.view().file.firmwareId, 'first');
  assert.equal(ui.view().file.verification.phase, 'checking');
  assert.equal(checks[0].platform, 'rk');

  selected = { cancelled: true };
  await ui.view().act('file');
  assert.equal(ui.view().file.firmwareId, 'first');
  assert.equal(ui.view().file.verification.phase, 'checking');
  assert.equal(checks.length, 1);

  selected = file('second');
  await ui.view().act('file');
  assert.equal(ui.view().file.firmwareId, 'second');
  assert.equal(ui.view().file.filePath, file('first').filePath);
  assert.deepEqual(checks.map(check => check.firmwareId), ['first', 'second']);
  checks[1].resolve({ ok: true, modes: ['upgrade'] });
  await flush();
  assert.equal(ui.view().file.verification.phase, 'passed');
  assert.deepEqual(ui.view().file.verification.modes, ['upgrade']);
  checks[0].resolve({ ok: false, code: 'flash-firmware-content-unverified' });
  await flush();
  assert.equal(ui.view().file.firmwareId, 'second');
  assert.equal(ui.view().file.verification.phase, 'passed');

  selected = file('third');
  await ui.view().act('file');
  selected = { ok: false, code: 'missing-files', fileName: 'invalid.img' };
  await ui.view().act('file');
  assert.equal(ui.view().file.fileName, 'invalid.img');
  assert.equal(ui.view().file.verification, undefined);
  checks[2].resolve({ ok: true, modes: ['upgrade'] });
  await flush();
  assert.equal(ui.view().file.fileName, 'invalid.img');
  assert.equal(ui.view().file.verification, undefined);
  ui.unmount();
});

test('a replacement mismatch copies only its exact fingerprint and opens the tool only on an explicit request', async () => {
  const filePath = 'C:/download/merged/download_agent/flash.xml';
  const attempts = [];
  let number = 0;
  const ui = mount({
    firmwareStatus: async () => vendorStatus('installed'),
    firmwareChooseFile: async () => ({ ok: true, fileName: 'flash.xml', filePath, firmwareId: 'ticket-' + ++number }),
    firmwareDirectValidateFile: async (_platform, { firmwareId }) => firmwareId === 'ticket-1'
      ? { ok: false, code: 'flash-firmware-content-unverified', fingerprint: 'A'.repeat(64) }
      : { ok: false, code: 'flash-profile-no-match', fingerprint: 'B'.repeat(64) },
    firmwareOpenTool: async (...args) => { attempts.push(args); return { ok: true }; },
    firmwareDirectArm: () => assert.fail('A fingerprint handoff is not an in-app write'),
  }, { platformHint: 'mtk', requestId: 'replacement' });
  await flush();
  await ui.view().act('file');
  await flush();
  assert.equal(ui.view().file.verification.fingerprint, 'a'.repeat(64));
  assert.deepEqual(attempts, []);
  assert.deepEqual(ui.copied, []);
  await ui.view().act('copy-fingerprint');
  assert.deepEqual(ui.copied, ['a'.repeat(64)]);
  assert.equal(ui.view().notice, '固件指纹已复制');
  await ui.view().act('copy');
  assert.deepEqual(ui.copied, ['a'.repeat(64), filePath]);
  assert.deepEqual(attempts, []);
  await ui.view().act('vendor');
  assert.deepEqual(attempts, [['mtk']], 'The launcher receives no file path, target or write mode');
  await ui.view().act('file');
  await flush();
  assert.equal(ui.view().file.verification.fingerprint, undefined);
  await ui.view().act('copy-fingerprint');
  assert.deepEqual(ui.copied, ['a'.repeat(64), filePath]);
  ui.unmount();
});

test('restored MTK is validated automatically; mode cancellation and same-path replacement do not reuse approval', async () => {
  const calls = [], modes = ['download-only', 'format-all-download'];
  const file = firmwareId => ({ ok: true, fileName: 'flash.xml', filePath: 'C:/firmware/flash.xml', firmwareId });
  let approve = true, validationFingerprint = 'a'.repeat(64);
  const storage = new Map();
  const ui = mount({
    firmwareRestoreFile: async () => file('restored'),
    firmwareChooseFile: async () => file('replacement'),
    firmwareDirectValidateFile: async (platform, { firmwareId }) => {
      calls.push(['validate', platform, firmwareId]);
      return { ok: true, reviewRequired: true, modes, fingerprint: validationFingerprint, board: 'IFPD-G520' };
    },
    firmwareDirectReviewFile: async (platform, { firmwareId, mode }) => {
      calls.push(['review', platform, firmwareId, mode]);
      return approve ? { ok: true, mode } : { ok: false, cancelled: true };
    },
    firmwareDirectArm: async () => assert.fail('Reviewing is not starting'),
  }, { platformHint: 'mtk', requestId: 'restored-mtk' }, storage);
  await flush();
  assert.equal(ui.view().file.firmwareId, 'restored');
  assert.deepEqual(calls, [['validate', 'mtk', 'restored']]);
  assert.equal(await ui.view().act('review', 'download-only'), true);
  assert.deepEqual(calls, [['validate', 'mtk', 'restored'], ['review', 'mtk', 'restored', 'download-only']]);
  assert.equal(ui.view().file.verification.approvedMode, 'download-only');
  approve = false;
  assert.equal(await ui.view().act('review', 'format-all-download'), false);
  assert.equal(ui.view().file.verification.approvedMode, 'download-only');
  assert.deepEqual(calls.at(-1), ['review', 'mtk', 'restored', 'format-all-download']);
  approve = true;
  validationFingerprint = 'b'.repeat(64);
  assert.equal(await ui.view().act('review', 'format-all-download', { refresh: true, jobId: 'stale' }), true);
  assert.equal(ui.view().file.verification.approvedMode, 'format-all-download');
  assert.equal(ui.view().file.verification.reviewedJobId, 'stale');
  assert.equal(ui.view().file.verification.fingerprint, validationFingerprint);
  assert.deepEqual(calls.slice(-2), [['validate', 'mtk', 'restored'], ['review', 'mtk', 'restored', 'format-all-download']]);
  await ui.view().act('file');
  await flush();
  assert.equal(ui.view().file.filePath, file('restored').filePath);
  assert.equal(ui.view().file.verification.approvedMode, undefined);
  assert.deepEqual(calls.at(-1), ['validate', 'mtk', 'replacement']);
  assert.equal(storage.size, 0);
  ui.unmount();
});

test('leaving a restored MTK review before refreshed validation finishes never opens a late confirmation', async () => {
  let finishValidation;
  const validated = { ok: true, reviewRequired: true, modes: ['download-only'], fingerprint: 'a'.repeat(64), board: 'IFPD-G520' };
  let validations = 0;
  const ui = mount({
    firmwareRestoreFile: async () => ({ ok: true, fileName: 'flash.xml', firmwareId: 'restored' }),
    firmwareDirectValidateFile: () => ++validations === 1 ? Promise.resolve(validated) : new Promise(resolve => { finishValidation = resolve; }),
    firmwareDirectReviewFile: () => assert.fail('Left the page before review'),
  }, { platformHint: 'mtk', requestId: 'restored-mtk' });
  await flush();
  const review = ui.view().act('review', 'download-only', { refresh: true });
  assert.equal(ui.view().file.verification.phase, 'checking');
  assert.equal(validations, 2);
  ui.active(false);
  ui.view();
  finishValidation(validated);
  assert.equal(await review, false);
  assert.equal(ui.view().file.verification.approvedMode, undefined);
  ui.unmount();
});

for (const [platform, modes, fileName] of [
  ['mtk', ['download-only', 'format-all-download'], 'flash.xml'], ['rk', ['upgrade'], 'update.img'],
]) test(`${platform} quick checks validate restored and newly selected firmware without opening a separate review dialog`, async () => {
  const calls = [];
  let next = 0;
  let finish;
  const quickReview = { ok: true, reviewRequired: true, quickReview: true, modes, board: 'IFPD-G520' };
  const api = {
    firmwareStatus: async () => vendorStatus('installed'),
    firmwareRestoreFile: async () => ({ ok: true, fileName, firmwareId: 'restored' }),
    firmwareChooseFile: async () => ({ ok: true, fileName, filePath: 'C:/firmware/' + fileName, firmwareId: 'picked-' + ++next }),
    firmwareDirectValidateFile: (_platform, { firmwareId }) => {
      calls.push(firmwareId);
      if (firmwareId !== 'picked-2') return Promise.resolve(quickReview);
      return new Promise(resolve => { finish = resolve; });
    },
    firmwareDirectReviewFile: () => assert.fail('Quick check must not request a separate review'),
  };
  const ui = mount(api, { platformHint: platform, requestId: platform });
  await flush();
  assert.equal(ui.view().file.firmwareId, 'restored');
  assert.equal(ui.view().file.verification?.quickReview, true);
  assert.deepEqual(calls, ['restored']);
  await ui.view().act('file');
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.view().file.verification)), {
    phase: 'review-required', modes, board: 'IFPD-G520', quickReview: true,
  });

  await ui.view().act('file');
  assert.equal(ui.view().file.verification.phase, 'checking');
  await ui.view().act('file');
  await flush();
  finish({ ok: false, code: 'flash-firmware-changed' });
  await flush();
  assert.equal(ui.view().file.firmwareId, 'picked-3');
  assert.equal(ui.view().file.verification.quickReview, true);
  assert.deepEqual(calls, ['restored', 'picked-1', 'picked-2', 'picked-3']);

  assert.equal(await ui.view().act('review', modes.at(-1), { checkOnly: true, jobId: 'expired' }), true);
  assert.equal(ui.view().file.verification.reviewedJobId, 'expired');
  assert.equal(ui.view().file.verification.approvedMode, undefined);
  assert.equal(Object.hasOwn(ui.view().file.verification, 'fingerprint'), false);
  assert.deepEqual(calls, ['restored', 'picked-1', 'picked-2', 'picked-3', 'picked-3']);
  ui.unmount();
});

for (const [platform, mode] of [['mtk', 'download-only'], ['rk', 'upgrade']]) {
  test(`${platform} one explicit start joins the current selection check; no double submission`, async () => {
    const starts = [], checks = [];
    const result = { ok: true, reviewRequired: true, quickReview: true, modes: [mode], board: 'fixture' };
    const api = {
      firmwareChooseFile: async () => ({ ok: true, fileName: 'fixture', firmwareId: 'selected' }),
      firmwareDirectValidateFile: (_platform, ticket) => new Promise(resolve => checks.push({ ticket, resolve })),
      firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: [mode], [platform + 'FastReview']: true }),
      firmwareDirectArm: async (p, args) => { starts.push([p, copy(args)]); return { ok: true }; },
    };
    const ui = mount(api, { requestId: platform, platformHint: platform });
    const panel = mountDirect(api, { platform, onReviewFirmware: (mode, options) => ui.view().act('review', mode, options) });
    await ui.view().act('file');
    await flush();
    const click = () => button(panel.render(ui.view().file).tree, '准备上电自动刷机').props.onClick();
    assert.equal(ui.view().file.verification.phase, 'checking');
    const preparing = click();
    await click();
    assert.equal(checks.length, 1);
    assert.equal(starts.length, 0);
    checks[0].resolve(result);
    await preparing;
    assert.deepEqual(starts, [[platform, { firmwareId: 'selected', mode, coldStart: true }]]);
    if (platform === 'mtk') {
      const next = click();
      assert.equal(checks.length, 2, 'renew identity after hard link use');
      checks[1].resolve(result);
      await next;
      assert.equal(starts.length, 2);
    }
    ui.unmount();
  });
}

test('RK recent file receives fresh verification and review only for whole-package upgrade', async () => {
  const calls = [];
  const ui = mount({
    firmwareRestoreFile: async () => ({ ok: true, fileName: 'update.img', firmwareId: 'restored-rk' }),
    firmwareDirectValidateFile: async (platform, { firmwareId }) => {
      calls.push(['validate', platform, firmwareId]);
      return { ok: true, reviewRequired: true, modes: ['upgrade', 'download-only'], fingerprint: 'c'.repeat(64), board: 'RK board' };
    },
    firmwareDirectReviewFile: async (platform, { firmwareId, mode }) => {
      calls.push(['review', platform, firmwareId, mode]);
      return { ok: true, mode };
    },
    firmwareDirectArm: () => assert.fail('Reviewing is not starting'),
  }, { platformHint: 'rk', requestId: 'restored-rk' });
  await flush();
  assert.deepEqual(calls, [['validate', 'rk', 'restored-rk']]);
  assert.equal(await ui.view().act('review', 'download-only'), false);
  assert.deepEqual(calls, [['validate', 'rk', 'restored-rk']]);
  assert.equal(await ui.view().act('review', 'upgrade'), true);
  assert.deepEqual(calls, [['validate', 'rk', 'restored-rk'], ['review', 'rk', 'restored-rk', 'upgrade']]);
  assert.deepEqual(ui.view().file.verification.modes, ['upgrade']);
  assert.equal(ui.view().file.verification.approvedMode, 'upgrade');
  ui.unmount();
});

test('driver action preserves installation and offers reinstallation for known installed packages only', () => {
  const status = state => ({ state, installer: { canChoose: true } });
  for (const state of ['installed', 'bound']) assert.equal(firmwareDriverAction(status(state)), 'reinstall');
  assert.equal(firmwareDriverAction({ ...status('problem'), driverPackage: { inf: 'rockusb.inf' } }), 'reinstall');
  for (const state of ['missing', 'problem']) assert.equal(firmwareDriverAction(status(state)), 'install');
  assert.equal(firmwareDriverAction(status('unknown')), null);
  assert.equal(firmwareDriverAction(status('installed'), 'probe failed'), null);
  assert.equal(firmwareDriverAction({ state: 'installed', installer: { available: false } }), null);
});

test('the card hint applies once and explicit changes keep platform firmware selections separate', async () => {
  const selected = [];
  let cancel = false;
  const ui = mount({
    firmwareStatus: async () => vendorStatus('installed'),
    firmwareChooseFile: async platform => { selected.push(platform); return cancel ? { cancelled: true } : { ok: true, fileName: platform }; },
  }, { platformHint: 'mtk', requestId: 'card-a' });
  await flush();
  assert.equal(ui.view().platform, 'mtk');
  await ui.view().act('file');
  ui.view().changePlatform('rk');
  assert.equal(ui.view().platform, 'rk');
  assert.equal(ui.model.readFirmwarePlatform(), 'rk');
  await ui.view().act('file');
  ui.view().changePlatform('mtk');
  cancel = true;
  await ui.view().act('file');
  assert.equal(ui.view().file.fileName, 'mtk');
  assert.deepEqual(selected, ['mtk', 'rk', 'mtk']);
  ui.entry({ platformHint: 'rk', requestId: 'card-b' });
  assert.equal(ui.view().file.fileName, 'rk');
  ui.unmount();
});

test('a single install operation rechecks driver state and does not call the vendor tool', async () => {
  const actions = [];
  let state = 'missing';
  let release;
  const ui = mount({
    firmwareStatus: async () => { actions.push('check'); return vendorStatus(state); },
    firmwareInstallDriver: async () => { actions.push('install'); return new Promise(resolve => { release = resolve; }); },
    firmwareOpenTool: async () => { actions.push('open'); return { ok: true }; },
  });
  await flush();
  assert.equal(ui.view().status.state, 'missing');
  const install = ui.view().act('install');
  assert.equal(ui.view().busy, 'install');
  await ui.view().act('vendor');
  state = 'installed';
  release({ ok: true, code: 'restart-required' });
  await install;
  assert.equal(ui.view().busy, '');
  assert.equal(ui.view().status.state, 'installed');
  assert.match(ui.view().notice, /重启/);
  assert.deepEqual(actions, ['check', 'install', 'check']);
  ui.unmount();
});

test('vendor tool opens with no selected firmware or connected device and launch errors stay inline', async () => {
  const actions = [];
  let response = { ok: false, error: 'vendor launch error' };
  const ui = mount({
    firmwareStatus: async () => vendorStatus('installed'),
    firmwareOpenTool: async platform => { actions.push(platform); return response; },
  });
  await flush();
  assert.equal(ui.view().file, undefined);
  assert.equal(ui.view().status.devices.length, 0);
  await ui.view().act('vendor');
  assert.equal(ui.view().error, 'vendor launch error');
  response = { ok: true };
  await ui.view().act('vendor');
  assert.equal(ui.view().notice, '厂商工具已打开');
  assert.equal(ui.view().error, '');
  assert.deepEqual(actions, ['rk', 'rk']);
  ui.unmount();
});

test('uses the post-install probe without a second query and identifies an untrusted tool', async () => {
  let checks = 0;
  const ui = mount({
    firmwareStatus: async () => { checks += 1; return vendorStatus('missing'); },
    firmwareInstallDriver: async () => ({ ok: true, status: vendorStatus('bound') }),
    firmwareOpenTool: async () => ({ ok: false, code: 'untrusted-package' }),
  });
  await flush();
  await ui.view().act('install');
  assert.equal(ui.view().status.state, 'bound');
  assert.equal(checks, 1);
  await ui.view().act('vendor');
  assert.match(ui.view().error, /校验未通过/);
  ui.unmount();
});

test('reinstallation reuses the current platform and accepts the fresh probe without a second scan', async () => {
  const calls = [];
  let finish;
  const installing = new Promise(resolve => { finish = resolve; });
  const ui = mount({
    firmwareStatus: async platform => { calls.push(['probe', platform]); return vendorStatus('installed'); },
    firmwareInstallDriver: async platform => {
      calls.push(['install', platform]);
      return installing;
    },
  }, { platformHint: 'mtk', requestId: 'reinstall-a' });
  await flush();
  assert.equal(firmwareDriverAction(ui.view().status), 'reinstall');
  ui.view().setConfirm(true);
  assert.equal(ui.view().confirm, true);
  const operation = ui.view().act('install');
  assert.equal(ui.view().confirm, false);
  assert.equal(ui.view().busy, 'install');
  ui.view().setConfirm(true);
  assert.equal(ui.view().confirm, false);
  await ui.view().act('install');
  ui.view().changePlatform('rk');
  assert.equal(ui.view().platform, 'mtk');
  finish({ ok: true, status: vendorStatus('bound') });
  await operation;
  assert.equal(ui.view().confirm, false);
  assert.equal(ui.view().busy, '');
  assert.equal(ui.view().status.state, 'bound');
  assert.deepEqual(calls, [['probe', 'mtk'], ['install', 'mtk']]);
  ui.unmount();
});

test('cancelled or failed MTK reinstallation clears the pending state and leaves no stale confirmation', async () => {
  const outcomes = [{ cancelled: true }, { ok: false, code: 'install-failed' }, Error('installer quit unexpectedly')];
  for (const outcome of outcomes) {
    const ui = mount({
      firmwareStatus: async () => vendorStatus('installed'),
      firmwareInstallDriver: async () => {
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    }, { platformHint: 'mtk', requestId: 'reinstall-outcome' });
    await flush();
    ui.view().setConfirm(true);
    const operation = ui.view().act('install');
    assert.equal(ui.view().confirm, false);
    assert.equal(ui.view().busy, 'install');
    await operation;
    assert.equal(ui.view().confirm, false);
    assert.equal(ui.view().busy, '');
    ui.view().setConfirm(true);
    assert.equal(ui.view().confirm, true, 'The next explicit attempt may open a fresh confirmation');
    ui.unmount();
  }
});

test('page reentry reuses status and only an explicit refresh forces a new driver probe', async () => {
  const calls = [];
  const ui = mount({
    firmwareStatus: async (platform, force) => { calls.push([platform, force]); return vendorStatus('installed'); },
  });
  await flush();
  ui.view();
  ui.active(false);
  ui.view();
  ui.active(true);
  ui.view();
  assert.deepEqual(calls, [['rk', false]]);
  ui.view().changePlatform('mtk');
  ui.view();
  await flush();
  assert.deepEqual(calls, [['rk', false], ['mtk', false]]);
  await ui.view().refresh();
  assert.deepEqual(calls.at(-1), ['mtk', true]);
  ui.view().changePlatform('rk');
  ui.view();
  assert.deepEqual(calls.at(-1), ['rk', false]);
  await flush();
  ui.view().changePlatform('mtk');
  ui.view();
  assert.equal(calls.length, 4);
  ui.unmount();
});

test('the single vendor button selects tools only when needed and never opens after a cancelled picker', async () => {
  const calls = [];
  let picked = { cancelled: true };
  let opened = { ok: true };
  const ui = mount({
    firmwareStatus: async () => ({ ...vendorStatus('installed'), tool: { available: false } }),
    firmwareChooseTools: async () => { calls.push('pick'); return picked; },
    firmwareOpenTool: async () => { calls.push('open'); return opened; },
  });
  await flush();
  await ui.view().act('vendor');
  assert.deepEqual(calls, ['pick']);
  picked = vendorStatus('installed');
  await ui.view().act('vendor');
  assert.deepEqual(calls, ['pick', 'pick', 'open']);
  await ui.view().act('vendor');
  assert.deepEqual(calls.slice(-2), ['open', 'open']);
  opened = { ok: false, code: 'tool-unavailable' };
  await ui.view().act('vendor');
  assert.equal(ui.view().status.tool.available, false);
  picked = { cancelled: true };
  await ui.view().act('vendor');
  assert.equal(calls.at(-1), 'pick');
  ui.unmount();
});

test('clearing expired files invalidates both cached platforms without restoring another choice', async () => {
  const restored = [], cleared = [];
  const ui = mount({
    firmwareRestoreFile: async type => {
      restored.push(type);
      return { ok:false, fileName:type+'.img', recentId:type, code:'file-unavailable' };
    },
    firmwareClearInvalid: async ids => { cleared.push([...ids]); return { ok:true, removed:ids }; },
  });
  await flush();
  ui.view().changePlatform('mtk');
  ui.view();
  await flush();
  assert.equal(ui.view().file.recentId, 'mtk');
  await ui.view().act('clear', ['rk']);
  assert.equal(ui.view().file.recentId, 'mtk');
  await ui.view().act('clear');
  assert.equal(ui.view().file, null);
  ui.view().changePlatform('rk');
  assert.equal(ui.view().file, null);
  ui.active(false); ui.view(); ui.active(true); ui.view();
  await flush();
  assert.deepEqual(restored, ['rk', 'mtk']);
  assert.deepEqual(cleared, [['rk'], ['mtk']]);
  ui.unmount();
});

test('failed cleanup keeps the warning retryable; transient picker errors can be dismissed locally', async () => {
  const ui = mount({
    firmwareChooseFile: async () => ({ok:false,code:'unsupported-format',fileName:'bad.xml'}),
    firmwareRestoreFile: async () => ({ok:false,fileName:'old.img',recentId:'old'}),
    firmwareClearInvalid: async () => ({ok:false}),
  });
  await flush();
  await ui.view().act('clear');
  assert.equal(ui.view().file.fileName,'old.img');
  assert.match(ui.view().error,/清除失败/);
  await ui.view().act('file');
  assert.equal(ui.view().file.fileName,'bad.xml');
  await ui.view().act('clear');
  assert.equal(ui.view().file,null);
  assert.equal(ui.view().error,'');
  ui.unmount();
});

test('clearing a usable package detaches only its own receipt and ignores late validation', async () => {
  const checks = Promise.withResolvers(), calls = [];
  let fail=false;
  const ui=mount({
    firmwareRestoreFile:async type=>({ok:true,fileName:type+'.img',recentId:type,firmwareId:type+'-receipt'}),
    firmwareDirectValidateFile:()=>checks.promise,
    firmwareClearRecent:async (id, receipt)=>{
      calls.push([id,receipt]);
      return fail?{ok:false}:{ok:true,removed:[id]};
    },
    firmwareClearInvalid:()=>assert.fail('a valid selection is not a stale-file batch'),
  });
  await flush();
  ui.view().changePlatform('mtk');
  ui.view();
  await flush();
  await ui.view().act('clear','backup');
  assert.equal(ui.view().file.firmwareId,'mtk-receipt');
  await ui.view().act('clear','rk');
  assert.equal(ui.view().file.firmwareId,'mtk-receipt');
  fail=true;
  await ui.view().act('clear');
  assert.match(ui.view().error,/清除失败/);
  assert.equal(ui.view().file.firmwareId,'mtk-receipt');
  fail=false;
  await ui.view().act('clear');
  checks.resolve({ok:true,modes:['upgrade']});
  await flush();
  assert.equal(ui.view().file,null);
  ui.view().changePlatform('rk');
  assert.equal(ui.view().file,null);
  assert.deepEqual(calls,[['backup',undefined],['rk','rk-receipt'],['mtk','mtk-receipt'],['mtk','mtk-receipt']]);
  ui.unmount();
});

test('clearing the recent list once leaves the active file selected, including on retry', async () => {
  let calls = 0;
  const pending = Promise.withResolvers();
  const ui = mount({
    firmwareRestoreFile:async()=>({ok:true,fileName:'valid.img',recentId:'one',firmwareId:'active'}),
    firmwareClearAllRecent:async()=>++calls === 1 ? pending.promise : {ok:true},
    firmwareClearRecent:()=>assert.fail('must not clear the active receipt'),
  });
  await flush();
  const clear = () => ui.view().act('clear',undefined,{allRecent:true});
  const current = ui.view().file;
  const first = clear();
  await clear();
  assert.equal(calls,1);
  pending.resolve({ok:false});
  assert.equal(await first,false);
  assert.match(ui.view().error,/清除失败/);
  assert.equal(ui.view().file,current);
  assert.equal(await clear(),true);
  assert.equal(ui.view().error,'');
  assert.equal(ui.view().file,current);
  ui.unmount();
});
