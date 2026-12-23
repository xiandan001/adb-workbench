import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { button, copy, flush, modeOptions, mount, nodes, readyFile, text } from './helpers/firmware-direct-ui-harness.mjs';

for (const platform of ['rk', 'mtk']) test(`${platform} only prepares a new power-on event, regardless of a device-card hint or saved target`, async () => {
  const mode = platform === 'rk' ? 'upgrade' : 'download-only';
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: [mode], job: null,
      savedTarget: { label: 'Earlier board', port: 'COM99' } }),
    firmwareDirectArm: async (vendor, payload) => { calls.push([vendor, copy(payload)]); return { ok: true }; },
    firmwareDirectRegisterTarget: () => assert.fail('registration is not a power-on action'),
    firmwareDirectEnterLoader: () => assert.fail('must not reboot an ADB device'),
  }, { platform, targetHint: 'other-board' });
  await flush();
  const tree = app.render().tree;
  assert.deepEqual(calls, []);
  assert.doesNotMatch(text(tree), /更换目标|登记当前 USB 目标|Earlier board|COM99|进入刷机模式|当前 USB 设备/);
  const prepare = button(tree, '准备上电自动刷机');
  assert.ok(prepare && !prepare.props.disabled);
  prepare.props.onClick(); await flush();
  assert.deepEqual(calls, [[platform, { firmwareId: readyFile.firmwareId, mode, coldStart: true }]]);
});

test('unverified profiles offer only the vendor fallback and no start action', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: false, modes: [], job: null }),
    firmwareDirectArm: async () => { calls.push('arm'); },
  });
  await flush();
  const { tree } = app.render();
  assert.match(text(tree), /尚未开放直刷，请使用厂商工具/);
  assert.equal(button(tree, '开始刷机'), undefined);
  assert.deepEqual(calls, []);
  const workspace = readFileSync(new URL('../src/components/FirmwareWorkspace.jsx', import.meta.url), 'utf8');
  assert.match(workspace, /打开厂商工具/);
});

test('pre-write firmware rejections say the flash did not start, not that a write failed', async () => {
  const cases = [
    ['flash-firmware-content-unverified', /整包内容与已验收的直刷版本不一致/],
    ['flash-profile-no-match', /尚未完成应用内直刷验收/],
  ];
  for (const [code, detail] of cases) {
    const calls = [];
    const app = mount({
      firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: null }),
      firmwareDirectArm: async () => {
        calls.push('arm');
        return { ok: false, job: { id: 'job', firmwareId: readyFile.firmwareId, phase: 'failed', coldStart: true, code } };
      },
    }, { targetHint: null });
    await flush();
    button(app.render().tree, '准备上电自动刷机').props.onClick();
    await flush();
    const tree = app.render().tree;
    assert.match(text(tree), /未开始刷机：固件校验未通过/);
    assert.doesNotMatch(text(tree), /刷机未完成|正在写入固件/);
    assert.match(text(nodes(tree).find(node => node.props.role === 'alert')), detail);
    assert.deepEqual(calls, ['arm']);
  }

  const failedWrite = mount({
    firmwareDirectState: async () => ({
      ok: true, enabled: true, powerOnOnly: true, modes: modeOptions,
      job: { id: 'job', firmwareId: readyFile.firmwareId, phase: 'failed', code: 'flash-completion-unconfirmed' },
    }),
  });
  await flush();
  const tree = failedWrite.render().tree;
  assert.match(text(tree), /刷机未完成/);
  assert.doesNotMatch(text(tree), /未开始刷机：固件校验未通过/);
});

test('a failed MTK transfer shows the last partition, not a total, and never retries by itself', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({
      ok: true, enabled: true, powerOnOnly: true, modes: modeOptions,
      job: { id: 'old', firmwareId: readyFile.firmwareId, phase: 'failed', mode: 'format-all-download',
        progressStage: 'writing', part: 23, total: 24, partPercent: 27, code: 'flash-mtk-receive-timeout' },
    }),
    firmwareDirectArm: async () => { calls.push('arm'); return { ok: false, code: 'flash-reconcile-required' }; },
  });
  await flush();
  const tree = app.render().tree;
  assert.match(text(tree), /上次写入：分区 23\/24 · 27%/);
  assert.match(text(tree), /等待设备响应超时或传输中断.*USB.*供电/);
  assert.match(text(tree), /可能已清空.*不要重复格式化/);
  assert.equal(nodes(tree).some(node => node.props.role === 'progressbar'), false);
  assert.deepEqual(calls, []);
  const prepare = button(tree, '准备上电自动刷机');
  assert.equal(prepare.props.disabled, false);
  prepare.props.onClick();
  await flush();
  const notice = text(app.render().tree);
  assert.match(notice, /上次刷机待核对.*厂商工具已退出.*重新准备/);
  assert.doesNotMatch(notice, /已有刷机任务在运行/);
  assert.deepEqual(calls, ['arm']);
});

test('a failed MTK download without partition data does not imply formatting or invent a progress value', async () => {
  const app = mount({
    firmwareDirectState: async () => ({
      ok: true, enabled: true, powerOnOnly: true, modes: modeOptions,
      job: { id: 'old', firmwareId: readyFile.firmwareId, phase: 'failed', mode: 'download-only',
        progressStage: 'writing', code: 'flash-mtk-write-failed' },
    }),
  });
  await flush();
  const notice = text(app.render().tree);
  assert.match(notice, /厂商工具报告写入失败.*固件可能不完整/);
  assert.doesNotMatch(notice, /上次写入：|可能已清空|等待设备响应超时/);
});

test('a new ticket suppresses the old job while revalidation blocks starting until the chosen mode passes', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({
      ok: true, enabled: true, powerOnOnly: true, modes: modeOptions,
      job: { id: 'job', firmwareId: readyFile.firmwareId, phase: 'failed', code: 'flash-platform-mismatch' },
    }),
    firmwareDirectArm: async (platform, payload) => { calls.push([platform, copy(payload)]); return { ok: true }; },
  });
  await flush();
  assert.match(text(app.render().tree), /当前选择与固件或设备的刷机平台不匹配/);

  const replacement = verification => ({ ...readyFile, firmwareId: 'replacement-receipt', verification });
  const widget = (tree, phase) => nodes(tree).find(node => node.props['data-firmware-verification'] === phase);
  const checking = app.render(replacement({ phase: 'checking' })).tree;
  assert.doesNotMatch(text(checking), /当前选择与固件或设备的刷机平台不匹配/);
  assert.match(text(widget(checking, 'checking')), /正在重新校验整包固件，尚未写入设备/);
  assert.equal(button(checking, '准备上电自动刷机').props.disabled, true);
  button(checking, '准备上电自动刷机').props.onClick();

  const failed = app.render(replacement({ phase: 'failed', code: 'flash-firmware-content-unverified' })).tree;
  assert.match(text(widget(failed, 'failed')), /整包内容与已验收的直刷版本不一致/);
  assert.equal(button(failed, '准备上电自动刷机').props.disabled, true);
  button(failed, '准备上电自动刷机').props.onClick();
  assert.deepEqual(calls, []);

  const verified = replacement({ phase: 'passed', modes: ['firmware-upgrade'] });
  const invalidMode = app.render(verified).tree;
  assert.match(text(widget(invalidMode, 'passed')), /该固件不支持当前选择的直刷模式/);
  assert.equal(button(invalidMode, '准备上电自动刷机').props.disabled, true);
  nodes(invalidMode).find(node => node.props.ariaLabel === '刷机模式').props.onChange('firmware-upgrade');
  const approvedMode = app.render(verified).tree;
  assert.equal(button(approvedMode, '准备上电自动刷机').props.disabled, false);
  assert.deepEqual(calls, []);
  button(approvedMode, '准备上电自动刷机').props.onClick();
  await flush();
  assert.deepEqual(calls, [['mtk', { firmwareId: 'replacement-receipt', mode: 'firmware-upgrade', coldStart: true }]]);
});

test('MTK requires an explicit review of the current file and mode before a separate arm click', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: null, sessionReviewRequired: true }),
    firmwareDirectArm: async (platform, payload) => { calls.push(['arm', platform, copy(payload)]); return { ok: true }; },
  }, { targetHint: null, onReviewFirmware: (mode, options) => calls.push(['review', mode, copy(options)]) });
  await flush();
  const restored = app.render().tree;
  assert.equal(button(restored, '核对本次固件').props.disabled, false);
  assert.equal(button(restored, '准备上电自动刷机').props.disabled, true);
  button(restored, '准备上电自动刷机').props.onClick();
  assert.deepEqual(calls, []);

  const verification = { phase: 'review-required', modes: modeOptions, board: 'IFPD-G520', fingerprint: 'a'.repeat(64) };
  const unreviewed = app.render({ ...readyFile, verification }).tree;
  assert.match(text(unreviewed), /目标板卡：IFPD-G520/);
  assert.match(text(unreviewed), /aaaaaaaaaaaa…/);
  assert.doesNotMatch(text(unreviewed), new RegExp('a'.repeat(64)));
  button(unreviewed, '核对本次固件').props.onClick();
  assert.deepEqual(calls, [['review', 'download-only', { refresh: false }]]);
  const approved = { ...readyFile, verification: { ...verification, approvedMode: 'download-only' } };
  const ready = app.render(approved).tree;
  assert.match(text(ready), /已确认本次固件及刷机模式/);
  assert.equal(button(ready, '准备上电自动刷机').props.disabled, false);
  nodes(ready).find(node => node.props.ariaLabel === '刷机模式').props.onChange('format-all-download');
  const switched = app.render(approved).tree;
  assert.match(text(switched), /格式化后下载会先清除存储/);
  assert.equal(button(switched, '准备上电自动刷机').props.disabled, true);
  button(switched, '准备上电自动刷机').props.onClick();
  assert.deepEqual(calls, [['review', 'download-only', { refresh: false }]]);
  nodes(switched).find(node => node.props.ariaLabel === '刷机模式').props.onChange('download-only');

  const replacement = app.render({ ...readyFile, firmwareId: 'new-file-receipt', verification }).tree;
  assert.equal(button(replacement, '准备上电自动刷机').props.disabled, true);
  button(app.render(approved).tree, '准备上电自动刷机').props.onClick();
  await flush();
  assert.deepEqual(calls[1], ['arm', 'mtk', { firmwareId: readyFile.firmwareId, mode: 'download-only', coldStart: true }]);
});

test('stale MTK job evidence prompts rechecking and cannot block the new review of the same ticket', async () => {
  const calls = [];
  const job = { id: 'stale-job', phase: 'failed', firmwareId: readyFile.firmwareId, code: 'flash-firmware-changed' };
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job, sessionReviewRequired: true }),
  }, { targetHint: null, onReviewFirmware: (mode, options) => calls.push([mode, copy(options)]) });
  await flush();
  const verification = { phase: 'review-required', modes: modeOptions, board: 'IFPD-G520', fingerprint: 'a'.repeat(64), approvedMode: 'download-only' };
  const stale = app.render({ ...readyFile, verification }).tree;
  assert.match(text(stale), /本次核对已失效/);
  assert.equal(button(stale, '准备上电自动刷机').props.disabled, true);
  button(stale, '核对本次固件').props.onClick();
  assert.deepEqual(calls, [['download-only', { refresh: true, jobId: job.id }]]);
  const renewed = app.render({ ...readyFile, verification: { ...verification, reviewedJobId: job.id } }).tree;
  assert.doesNotMatch(text(renewed), /本次核对已失效|刷机未完成/);
  assert.equal(button(renewed, '准备上电自动刷机').props.disabled, false);
});

test('MTK quick check permits an explicit one-step arm without a separate approval click or fingerprint', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: null,
      sessionReviewRequired: true, mtkFastReview: true }),
    firmwareDirectArm: async (platform, payload) => {
      calls.push(['arm', platform, copy(payload)]);
      return { ok: true, job: { id: 'stale-quick', phase: 'failed', firmwareId: payload.firmwareId, code: 'flash-firmware-changed' } };
    },
  }, { targetHint: null, onReviewFirmware: (mode, options) => calls.push(['check', mode, copy(options)]) });
  await flush();
  assert.equal(app.render().direct.mtkFastReview, true);
  assert.equal(button(app.render().tree, '检查固件'), undefined);
  assert.equal(button(app.render().tree, '准备上电自动刷机').props.disabled, false);
  const checking = app.render({ ...readyFile, verification: { phase: 'checking' } }).tree;
  assert.match(text(checking), /正在检查固件及依赖文件/);
  assert.doesNotMatch(text(checking), /重新校验整包固件/);
  assert.equal(button(checking, '准备上电自动刷机').props.disabled, false);

  const file = { ...readyFile, verification: { phase: 'review-required', quickReview: true,
    modes: ['download-only', 'format-all-download'], board: 'IFPD-G520' } };
  const checked = app.render(file).tree;
  assert.match(text(checked), /固件结构及依赖已检查/);
  assert.doesNotMatch(text(checked), /SHA-256|整包校验|尚未开始等待上电，请先核对本次固件/);
  assert.equal(button(checked, '核对本次固件'), undefined);
  assert.equal(button(checked, '准备上电自动刷机').props.disabled, false);
  assert.deepEqual(calls, []);

  nodes(checked).find(node => node.props.ariaLabel === '刷机模式').props.onChange('firmware-upgrade');
  assert.equal(button(app.render(file).tree, '准备上电自动刷机').props.disabled, true);
  nodes(checked).find(node => node.props.ariaLabel === '刷机模式').props.onChange('format-all-download');
  const format = app.render(file).tree;
  assert.match(text(format), /格式化后下载会先清除存储/);
  button(format, '准备上电自动刷机').props.onClick();
  await flush();
  assert.deepEqual(calls, [['arm', 'mtk', { firmwareId: file.firmwareId, mode: 'format-all-download', coldStart: true }]]);

  const stale = app.render(file).tree;
  assert.equal(button(stale, '准备上电自动刷机').props.disabled, false);
  assert.match(text(stale), /自动重新检查当前固件/);
  assert.equal(button(stale, '重新检查固件'), undefined);
  await button(stale, '准备上电自动刷机').props.onClick();
  assert.deepEqual(calls[1], ['check', 'format-all-download', { refresh: true, jobId: 'stale-quick', checkOnly: true }]);
  const fresh = app.render({ ...file, verification: { ...file.verification, reviewedJobId: 'stale-quick' } }).tree;
  assert.equal(button(fresh, '准备上电自动刷机').props.disabled, false);
  assert.deepEqual(calls.map(call => call[0]), ['arm', 'check']);
});

test('the local power-on button labels the active board and file even while structural checks are pending', async()=>{
  const app=mount({firmwareDirectState:async()=>({ok:true,enabled:true,powerOnOnly:true,powerBoard:'DemoBoard',modes:['upgrade'],rkFastReview:true,job:null})},{platform:'rk'});
  await flush();
  const tree=app.render({...readyFile,fileName:'image.img',verification:{phase:'checking'}}).tree;
  const action=button(tree,'准备上电自动刷机');
  assert.equal(action.props['data-firmware-board'],'DemoBoard');
  assert.equal(action.props['data-firmware-file'],'image.img');
  assert.equal(action.props['data-firmware-id'],readyFile.firmwareId);
  assert.equal(action.props['data-firmware-mode'],'upgrade');
  assert.match(text(tree),/DemoBoard.*image.img/);
  assert.match(text(tree),/点击即授权本次刷机/);
});

test('RK quickly checks the new selection, verifies bytes after explicit start, and can recover an invalidated selection', async () => {
  const calls = [];
  let job = null;
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: ['upgrade'], rkFastReview: true, job }),
    firmwareDirectArm: async (platform, input) => {
      calls.push(['arm', platform, copy(input)]);
      job = { id: 'rk-job', firmwareId: input.firmwareId, phase: 'preparing', preparation: 'staging-firmware', preparationPercent: 37 };
      return { ok: true, job };
    },
  }, { platform: 'rk', onReviewFirmware: (mode, options) => calls.push(['check', mode, copy(options)]) });
  await flush();
  assert.equal(app.render().direct.rkFastReview, true);
  assert.equal(button(app.render().tree, '准备上电自动刷机').props.disabled, false);
  const checking = app.render({ ...readyFile, verification: { phase: 'checking' } }).tree;
  assert.match(text(checking), /正在检查固件结构/);
  assert.equal(button(checking, '准备上电自动刷机').props.disabled, false);
  const file = { ...readyFile, verification: { phase: 'review-required', modes: ['upgrade'], quickReview: true, board: 'RK3576' } };
  const checked = app.render(file).tree;
  assert.match(text(checked), /复制时校验一次整包/);
  assert.equal(button(checked, '核对本次固件'), undefined);
  assert.equal(button(checked, '检查固件'), undefined);
  assert.equal(button(checked, '准备上电自动刷机').props.disabled, false);
  assert.deepEqual(calls, []);
  button(checked, '准备上电自动刷机').props.onClick();
  app.render(file);
  await flush();
  assert.deepEqual(calls, [['arm', 'rk', { firmwareId: file.firmwareId, mode: 'upgrade', coldStart: true }]]);
  const staging = app.render(file).tree;
  assert.match(text(staging), /正在复制固件并计算 SHA-256，尚未写入设备/);
  assert.equal(nodes(staging).find(node => node.props.role === 'progressbar').props['aria-valuenow'], 37);
  await flush();
  job = { ...job, phase: 'failed', code: 'flash-firmware-changed' };
  app.tick();
  await flush();
  const expired = app.render(file).tree;
  assert.equal(button(expired, '准备上电自动刷机').props.disabled, false);
  assert.equal(button(expired, '重新检查固件'), undefined);
  await button(expired, '准备上电自动刷机').props.onClick();
  assert.deepEqual(calls[1], ['check', 'upgrade', { refresh: true, jobId: job.id, checkOnly: true }]);
  const next = app.render({ ...file, firmwareId: 'different-image' }).tree;
  assert.equal(button(next, '准备上电自动刷机').props.disabled, false);
  assert.doesNotMatch(text(next), /固件检查已失效/);
});

test('a pending power-on click is scoped to the visible platform, file and mode, and cannot retry writes', async () => {
  for (const change of ['page', 'platform', 'file', 'mode', 'failed', 'cancelled', 'ok']) {
    let finish;
    const calls = [];
    const app = mount({
      firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, mtkFastReview: true }),
      firmwareDirectArm: async (platform, request) => {
        calls.push([platform, copy(request)]);
        return { ok: false, code: 'flash-firmware-review-required' };
      },
    }, { onReviewFirmware: () => new Promise(resolve => { finish = resolve; }) });
    await flush();
    const tree = app.render().tree;
    const pending = button(tree, '准备上电自动刷机').props.onClick();
    assert.equal(typeof finish, 'function');
    if (change === 'page') { app.active(false); app.render(); app.active(true); }
    if (change === 'platform') { app.platform('rk'); app.render(); app.platform('mtk'); }
    if (change === 'file') app.render({ ...readyFile, firmwareId: 'another-file' });
    if (change === 'mode') nodes(tree).find(node => node.props.ariaLabel === '刷机模式').props.onChange('format-all-download');
    app.render();
    finish(change === 'failed' ? false : change === 'cancelled' ? undefined : true);
    await pending;
    await flush();
    assert.equal(calls.length, change === 'ok' ? 1 : 0, change);
  }
});

test('MTK cold automation needs neither a port nor a device after the waiting job is armed', async () => {
  const calls = [];
  const verification = { phase: 'review-required', modes: modeOptions, board: 'IFPD-G520', fingerprint: 'a'.repeat(64) };
  const reviewed = { ...readyFile, verification: { ...verification, approvedMode: 'download-only' } };
  let job = null;
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job, sessionReviewRequired: true }),
    firmwareDirectArm: async (platform, payload) => {
      calls.push(['arm', platform, copy(payload)]);
      job = { id: 'auto', firmwareId: readyFile.firmwareId, phase: 'preparing', autoPowerOn: true, coldStart: true };
      return { ok: true, job };
    },
    firmwareDirectChoose: async () => calls.push(['choose']),
    firmwareDirectEnterLoader: async () => calls.push(['loader']),
    firmwareDirectRegisterTarget: async () => calls.push(['register']),
  }, { targetHint: null, onReviewFirmware: () => {} });
  await flush();
  const unreviewed = app.render({ ...readyFile, verification }).tree;
  assert.match(text(unreviewed), /尚未开始等待上电，请先核对本次固件/);
  assert.match(text(unreviewed), /不需要预先识别 COM 端口.*保持断电/);
  assert.equal(button(unreviewed, '登记当前 USB 目标'), undefined);
  assert.equal(button(unreviewed, '准备上电自动刷机').props.disabled, true);
  button(unreviewed, '准备上电自动刷机').props.onClick();
  assert.deepEqual(calls, []);
  button(app.render(reviewed).tree, '准备上电自动刷机').props.onClick();
  app.render(reviewed);
  await flush();
  app.render(reviewed);
  await flush();
  for (const phase of ['preparing', 'confirming', 'authorizing']) {
    job = { ...job, phase };
    app.tick();
    await flush();
    const { tree, direct } = app.render(reviewed);
    assert.equal(direct.powerOnOnly, true);
    assert.match(text(tree), /请保持目标设备断电.*刷机工具提示就绪/);
    assert.doesNotMatch(text(tree), /现在给设备上电/);
  }
  job = { ...job, phase: 'armed', entryAvailable: true };
  app.tick();
  await flush();
  const armed = app.render(reviewed).tree;
  assert.match(text(armed), /刷机工具已就绪.*现在给设备上电.*自动开始刷机/);
  assert.match(text(armed), /只连接这台待刷设备.*不要更换 USB 口/);
  assert.equal(button(armed, '进入刷机模式'), undefined);
  assert.equal(button(armed, '准备上电自动刷机'), undefined);
  assert.deepEqual(calls, [['arm', 'mtk', { firmwareId: readyFile.firmwareId, mode: 'download-only', coldStart: true }]]);

  job = { ...job, phase: 'writing', percent: 23 };
  app.tick();
  await flush();
  const writing = app.render(reviewed).tree;
  assert.doesNotMatch(text(writing), /现在给设备上电/);
  assert.equal(nodes(writing).find(node => node.props.role === 'progressbar').props['aria-valuenow'], 23);
});

test('MTK rejects already connected flash targets before claiming it is ready to power on', async () => {
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: ['download-only'], job: null }),
    firmwareDirectArm: async () => ({ ok: false, code: 'flash-mtk-auto-target-present' }),
  }, { targetHint: null });
  await flush();
  button(app.render().tree, '准备上电自动刷机').props.onClick();
  await flush();
  const tree = app.render().tree;
  assert.match(text(tree), /单设备自动直刷要求其他刷机设备先断开，目标设备先断电/);
  assert.doesNotMatch(text(tree), /刷机工具已就绪|现在给设备上电/);
});

test('RK whole-package upgrade also needs session review before starting', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: ['upgrade'], job: null, sessionReviewRequired: true }),
    firmwareDirectArm: async (platform, payload) => { calls.push(['arm', platform, copy(payload)]); return { ok: true }; },
  }, { platform: 'rk', targetHint: null, onReviewFirmware: (mode, options) => calls.push(['review', mode, copy(options)]) });
  await flush();
  const verification = { phase: 'review-required', modes: ['upgrade'], board: 'RK board', fingerprint: 'e'.repeat(64) };
  const unreviewed = app.render({ ...readyFile, verification }).tree;
  assert.match(text(unreviewed), /整包升级/);
  assert.equal(button(unreviewed, '准备上电自动刷机').props.disabled, true);
  button(unreviewed, '核对本次固件').props.onClick();
  assert.deepEqual(calls, [['review', 'upgrade', { refresh: false }]]);
  const ready = app.render({ ...readyFile, verification: { ...verification, approvedMode: 'upgrade' } }).tree;
  assert.equal(button(ready, '准备上电自动刷机').props.disabled, false);
  assert.equal(button(ready, '核对本次固件'), undefined);
  button(ready, '准备上电自动刷机').props.onClick();
  await flush();
  assert.deepEqual(calls[1], ['arm', 'rk', { firmwareId: readyFile.firmwareId, mode: 'upgrade', coldStart: true }]);
});

test('unverified content shows only current-file handoff actions; every action is explicit', async () => {
  const calls = [];
  const mismatch = 'flash-firmware-content-unverified';
  const previous = { id: 'job', firmwareId: 'previous-receipt', phase: 'failed', code: mismatch };
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: previous }),
    firmwareDirectArm: async () => { calls.push('arm'); return { ok: true }; },
  }, {
    onCopyFirmwarePath: () => calls.push('path'),
    onCopyFirmwareFingerprint: () => calls.push('fingerprint'),
    onOpenVendor: () => calls.push('vendor'),
    handoffFeedback: 'Fixture handoff feedback',
  });
  const actions = tree => nodes(tree).find(node => Object.hasOwn(node.props, 'data-firmware-mismatch-actions'));
  const file = { ...readyFile, filePath: 'C:/fixture/flash.xml' };
  const fingerprint = '0123456789abcdef'.repeat(4);
  const rejected = { ...file, verification: { phase: 'failed', code: mismatch, fingerprint } };
  await flush();
  assert.equal(actions(app.render(file).tree), undefined, 'an old receipt must not expose actions for a new file');
  assert.equal(actions(app.render({ ...rejected, ok: false }).tree), undefined);

  const tree = app.render(rejected).tree;
  const shown = actions(tree);
  assert.match(text(shown), /同一路径重新下载的固件不会继承旧包/);
  assert.match(text(shown), /0123456789ab…/);
  assert.doesNotMatch(text(shown), new RegExp(fingerprint));
  assert.match(text(shown), /打开工具不会开始刷机/);
  assert.match(text(shown), /Fixture handoff feedback/);
  assert.equal(button(tree, '准备上电自动刷机').props.disabled, true);
  assert.deepEqual(calls, [], 'rendering a rejection does not launch, copy or arm');
  for (const label of ['复制固件路径', '复制完整指纹', '打开厂商工具']) button(shown, label).props.onClick();
  assert.deepEqual(calls, ['path', 'fingerprint', 'vendor']);

  const blocked = actions(app.render(rejected, true).tree);
  for (const label of ['复制固件路径', '复制完整指纹', '打开厂商工具']) {
    assert.equal(button(blocked, label).props.disabled, true);
    button(blocked, label).props.onClick();
  }
  assert.equal(calls.length, 3);
  assert.equal(button(actions(app.render({ ...rejected, verification: { ...rejected.verification, fingerprint: 'bad' } }).tree), '复制完整指纹'), undefined);

  const terminal = app.render({ ...file, firmwareId: previous.firmwareId }).tree;
  assert.ok(button(actions(terminal), '打开厂商工具'));
  assert.equal(button(actions(terminal), '复制完整指纹'), undefined);
  assert.equal(button(terminal, '准备上电自动刷机').props.disabled, true);
});

test('switching MTK write strategy requires explicit preparation and keeps the risk warning attached', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: null }),
    firmwareDirectArm: async (platform, input) => { calls.push([platform, copy(input)]); return { ok: true }; },
  });
  await flush();
  assert.equal(button(app.render({ ok: true }).tree, '准备上电自动刷机').props.disabled, true);
  const select = nodes(app.render().tree).find(node => node.props.ariaLabel === '刷机模式');
  assert.equal(select.props.value, 'download-only');
  assert.deepEqual(Array.from(select.props.options, row => row.value), modeOptions);
  select.props.onChange('firmware-upgrade');
  const tree = app.render().tree, arm = button(tree, '准备上电自动刷机');
  const note = nodes(tree).find(node => node.props.id === arm.props['aria-describedby']);
  assert.match(text(note), /固件升级可能改写分区并清除数据，请先备份/);
  assert.equal(arm.props.disabled, false); assert.deepEqual(calls, []);
  arm.props.onClick(); await flush();
  assert.deepEqual(calls, [['mtk', { firmwareId: readyFile.firmwareId, mode: 'firmware-upgrade', coldStart: true }]]);
});

for (const platform of ['rk', 'mtk']) test(`${platform} tool setup is explicit and never starts a write`, async () => {
  let toolReady = false;
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: [platform === 'rk' ? 'upgrade' : 'download-only'], toolReady }),
    firmwareDirectPrepareTool: async (...args) => {
      calls.push(['setup', ...copy(args)]);
      if (calls.length === 1) return { ok: false, cancelled: true };
      toolReady = true;
      return { ok: true, toolReady };
    },
    firmwareDirectArm: async () => { calls.push(['arm']); return { ok: true }; },
  }, { platform });
  await flush();
  const primary = platform === 'rk' ? '下载 RK 直刷工具' : '准备刷机工具';
  assert.equal(button(app.render().tree, '准备上电自动刷机'), undefined);
  assert.deepEqual(calls, []);
  button(app.render().tree, primary).props.onClick();
  await flush();
  assert.deepEqual(calls, [['setup', platform]]);
  assert.equal(nodes(app.render().tree).find(node => node.props.role === 'alert'), undefined);
  button(app.render().tree, platform === 'rk' ? '选择本机工具' : primary).props.onClick();
  await flush();
  assert.deepEqual(calls[1], ['setup', platform, ...(platform === 'rk' ? [{ local: true }] : [])]);
  assert.equal(calls.length, 2);
  button(app.render().tree, '准备上电自动刷机').props.onClick();
  await flush();
  assert.deepEqual(calls.at(-1), ['arm']);
});

test('successful MTK and RK writes show success without claiming boot verification', async () => {
  const state = phase => async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: { id: 'job', firmwareId: readyFile.firmwareId, phase, percent: 100 } });
  const mtk = mount({ firmwareDirectState: state('written') });
  const rk = mount({ firmwareDirectState: state('written') }, { platform: 'rk' });
  await flush();
  for (const app of [mtk, rk]) {
    const tree = app.render().tree;
    assert.match(text(tree), /固件写入成功/);
    assert.ok(nodes(tree).some(node => node.type === 'done'));
    assert.doesNotMatch(text(tree), /已完成并验证|设备启动未验证/);
  }
});

test('a restricted destructive mode is opt-in and stays blocked during other actions', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: ['format-all-download'], job: null }),
    firmwareDirectArm: async (platform, input) => {
      calls.push([platform, copy(input)]);
      return { ok: true, job: { id: 'job', firmwareId: readyFile.firmwareId, phase: 'failed', code: 'flash-mode-mismatch' } };
    },
  });
  await flush();
  const initial = app.render().tree;
  const select = nodes(initial).find(node => node.type === 'selection');
  assert.equal(select.props.value, undefined);
  assert.equal(button(initial, '准备上电自动刷机').props.disabled, true);
  button(initial, '准备上电自动刷机').props.onClick();
  select.props.onChange('format-all-download');

  const blocked = app.render(readyFile, true).tree;
  const blockedStart = button(blocked, '准备上电自动刷机');
  assert.equal(blockedStart.props.disabled, true);
  assert.equal(nodes(blocked).find(node => node.type === 'selection').props.disabled, true);
  const note = nodes(blocked).find(node => node.props.id === blockedStart.props['aria-describedby']);
  assert.match(text(note), /格式化后下载会先清除存储，可能影响设备配置和校准数据/);
  blockedStart.props.onClick();
  assert.deepEqual(calls, []);

  button(app.render().tree, '准备上电自动刷机').props.onClick();
  await flush();
  assert.deepEqual(calls, [['mtk', { firmwareId: 'private-receipt', mode: 'format-all-download', coldStart: true }]]);
  assert.match(text(app.render().tree), /刷机工具执行模式与所选模式不一致，未确认刷写结果/);
});

for (const platform of ['rk', 'mtk']) test(`${platform} requires an explicit main-process power-on capability`, async () => {
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, modes: ['upgrade', ...modeOptions],
      powerOnOnly: false, mtkAutoPowerOn: true, savedTarget: { label: 'Earlier board' } }),
    firmwareDirectArm: () => assert.fail('no legacy fallback'),
  }, { platform, targetHint: 'some-board' });
  await flush();
  const tree = app.render().tree;
  assert.match(text(tree), /尚未开放直刷/);
  assert.equal(button(tree, '准备上电自动刷机'), undefined);
  assert.equal(button(tree, '开始刷机'), undefined);
  assert.equal(button(tree, '更换目标'), undefined);
});

test('RK only announces power-on once a real automatic job reaches waiting, never on approval or after a rejected baseline', async () => {
  let job = { id:'rk-job', coldStart:true, autoPowerOn:true, firmwareId:readyFile.firmwareId, phase:'preparing' };
  const app = mount({ firmwareDirectState: async () => ({ ok:true, enabled:true, powerOnOnly:true, modes:['upgrade'], job }),
    firmwareDirectChoose:()=>assert.fail('not a manual selection'), firmwareDirectEnterLoader:()=>assert.fail('no ADB reboot') }, { platform:'rk' });
  await flush();
  for (const phase of ['preparing','confirming','waiting']) {
    job = { ...job, phase }; app.tick(); await flush();
    const tree = app.render().tree;
    if (phase === 'waiting') {
      assert.match(text(tree), /现在给目标设备上电.*Loader \/ Maskrom.*自动/);
      assert.ok(button(tree, '取消'));
    } else {
      assert.match(text(tree), /请保持目标设备断电/);
      assert.doesNotMatch(text(tree), /现在给目标设备上电/);
    }
  }
  job = { ...job, phase:'waiting', code:'flash-usb-unavailable' }; app.tick(); await flush();
  assert.doesNotMatch(text(app.render().tree), /现在给目标设备上电/);
  job = { ...job, phase:'failed', code:'flash-rk-auto-target-unconfirmed' }; app.tick(); await flush();
  assert.match(text(app.render().tree), /只保留一台目标设备，断电后重新准备/);
  assert.doesNotMatch(text(app.render().tree), /现在给目标设备上电/);
});

test('cold MTK port failure shows same-port retry instead of demanding registration', async () => {
  const app = mount({
    firmwareDirectState: async () => ({
      ok: true, enabled: true, powerOnOnly: true, modes: ['download-only'],
      job: { id: 'job', firmwareId: readyFile.firmwareId, phase: 'failed', coldStart: true, code: 'flash-mtk-port-unknown' },
    }),
  });
  await flush();
  const output = text(app.render().tree);
  assert.match(output, /未能确认 MTK 下载端口.*同一 USB 口.*重试等待上电/);
  assert.doesNotMatch(output, /回到 Android/);
});



test('environment checks and firmware staging are distinct from device write progress', async () => {
  let job = { id: 'job', autoPowerOn:true, phase: 'preparing', preparation: 'checking-environment' };
  const app = mount({ firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job }) });
  await flush();
  const checking = app.render().tree;
  assert.match(text(checking), /正在检查工具、USB 和磁盘空间/);
  assert.equal(nodes(checking).find(node => node.props.role === 'progressbar'), undefined);
  job = { ...job, preparation: 'staging-firmware', preparationPercent: 48.7 };
  app.tick();
  await flush();
  const staging = app.render().tree;
  const progress = nodes(staging).find(node => node.props.role === 'progressbar');
  assert.equal(progress.props['aria-label'], '固件准备进度');
  assert.equal(progress.props['aria-valuenow'], 48);
  assert.match(text(staging), /正在准备文件，尚未写入设备/);
  assert.match(text(staging), /请保持目标设备断电.*工具提示就绪后再上电/);
  job = { ...job, phase: 'writing', percent: 10 };
  app.tick();
  await flush();
  const writing = app.render().tree;
  assert.equal(nodes(writing).find(node => node.props.role === 'progressbar').props['aria-label'], '刷机进度');
  assert.doesNotMatch(text(writing), /尚未写入设备|48%/);
});

test('a cross-platform rejection shows one no-write alert and no write progress', async () => {
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: ['upgrade'], job: null }),
    firmwareDirectArm: async () => ({
      ok: false, code: 'flash-platform-mismatch', job: { id: 'job', firmwareId: readyFile.firmwareId, phase: 'failed', code: 'flash-platform-mismatch' },
    }),
  }, { platform: 'rk' });
  await flush();
  button(app.render().tree, '准备上电自动刷机').props.onClick();
  await flush();
  const failed = app.render().tree;
  const notices = nodes(failed).filter(node => node.props.role === 'alert');
  assert.equal(notices.length, 1);
  assert.match(text(notices[0]), /固件或设备的刷机平台不匹配，未启动写入/);
  assert.equal(nodes(failed).find(node => node.props.role === 'progressbar'), undefined);
});

test('an unexpected legacy choice state can be cancelled but cannot start a manual flash', async () => {
  const calls = [];
  const job = { id:'job', phase:'choice-required', candidates:[{ id:'a', label:'USB A' },{ id:'b', label:'USB B' }] };
  const app = mount({
    firmwareDirectState: async () => ({ ok:true, enabled:true, powerOnOnly:true, modes:modeOptions, job }),
    firmwareDirectChoose: () => assert.fail('must not offer manual selection'),
    firmwareDirectCancel: async (platform,id) => { calls.push([platform,id]); return { ok:true, job:null }; },
  });
  await flush();
  const tree = app.render().tree;
  assert.match(text(tree), /无法确定唯一刷机目标/);
  assert.equal(button(tree,'USB A'),undefined); assert.equal(button(tree,'USB B'),undefined);
  button(tree,'取消').props.onClick(); await flush();
  assert.deepEqual(calls,[['mtk','job']]);
});

test('cancelling while waiting addresses only the visible job', async () => {
  const calls = [];
  const app = mount({
    firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: { id: 'job', phase: 'waiting' } }),
    firmwareDirectCancel: async (platform, id) => {
      calls.push([platform, id]);
      return { ok: true, job: { id, firmwareId: readyFile.firmwareId, phase: 'cancelled' } };
    },
  });
  await flush();
  button(app.render().tree, '取消').props.onClick();
  await flush();
  assert.deepEqual(calls, [['mtk', 'job']]);
  assert.match(text(app.render().tree), /等待已取消/);
});

test('MTK waiting is not permission to power on or reboot; only an armed automatic vendor job is ready', async () => {
  let job = {id:'job', phase:'waiting', entryAvailable:true, coldStart:true, autoPowerOn:true};
  const app = mount({ firmwareDirectState: async () => ({ ok:true, enabled:true, powerOnOnly:true, modes:modeOptions, job }),
    firmwareDirectEnterLoader: () => assert.fail('never send ADB reboot') });
  await flush();
  assert.match(text(app.render().tree), /请保持目标设备断电/);
  assert.doesNotMatch(text(app.render().tree), /现在给设备上电/);
  job = {...job,phase:'armed'}; app.tick(); await flush();
  const armed=app.render().tree;
  assert.match(text(armed), /现在给设备上电/); assert.equal(button(armed,'进入刷机模式'),undefined);
});

test('writing has progress, no cancel action, and no reads while the workspace is hidden', async () => {
  let reads = 0;
  const app = mount({
    firmwareDirectState: async () => {
      reads++;
      return { ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job: { id: 'job', phase: 'writing', percent: 35 } };
    },
  });
  await flush();
  const { tree } = app.render();
  assert.equal(nodes(tree).find(node => node.props.role === 'progressbar').props['aria-valuenow'], 35);
  assert.equal(button(tree, '取消'), undefined);
  app.active(false);
  app.render();
  app.tick();
  assert.equal(reads, 1);
  app.active(true);
  app.render();
  await flush();
  assert.equal(reads, 2);
});

test('MTK formatting without a reported percentage keeps the spinner but omits the progress bar', async () => {
  let job = { id: 'job', phase: 'writing', progressStage: 'formatting' };
  const app = mount({ firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job }) });
  const meter = tree => nodes(tree).find(node => node.props.className === 'wb-progress');
  const progress = tree => nodes(tree).find(node => node.props.role === 'progressbar');
  await flush();

  const formatting = app.render().tree;
  assert.equal(progress(formatting), undefined);
  assert.equal(meter(formatting), undefined);
  assert.ok(nodes(formatting).some(node => node.type === 'loading' && node.props.className.includes('animate-spin')));
  assert.match(text(formatting), /正在格式化设备存储/);
  assert.match(text(formatting), /工具暂未报告格式化进度。/);
  assert.match(text(formatting), /格式化期间请保持 USB 连接和供电。/);
  assert.doesNotMatch(text(formatting), /正在写入|写入期间|工具未报告准确总进度/);

  job = { ...job, stagePercent: 0 };
  app.tick();
  await flush();
  const reportedZero = app.render().tree;
  assert.equal(progress(reportedZero).props['aria-valuenow'], 0);
  assert.equal(meter(reportedZero).type, 'div');
  assert.match(text(reportedZero), /当前阶段 0%/);
  assert.match(text(reportedZero), /格式化期间请保持 USB 连接和供电。/);
  assert.doesNotMatch(text(reportedZero), /工具暂未报告格式化进度/);

  job = { id: 'job', phase: 'writing', progressStage: 'writing' };
  app.tick();
  await flush();
  const writing = app.render().tree;
  assert.equal(progress(writing).props['aria-valuenow'], undefined);
  assert.equal(meter(writing).type, 'div');
  assert.match(text(writing), /工具未报告准确总进度，正在写入/);
  assert.match(text(writing), /写入期间请保持 USB 连接和供电。/);
});

test('MTK reports local progress honestly and keeps a full write bar while verifying', async () => {
  let job = { id: 'job', phase: 'writing', progressStage: 'formatting', stagePercent: 62.7 };
  const app = mount({ firmwareDirectState: async () => ({ ok: true, enabled: true, powerOnOnly: true, modes: modeOptions, job }) });
  const progress = tree => nodes(tree).find(node => node.props.role === 'progressbar').props['aria-valuenow'];
  await flush();
  const formatting = app.render().tree;
  assert.equal(progress(formatting), 62);
  assert.match(text(formatting), /正在格式化设备存储/);
  assert.match(text(formatting), /当前阶段 62%/);

  job = { ...job, progressStage: 'writing', part: 2, total: 7, partPercent: 48 };
  app.tick();
  await flush();
  const partition = nodes(app.render().tree).find(node => node.props.role === 'progressbar');
  assert.equal(partition.props['aria-valuenow'], 48);
  assert.equal(partition.props['aria-label'], '当前分区 2/7 · 48%');

  job = { ...job, progressStage: 'writing', part: 2, total: 7, partPercent: 48, percent: 35 };
  app.tick();
  await flush();
  const writing = app.render().tree;
  assert.equal(progress(writing), 35);
  assert.match(text(writing), /当前分区 2\/7 · 48%/);
  assert.doesNotMatch(text(writing), /未报告准确总进度|当前阶段 62%/);

  job = { ...job, phase: 'verifying' };
  app.tick();
  await flush();
  const verifying = app.render().tree;
  assert.equal(progress(verifying), 100);
  assert.match(text(verifying), /正在验证刷机结果/);
  assert.doesNotMatch(text(verifying), /当前分区|固件写入成功/);
});
