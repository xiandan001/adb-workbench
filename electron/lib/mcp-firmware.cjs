'use strict';
const { tr } = require('./localization.cjs');
const { describeMcpModeScope } = require('./firmware-mcp-mode-policy.cjs');

const name = 'firmware_status';
const flashTool = 'firmware_flash';
const profilePattern = /^[a-z0-9][a-z0-9_.-]{0,47}$/;
const requestPattern = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const platforms = ['rk', 'mtk'];
const modes = { rk: ['upgrade'], mtk: ['download-only', 'firmware-upgrade', 'format-all-download'] };
const selectionStates = ['none', 'selected', 'checking', 'review-required', 'checked', 'failed'];
const phases = ['preparing', 'confirming', 'waiting', 'choice-required', 'checking', 'authorizing', 'armed',
  'writing', 'verifying', 'written', 'verified', 'failed', 'cancelled'];
const allowed = (values, value, fallback = null) => values.includes(value) ? value : fallback;
const percent = value => Number.isFinite(value) && value >= 0 && value <= 100 ? Math.trunc(value) : null;
const tools = [{
  name, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: { type: 'object', additionalProperties: false, properties: { platform: { type: 'string', enum: platforms } } },
}, {
  name: flashTool, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  inputSchema: { type: 'object', additionalProperties: false, required: ['profileId', 'requestId'],
    properties: { profileId: { type: 'string', pattern: profilePattern.source }, requestId: { type: 'string', format: 'uuid' },
      confirmDataErase: { type: 'boolean', const: true } } },
}];

function issueActions() {
  return {
    'flash-firmware-unavailable': () => tr('请重新选择并预检固件。'),
    'flash-firmware-missing-files': () => tr('固件缺少配套文件，请解压完整固件包后重新选择。'),
    'flash-firmware-read-failed': () => tr('无法读取固件，请检查文件是否可读，或复制到本机后重试。'),
    'flash-firmware-space': () => tr('准备固件所需的磁盘空间不足，请释放空间后重试。'),
    'flash-firmware-changed': () => tr('固件文件已变化，请重新选择并预检。'),
    'flash-firmware-review-required': () => tr('本次核对已失效，请重新核对固件。'),
    'flash-firmware-content-unverified': () => tr('固件结构检查通过，但整包内容与已验收的直刷版本不一致。请选择已验收固件，或使用厂商工具。'),
    'flash-profile-no-match': () => tr('该固件尚未完成应用内直刷验收，可使用厂商工具。'),
    'flash-profile-unverified': () => tr('此平台尚未开放直刷，请使用厂商工具。'),
    'flash-platform-mismatch': () => tr('当前选择与固件或设备的刷机平台不匹配，未启动写入。'),
    'flash-tool-unavailable': () => tr('未找到可用的直刷工具，请检查厂商工具。'),
    'flash-usb-unavailable': () => tr('无法读取刷机 USB 状态，请检查设备连接。'),
    'flash-mtk-port-unknown': () => tr('未能确认 MTK 下载端口。请只连接这一台设备，保持同一 USB 口，重试等待上电。'),
    'flash-rk-storage-unverified': () => tr('未能核实 RK 芯片或存储。请检查驱动和 USB 连接后重试。'),
    'flash-mtk-auto-target-present': () => tr('单设备自动直刷要求其他刷机设备先断开，目标设备先断电。'),
    'flash-rk-auto-target-present': () => tr('已检测到刷机设备。请断开其他刷机设备，让目标设备断电后重新准备。'),
    'flash-rk-auto-target-unconfirmed': () => tr('未能唯一确认 RK 刷机设备。请只保留一台目标设备，断电后重新准备。'),
    'flash-vendor-busy': () => tr('厂商刷机工具仍在运行。请等待现有任务结束并关闭工具。'),
    'flash-busy': () => tr('已有刷机任务在运行。'),
    'flash-plan-changed': () => tr('设备或固件已变化，请重新核对后开始。'),
    'flash-target-unavailable': () => tr('无法确认原目标，请检查连接并重试。'),
    'flash-mode-mismatch': () => tr('刷机工具执行模式与所选模式不一致，未确认刷写结果。'),
    'flash-completion-unconfirmed': () => tr('写入结果未确认，请检查设备和厂商工具。'),
    'flash-boot-unverified': () => tr('请检查设备能否启动，并核对固件版本。'),
    'flash-wait-expired': () => tr('等待刷机设备超时，可再次开始。'),
    'flash-preparation-failed': () => tr('固件刷机操作未完成，请重试。'),
    'flash-cancelled': () => tr('刷机等待已取消'),
  };
}

function projectJob(raw, platform, active, now, issues) {
  const phase = allowed(phases, raw?.phase);
  if (!phase || raw.platform !== platform) return null;
  const code = Object.hasOwn(issues, raw.code) ? raw.code : null;
  const expired = Number.isFinite(raw.deadline) && raw.deadline <= now;
  const waitingForPower = active && raw.autoPowerOn === true && !raw.code && !expired && Number.isFinite(raw.deadline) &&
    phase === (platform === 'rk' ? 'waiting' : 'armed');
  const stage = phase === 'preparing' ? allowed(['checking-environment', 'staging-firmware'], raw.preparation)
    : phase === 'writing' ? allowed(['connecting', 'formatting', 'writing', 'finalizing'], raw.progressStage) : null;
  const n = phase === 'preparing' ? raw.preparationPercent : phase === 'writing' ? raw.percent : null;
  const writeCompleted = phase === 'written' || phase === 'verified';
  return { phase, stage, percent: writeCompleted ? 100 : percent(n),
    ...(phase === 'writing' ? { stagePercent: percent(raw.stagePercent), partPercent: percent(raw.partPercent) } : {}),
    code, expired, waitingForPower, writeCompleted, bootVerified: phase === 'verified' };
}

function nextAction(view, issues) {
  const { job, busy, supported, selection, tool, driver } = view;
  if (job?.phase === 'writing' || job?.phase === 'verifying') return tr('保持目标设备接在原 USB 口，不要换线或更换设备。');
  if (job?.expired && ['waiting', 'armed', 'choice-required'].includes(job.phase)) return tr('上电等待已到期。先查看卓控台状态，不要对已到期的任务上电。');
  if (job?.waitingForPower) return tr('卓控台已进入等待上电阶段。仅在当前界面仍提示可上电时，按所选平台的提示操作。');
  if (job?.phase === 'written') return tr('固件已写入，设备启动未验证');
  if (job?.phase === 'verified') return tr('刷机已完成并验证');
  if (job?.code) return issues[job.code]();
  if (job?.phase === 'confirming') return tr('请在卓控台核对固件与目标设备并手动确认；确认前不要上电。');
  if (job?.phase === 'authorizing') return tr('如出现 Windows 管理员授权，请手动确认；工具就绪后再让设备进入刷机模式。');
  if (job?.phase === 'choice-required') return tr('无法确定唯一刷机目标，请取消后重新准备。');
  if (job && busy) return tr('请保持目标设备断电，等刷机工具提示就绪后再上电。');
  if (busy) return tr('已有刷机任务在运行。');
  if (job?.phase === 'failed' || job?.phase === 'cancelled') return tr('请在卓控台查看刷机结果，再决定是否重试。');
  if (!supported) return tr('此平台尚未开放直刷，请使用厂商工具。');
  if (selection.code) return issues[selection.code]();
  if (selection.state === 'none') return tr('请先在卓控台的固件刷机页选择固件。');
  if (selection.state === 'checking') return tr('正在核对刷机固件…');
  if (selection.state === 'failed') return tr('请重新选择并预检固件。');
  if (tool === 'unavailable') return tr('未找到可用的直刷工具，请检查厂商工具。');
  if (driver.state === 'missing' || driver.state === 'problem') return tr('请在卓控台检查或安装此平台的刷机驱动。');
  if (selection.state === 'selected') return tr('请在卓控台完成固件核对；结构通过不等于已经确认。');
  return tr('请在卓控台核对板卡、固件和所选模式，再手动准备上电自动刷机。');
}

function project(raw, platform, now) {
  if (!raw) return { platform, available: false, nextAction: tr('请打开卓控台的固件刷机页后再查询。') };
  const issues = issueActions();
  const selection = { state: allowed(selectionStates, raw.selection?.state, 'none'),
    code: Object.hasOwn(issues, raw.selection?.code) ? raw.selection.code : null };
  const observedTime = raw.driver?.observedAt;
  const freshDriver = Number.isFinite(observedTime) && observedTime <= now && now - observedTime < 60_000;
  const driver = { state: freshDriver ? allowed(['bound', 'installed', 'missing', 'problem'], raw.driver.state, 'unknown') : 'unknown',
    observedAt: freshDriver ? new Date(observedTime).toISOString() : null };
  const busy = raw.busy === true;
  const desktopProfileModes = modes[platform].filter(mode => Array.isArray(raw.modes) && raw.modes.includes(mode));
  const view = { platform, available: true, supported: raw.supported === true, powerOnOnly: raw.powerOnOnly === true,
    ...describeMcpModeScope(platform, desktopProfileModes), supportedModes: desktopProfileModes, supportedModesScope: 'desktop-profile',
    tool: allowed(['ready', 'unavailable'], raw.tool, 'unknown'), driver, selection, busy,
    job: projectJob(raw.job, platform, busy, now, issues) };
  const jobMatchesSelection = view.job && typeof raw.jobMatchesSelection === 'boolean' ? raw.jobMatchesSelection : null;
  const actionView = !busy && jobMatchesSelection === false ? { ...view, job: null } : view;
  return { ...view, jobMatchesSelection, nextAction: nextAction(actionView, issues) };
}

function stationNextAction(result) {
  switch (result?.job?.phase) {
    case 'waiting-power-off': return tr('请给目标设备断电，不更换 USB 连接；等待执行器提示可以上电。');
    case 'waiting-power-on': return tr('现在只给目标设备上电，不更换 USB 连接。');
    case 'checking-target': return tr('保持目标设备接在原 USB 口，不要换线或更换设备。');
    case 'writing': {
      const keepUsb = tr('保持目标设备接在原 USB 口，不要换线或更换设备。');
      return result.job.stage === 'formatting' ? tr('正在格式化设备存储…') + ' ' + keepUsb : keepUsb;
    }
    case 'written': return tr('固件已写入，设备启动未验证');
    case 'preparing': return tr('正在核对刷机固件…');
    case 'failed': return stationJobFailure(result.job.code);
    default: return null;
  }
}

function stationJobFailure(code) {
  switch (code) {
    case 'MCP_FLASH_TARGET_PRESENT': return tr('已检测到刷机设备。请先断电，不要让其他设备进入刷机模式。');
    case 'MCP_FLASH_TARGET_AMBIGUOUS':
    case 'MCP_FLASH_TARGET_MISMATCH':
    case 'MCP_FLASH_TARGET_CHANGED': return tr('未能确认唯一的已登记设备，任务已停止。请检查 USB 连接和目标设备。');
    case 'MCP_FLASH_POWER_OFF_TIMEOUT':
    case 'MCP_FLASH_POWER_ON_TIMEOUT': return tr('未在限时内完成断电或上电，任务已停止。');
    case 'MCP_FLASH_TRANSFER_UNCONFIRMED': return tr('写入结果未确认，请检查设备和厂商工具。');
    default: {
      const issues = issueActions();
      return Object.hasOwn(issues, code) ? issues[code]() : tr('任务已停止，请核对错误代码和工位状态，不要自动重试。');
    }
  }
}

function stationFailure(result) {
  if (result?.code === 'FIRMWARE_STATION_UNAVAILABLE') return tr('刷机工位执行器未就绪；请由工位管理员完成一次性部署。');
  if (result?.code === 'FIRMWARE_STATION_RESULT_UNKNOWN') return tr('提交结果未确认；先用 firmware_status 查询，不要换请求 ID 重试。');
  if (result?.code === 'MCP_FLASH_DATA_ERASE_NOT_CONFIRMED') {
    return tr('未提交格式化任务。此模式会清除设备数据；仅当用户明确同意擦除时，才可传 confirmDataErase=true。');
  }
  return tr('未新建刷机任务。请核对已登记方案、现有任务和原请求 ID，不要自动重试。');
}

function createFirmwareReader(read, clock = Date.now, station) {
  return { tools, call(toolName, args = {}) {
    if (toolName === flashTool) {
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).some(key => !['profileId', 'requestId', 'confirmDataErase'].includes(key)) ||
          Object.hasOwn(args, 'confirmDataErase') && args.confirmDataErase !== true ||
          typeof args.profileId !== 'string' || !profilePattern.test(args.profileId) ||
          typeof args.requestId !== 'string' || !requestPattern.test(args.requestId)) {
        return { ok: false, code: 'FIRMWARE_INVALID_ARGUMENT',
          action: tr('请传已登记的 profileId，以及本次请求唯一的 UUID v4 requestId。') };
      }
      return Promise.resolve(station?.('start', args)).then(value => {
        const result = value || { ok: false, code: 'FIRMWARE_STATION_UNAVAILABLE' };
        return { ...result, action: result.ok ? stationNextAction(result) : stationFailure(result) };
      });
    }
    if (toolName !== name || !args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => key !== 'platform') || Object.hasOwn(args, 'platform') && !platforms.includes(args.platform)) {
      return { ok: false, code: 'FIRMWARE_INVALID_ARGUMENT',
        action: tr('只可选择 rk 或 mtk；不传参数则读取两个平台。') };
    }
    const now = clock();
    const views = (args.platform ? [args.platform] : platforms).map(platform => project(read(platform), platform, now));
    const result = { ok: true, observedAt: new Date(now).toISOString(), canRunFromMcp: false, platforms: views };
    if (!station) return result;
    const pending = station('status');
    const unavailable = reason => ({ ...result,
      station: { available: false, reason, nextAction: stationFailure({ code: 'FIRMWARE_STATION_UNAVAILABLE' }) } });
    if (!pending) return unavailable('not-configured');
    return Promise.resolve(pending).then(status => {
      if (status?.ok !== true || status.available !== true) {
        return unavailable('unavailable');
      }
      // An authenticated station can still be on an older or unsupported version.
      return { ...result, canRunFromMcp: Array.isArray(status.profiles) && status.profiles.length > 0,
        station: { available: true, profiles: status.profiles, job: status.job, nextAction: stationNextAction(status) } };
    });
  } };
}

module.exports = { tools, createFirmwareReader };
