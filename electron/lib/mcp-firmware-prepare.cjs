'use strict';
const { randomUUID } = require('node:crypto');
const { extname } = require('node:path');
const { tr } = require('./localization.cjs');
const { resolvePresetEntry } = require('./firmware-mcp-preset-path.cjs');
const { preflightFirmware } = require('./firmware-preflight.cjs');
const { prepareDirectFirmware, revalidateDirectFirmware } = require('./firmware-direct-receipt.cjs');
const { acceptedFlashProfiles } = require('./firmware-direct-profiles.cjs');
const { describeMcpModeScope } = require('./firmware-mcp-mode-policy.cjs');

const name = 'firmware_prepare';
const platforms = ['rk', 'mtk'];
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const dependencies = new Set(['.xml', '.xsd', '.bin', '.img', '.dat', '.raw', '.elf', '.auth', '.cert', '.cer', '.sig']);
const maxBytes = 64 * 1024 ** 3;
const defaultWaitMs = 15_000;
const tools = [{
  name, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: { platform: { type: 'string', enum: platforms }, path: { type: 'string', maxLength: 1024 },
      draftRef: { type: 'string', format: 'uuid' }, waitMs: { type: 'integer', minimum: 0, maximum: defaultWaitMs } },
    oneOf: [{ required: ['platform', 'path'] }, { required: ['draftRef'] }],
  },
}];

function failure(code, extra) {
  let action;
  switch (code) {
    case 'FIRMWARE_PRESET_PATH_INVALID': action = tr('请提供本机普通目录或固件入口文件，不使用网络路径或链接。'); break;
    case 'FIRMWARE_PRESET_ENTRY_NOT_FOUND': action = tr('未找到固件入口，请检查目录或直接提供 flash.xml 或 IMG 文件。'); break;
    case 'FIRMWARE_PRESET_ENTRY_AMBIGUOUS': action = tr('存在多个可能的入口，请明确指定要预检的文件。'); break;
    case 'FIRMWARE_PRESET_INCOMPLETE': action = tr('请解压完整固件包并保持目录结构，再生成草案。'); break;
    case 'FIRMWARE_PRESET_BUSY': action = tr('已有固件草案在校验，请等待当前校验完成。'); break;
    case 'FIRMWARE_PRESET_STALE': action = tr('草案已过期或不属于当前连接，请从原路径重新预检。'); break;
    case 'FIRMWARE_PRESET_CHANGED': action = tr('固件文件已变化，请重新选择并预检。'); break;
    case 'FIRMWARE_PRESET_LIMIT': action = tr('固件包超过草案校验的大小或时间限制；请按工位说明离线计算摘要。'); break;
    case 'FIRMWARE_PRESET_INVALID_ARGUMENT': action = tr('请传 platform 和 path 发起预检，或仅传 draftRef 查询结果。'); break;
    default: action = tr('固件预检未通过，请检查入口文件、依赖和读取权限。');
  }
  return { ok: false, code, approved: false, action, ...extra };
}

function report(task, compact = false) {
  if (task.error) return task.error;
  const base = { ok: true, approved: false, state: task.state, draftRef: task.ref };
  if (task.state === 'hashing') return { ...base, ...(!compact && task.info),
    progress: task.progress, nextCheckMs: 0, recommendedWaitMs: defaultWaitMs,
    action: tr('正在校验整包。用同一 draftRef 等待结果，无需执行等待命令。') };
  return { ...base,
    ...task.info, reusedDigest: task.reusedDigest === true,
    profileDraft: { platform: task.platform, firmwarePath: task.file, sha256: task.sha256 },
    requiredEnrollmentFields: ['id', 'mode', 'toolRoot', 'targetSerial', 'exclusiveUsb'],
    action: task.info.unattendedMcpModes.length
      ? tr('草案已就绪，尚未批准。请管理员核对设备和模式，将完整固件放入受保护目录后登记。')
      : tr('草案已就绪，但此固件未匹配已支持的刷机配置，不可直接提交刷机。'),
  };
}

function waitForDraft(task, ms, signal) {
  if (!ms || task.state !== 'hashing' || task.error || signal?.aborted || task.waiters.size >= 4) return;
  return new Promise(resolve => {
    const finish = () => {
      task.waiters.delete(finish);
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    task.waiters.add(finish);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

function createFirmwarePreparation({ resolve = resolvePresetEntry, preflight = preflightFirmware, digest = prepareDirectFirmware,
  revalidate = revalidateDirectFirmware, now = Date.now, timeoutMs = 180_000 } = {}) {
  const drafts = new Map();
  const digestCache = new Map();
  let active, closed = false;

  function wake(task) {
    for (const notify of task.waiters) notify();
  }
  function discardSession(owner) {
    if (active?.owner === owner) active.controller.abort();
    for (const [ref, task] of drafts) if (task.owner === owner) { drafts.delete(ref); wake(task); }
  }
  function release(task) {
    clearTimeout(task.timer);
    if (active === task) active = null;
    wake(task);
  }
  function ready(task, receipt, reusedDigest) {
    task.sha256 = receipt.sha256;
    task.info.checkedFiles = receipt.files.length;
    task.reusedDigest = reusedDigest;
    task.state = 'ready';
  }
  function preflightError(code) {
    if (code === 'missing-files') return 'FIRMWARE_PRESET_INCOMPLETE';
    if (code === 'firmware-changed') return 'FIRMWARE_PRESET_CHANGED';
    return 'FIRMWARE_PRESET_INVALID_FIRMWARE';
  }
  async function hash(task, inspection) {
    try {
      const receipt = await digest(task.platform, task.file, {
        expectedPreflight: inspection,
        signal: task.controller.signal,
        onProgress: ({ checked, total }) => Object.assign(task.progress, { checked, total }),
        onBytes: ({ readBytes, totalBytes }) => Object.assign(task.progress, { readBytes, totalBytes,
          percent: totalBytes ? Math.min(99, Math.floor(100 * readBytes / totalBytes)) : 0 }),
      });
      if (task.controller.signal.aborted) throw Error('Aborted');
      if (!/^[a-f\d]{64}$/.test(receipt?.sha256)) throw Error('Invalid digest');
      ready(task, receipt, false);
      if (digestCache.size >= 4) digestCache.delete(digestCache.keys().next().value);
      digestCache.set(task.cacheKey, { receipt, fingerprint: JSON.stringify(inspection), expiresAt: now() + 10 * 60_000 });
    } catch (error) {
      task.error = failure(task.controller.signal.aborted ? 'FIRMWARE_PRESET_LIMIT' : preflightError(error?.code));
    } finally { release(task); }
  }
  async function call(toolName, args, owner, requestSignal) {
    if (closed || typeof owner !== 'string' || toolName !== name || !args || typeof args !== 'object' || Array.isArray(args)) {
      return failure('FIRMWARE_PRESET_INVALID_ARGUMENT');
    }
    const keys = Object.keys(args);
    for (const [ref, task] of drafts) if (task.expiresAt <= now()) drafts.delete(ref);
    if (Object.hasOwn(args, 'draftRef')) {
      const ms = Object.hasOwn(args, 'waitMs') ? args.waitMs : defaultWaitMs;
      if (keys.some(key => key !== 'draftRef' && key !== 'waitMs') || typeof args.draftRef !== 'string' || !uuid.test(args.draftRef) ||
          !Number.isInteger(ms) || ms < 0 || ms > defaultWaitMs) return failure('FIRMWARE_PRESET_INVALID_ARGUMENT');
      const task = drafts.get(args.draftRef);
      if (task?.owner !== owner) return failure('FIRMWARE_PRESET_STALE');
      await waitForDraft(task, ms, requestSignal);
      return drafts.get(task.ref) === task ? report(task, true) : failure('FIRMWARE_PRESET_STALE');
    }
    const firstWait = Object.hasOwn(args, 'waitMs') ? args.waitMs : 0;
    if (keys.some(key => !['platform', 'path', 'waitMs'].includes(key)) ||
        !Number.isInteger(firstWait) || firstWait < 0 || firstWait > defaultWaitMs ||
        !platforms.includes(args.platform) || typeof args.path !== 'string' || args.path.length > 1024) {
      return failure('FIRMWARE_PRESET_INVALID_ARGUMENT');
    }
    if (active) return active.owner === owner && active.input === args.path && active.platform === args.platform && active.state === 'hashing'
      ? report(active) : failure('FIRMWARE_PRESET_BUSY');
    const task = { owner, ref: randomUUID(), platform: args.platform, input: args.path, controller: new AbortController(),
      state: 'checking', waiters: new Set(), progress: { checked: 0, total: null, readBytes: 0, totalBytes: null, percent: 0 },
      expiresAt: now() + timeoutMs + 15 * 60_000 };
    task.timer = setTimeout(() => task.controller.abort(), timeoutMs);
    task.timer.unref?.();
    active = task;
    let started = false;
    try {
      task.file = await resolve(args.platform, args.path);
      const inspection = await preflight(args.platform, task.file, { requireCanonical: true });
      if (closed || task.controller.signal.aborted) return failure('FIRMWARE_PRESET_LIMIT');
      const files = inspection.files || [];
      if (!inspection.ok) return failure(preflightError(inspection.code), { missingFiles: files.filter(file => file.status !== 'present').length });
      if (files.some(file => !dependencies.has(extname(file.name).toLowerCase()))) return failure('FIRMWARE_PRESET_INVALID_FIRMWARE');
      const sizeBytes = files.reduce((size, file) => size + (file.sizeBytes || 0), inspection.sizeBytes);
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes > maxBytes) return failure('FIRMWARE_PRESET_LIMIT');
      const desktopProfileModes = acceptedFlashProfiles.filter(profile => profile.platform === args.platform &&
        profile.chip === inspection.chip && (!profile.project || profile.project === inspection.project)).map(profile => profile.mode);
      const modeScope = describeMcpModeScope(args.platform, desktopProfileModes);
      task.info = { platform: args.platform, firmwarePath: task.file, chip: inspection.chip ?? null,
        sizeBytes, dependencyCount: files.length, firmwareCompatibilityVerified: false,
        ...modeScope, allowedModes: modeScope.unattendedMcpModes, allowedModesScope: 'unattended-mcp',
        ...(modeScope.modeRestrictions.length ? {
          modeNotice: tr('格式化后下载会清除设备数据。管理员须在工位方案设置 allowDataErase=true；用户明确同意擦除后，本次提交才可传 confirmDataErase=true。草案本身不授予权限。'),
        } : {}) };
      task.progress.totalBytes = sizeBytes;
      task.cacheKey = args.platform + ':' + task.file.toLowerCase();
      const cached = digestCache.get(task.cacheKey);
      if (cached) {
        digestCache.delete(task.cacheKey);
        // Reuse is only allowed for draft output. Enrollment and the writer
        // do their own independent package verification.
        const intact = cached.expiresAt > now() && cached.fingerprint === JSON.stringify(inspection) &&
          await revalidate(cached.receipt);
        if (closed || task.controller.signal.aborted) return failure('FIRMWARE_PRESET_LIMIT');
        if (intact) {
          ready(task, cached.receipt, true);
          digestCache.set(task.cacheKey, cached);
        }
      }
      if (drafts.size >= 12) drafts.delete(drafts.keys().next().value);
      drafts.set(task.ref, task);
      if (task.state === 'ready') return report(task);
      task.state = 'hashing';
      started = true;
      void hash(task, inspection);
      await waitForDraft(task, firstWait, requestSignal);
      return drafts.get(task.ref) === task ? report(task) : failure('FIRMWARE_PRESET_STALE');
    } catch (error) {
      const pathErrors = ['FIRMWARE_PRESET_PATH_INVALID', 'FIRMWARE_PRESET_ENTRY_NOT_FOUND', 'FIRMWARE_PRESET_ENTRY_AMBIGUOUS'];
      return failure(pathErrors.includes(error?.code) ? error.code : 'FIRMWARE_PRESET_INVALID_FIRMWARE');
    } finally { if (!started) release(task); }
  }
  return { tools, call, discardSession, dispose() {
    closed = true;
    active?.controller.abort();
    const abandoned = [...drafts.values()];
    drafts.clear();
    digestCache.clear();
    for (const task of abandoned) wake(task);
  } };
}

module.exports = { createFirmwarePreparation };
