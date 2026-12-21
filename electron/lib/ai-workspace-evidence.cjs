const { createHash } = require('node:crypto');
const { tr } = require('./localization.cjs');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');
const limits = require('./ai-workspace-limits.cjs');
const { normalizeSelection, selectLines } = require('./ai-workspace-selection.cjs');
const { APP_CHECKS, LOG_SNAPSHOT_BYTES, assertLogSnapshot, diagnosticChecks, diagnosticCommand, normalizeDiagnostic } = require('./ai-workspace-diagnostics.cjs');
const { isHarmonyDevice } = require('./device-platform.cjs');

const MAX_SOURCE_BYTES = limits.sourceBytes;
const MAX_EVIDENCE_BYTES = limits.evidenceBytes;
const fail = (code, message) => Object.assign(new Error(message), { code });
const digest = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 24);

function checks(platform, capabilities) {
  return diagnosticChecks(platform, capabilities);
}

function stripControls(text) {
  return String(text).replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function sanitize(value) {
  return redactWorkspaceText(stripControls(value)).replace(/((?:--)?(?:password|passwd|api[_-]?key|access[_-]?token|secret)\s+)[^\s]+/gi, '$1[REDACTED]');
}

function boundedText(value, bytes = 8 * 1024) {
  const string = String(value);
  let startCharacter = Math.max(0, string.length - bytes);
  if (startCharacter && /[\uDC00-\uDFFF]/.test(string[startCharacter])) startCharacter++;
  const input = Buffer.from(string.slice(startCharacter), 'utf8');
  if (input.length <= bytes) return { text: input.toString('utf8'), truncated: startCharacter > 0 };
  // Keep recent evidence; never cut into a UTF-8 continuation byte.
  let start = input.length - bytes;
  while (start < input.length && (input[start] & 0xc0) === 0x80) start++;
  return { text: input.subarray(start).toString('utf8'), truncated: true };
}

// Batch retained rows without joining a whole log or cloning an entire serial
// session into the worker. Always keep binary serial frames intact.
async function* retainedChunks(rows, signal, renderSerial) {
  for (let start = 0; start < rows.length;) {
    if (signal?.aborted) throw fail('CANCELLED', tr('操作已取消'));
    let end = start, size = 0;
    const parts = [];
    while (end < rows.length && end - start < 512 && size < 128 * 1024) {
      const row = rows[end++];
      if (renderSerial) size += row.bytes;
      else { const raw = row.raw || ''; parts.push(raw); size += raw.length; }
    }
    const text = renderSerial ? await renderSerial(rows.slice(start, end)) : parts.join('\n');
    yield start ? '\n' + text : text;
    start = end;
    if (start < rows.length) await new Promise(resolve => setImmediate(resolve));
  }
}

function freezeEntry(source, index, now, selection = normalizeSelection()) {
  // Large inputs are processed by ai-material-freeze before this inline path.
  if (typeof source.text !== 'string') throw fail('AI_EVIDENCE_INPUT', tr('证据选择无效或内容过长。'));
  if (Buffer.byteLength(source.text) > MAX_SOURCE_BYTES) throw Object.assign(fail('AI_EVIDENCE_LIMIT', tr('完整证据及来源信息超过 20 MiB，请减少材料或缩小选段后重试；未截断内容。')), { safe: true });
  const windowed = Boolean(source.windowInfo);
  const original = stripControls(source.text);
  const selected = selectLines(original, source.kind, selection);
  // Preserve one-to-one line positions even when a multiline key is redacted.
  const mask = block => block.split(/\r\n?|\n/).map(() => '[REDACTED]').join('\n');
  const protectedLines = original.replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/g, mask)
    .replace(/^[\s\S]*?-----END [^-\n]*PRIVATE KEY-----/, mask).replace(/\r\n?/g, '\n').split('\n');
  const rows = selected.indexes.map(position => ({ position, text: sanitize(protectedLines[position]) }));
  const events = [];
  rows.forEach((row, line) => {
    const event = selected.observations[row.position];
    if (event && events.length < 256) events.push({ line: line + 1, timestamp: event.timestamp, clockBasis: event.clockBasis });
  });
  const uncertain = rows.some(row => !selected.observations[row.position]
    || selected.observations[row.position].clockBasis !== 'explicit-offset');
  return { id: `E${index + 1}`, source: source.kind, label: sanitize(source.label),
    evidenceKind: source.checkId ? `${source.kind}:${source.checkId}` : source.kind,
    target: sanitize(source.target || ''), capturedAt: new Date(source.capturedAt ?? now).toISOString(),
    timeBasis: source.timeBasis || tr('采集时间；内容中的设备时钟未经同步'),
    text: rows.map((row, line) => `[L${line + 1}] ${row.text}`).join('\n'), numbered: true,
    ...(source.kind === 'hdc' || source.platform === 'harmony' ? { platform: 'harmony' } : {}),
    targetKey: ['adb', 'hdc'].includes(source.kind) || source.deviceId ? digest(`device:${source.deviceId || source.target}`)
      : source.target && source.kind !== 'text' && source.target !== tr('文件来源') ? digest(`${source.kind}:${source.target}`) : null,
    truncated: Boolean(source.truncated || windowed || rows.length < selected.selectedLineCount),
    redactions: rows.filter(row => row.text !== selected.lines[row.position]).length,
    lineCount: rows.length, originalLineCount: selected.originalLineCount,
    selectedLineCount: selected.selectedLineCount, retainedLineCount: rows.length,
    ...(windowed ? { selectionWarning: tr('仅筛选最近的有界缓冲窗口；行数与行号只覆盖此窗口，更早的匹配可能未包含。'),
      ...(source.windowInfo ? { windowInfo: source.windowInfo } : {}) } : { originalLineNumbers: rows.map(row => row.position + 1) }), events,
    ...(uncertain || selected.omittedUnknownTimeLines ? { timeWarning: tr('时间仅代表各来源自身时钟；无年份或未知时间的内容不能确定跨源先后关系。时间筛选会排除无法匹配的时间行。') } : {}) };
}

function createEvidenceAdapter({ getLogs = () => [], getSerial = () => ({}), getSsh = () => [], readSsh, runAdb, now = Date.now, processor, harmony }) {
  const harmonyEvidence = () => harmony || (harmony = require('./harmony-evidence.cjs').createHarmonyEvidence());
  function descriptors() {
    const result = [];
    for (const log of getLogs({ retained: true })) {
      if (!log.entries?.length) continue;
      const id = `log:${digest(`${log.source}:${log.deviceId || ''}:${log.identity}`)}`;
      const label = log.source === 'file' ? tr('已打开的日志文件') : isHarmonyDevice(log.deviceId) ? tr('HiLog 日志缓冲') : tr('ADB 日志缓冲');
      result.push({ id, label, kind: 'log',
        detail: log.deviceId || tr('文件来源'), read: signal => ({ kind: 'log', label, ...(isHarmonyDevice(log.deviceId) ? { platform: 'harmony' } : {}),
          target: log.deviceId || tr('文件来源'), deviceId: log.deviceId || null,
          textChunks: () => retainedChunks(log.entries, signal), truncated: Boolean(log.truncated) }) });
    }
    for (const [workspace, state] of Object.entries(getSerial())) {
      const rows = (state.entries || []).filter(row => row.sessionId === state.sessionId);
      if (!rows.length || !state.sessionId) continue;
      const label = workspace === 'terminal' ? tr('串口终端') : tr('RS232 调试');
      result.push({ id: `serial:${workspace}:${digest(state.sessionId)}`, kind: 'serial', label, detail: state.path,
        read: signal => {
          const process = processor || require('./ai-workspace-compute.cjs').computeWorkspaceJob;
          const renderSerial = async batch => {
            const frames = batch.map(({ time, direction, bytes, hex }) => ({ time, direction, bytes, hex }));
            const captured = await process('serial-snapshot', { rows: frames, maxRecords: batch.length,
              maxBytes: MAX_SOURCE_BYTES, originalRecords: batch.length }, { signal });
            if (captured.truncated) throw fail('AI_EVIDENCE_INPUT', tr('证据选择无效或内容过长。'));
            return captured.text;
          };
          return { kind: 'serial', label, target: `${state.path} · ${workspace}`,
            timeBasis: tr('每行前缀为本机接收或发送时间，非设备事件时间'),
            textChunks: () => retainedChunks(rows, signal, renderSerial), truncated: Number(state.evicted) > 0 };
        } });
    }
    for (const item of getSsh()) {
      result.push({ id: `ssh:${digest(`${item.sessionId}:${item.terminalId}`)}`, kind: 'ssh', label: item.title,
        detail: `${item.name} · ${item.host}`, read: () => ({ kind: 'ssh', label: item.title, target: `${item.name} · ${item.host}`,
          timeBasis: tr('终端缓冲快照；无可靠逐行时间，不可据此确定跨源先后顺序'),
          ...readSsh(item) }) });
    }
    return result;
  }

  async function adbRead(deviceId, args, signal, maxBuffer = 128 * 1024) {
    if (signal?.aborted) throw fail('CANCELLED', tr('操作已取消'));
    let child;
    const stop = () => { try { child?.kill(); } catch {} };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const result = await runAdb(['-s', deviceId, ...args], { timeoutMs: 12000, maxBuffer,
        isCancelled: () => Boolean(signal?.aborted), onProcess: process => { child = process; if (signal?.aborted) stop(); } });
      if (signal?.aborted) throw fail('CANCELLED', tr('操作已取消'));
      if (args[0] === 'logcat') assertLogSnapshot(result);
      if (!result.ok) throw fail('AI_EVIDENCE_ADB', tr('设备读取失败，请检查所选设备的连接和授权后重试。'));
      return String(result.stdout || '');
    } finally { signal?.removeEventListener('abort', stop); }
  }

  async function collect({ deviceId, selectedChecks = [], sourceIds = [], text = '', selection: requestedSelection, diagnostic: requestedDiagnostic, signal }) {
    const selection = normalizeSelection(requestedSelection);
    const diagnostic = normalizeDiagnostic(requestedDiagnostic);
    if (!Array.isArray(selectedChecks) || selectedChecks.length > 7 || selectedChecks.some(id => !checks().some(check => check.id === id))
      || new Set(selectedChecks).size !== selectedChecks.length || !Array.isArray(sourceIds) || sourceIds.length > 8 || new Set(sourceIds).size !== sourceIds.length
      || typeof text !== 'string') throw fail('AI_EVIDENCE_INPUT', tr('证据选择无效或内容过长。'));
    if (selectedChecks.length && (typeof deviceId !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,160}$/.test(deviceId))) throw fail('AI_DEVICE_REQUIRED', tr('请选择有效的目标设备。'));
    for (const id of selectedChecks) if (APP_CHECKS.includes(id)) diagnosticCommand(id, diagnostic);
    // Snapshot buffered sources before awaiting any device read. Re-listing also
    // rejects a source whose session/file changed after the selection was shown.
    const available = sourceIds.length ? descriptors() : [];
    const selectedSources = sourceIds.map(id => {
      const item = available.find(source => source.id === id);
      if (!item) throw fail('AI_SOURCE_CHANGED', tr('所选来源已变化，请刷新来源后重新选择。'));
      return item;
    });
    const snapshots = selectedSources.length ? await Promise.all(selectedSources.map(item => Promise.resolve().then(() => item.read(signal)))) : [];
    const raw = snapshots.map(capture => ({ ...capture, capturedAt: now() }));
    if (text.trim()) raw.push({ kind: 'text', label: tr('手动补充'), target: '', text, capturedAt: now(), timeBasis: tr('用户提供内容，事件时间未经验证') });
    if (selectedChecks.length) {
      if (isHarmonyDevice(deviceId)) {
        const first = await harmonyEvidence().verifyTarget(deviceId, signal);
        for (const id of selectedChecks) raw.push({ ...await harmonyEvidence().readCheck(deviceId, id, diagnostic, signal),
          label: checks('harmony').find(check => check.id === id).label, capturedAt: now() });
        const last = await harmonyEvidence().verifyTarget(deviceId, signal);
        if (first.generation !== last.generation) throw fail('AI_SOURCE_CHANGED', tr('所选来源已变化，请刷新来源后重新选择。'));
      } else {
      const state = await adbRead(deviceId, ['get-state'], signal);
      if (state.trim() !== 'device') throw fail('AI_DEVICE_OFFLINE', tr('所选设备已离线，未切换到其他设备。'));
      for (const id of selectedChecks) {
        let output, unavailable = false;
        if (APP_CHECKS.includes(id)) {
          try { output = await adbRead(deviceId, diagnosticCommand(id, diagnostic), signal, 256 * 1024); }
          catch (error) { if (signal?.aborted || error.code === 'CANCELLED') throw error; unavailable = true; output = ''; }
        } else if (id === 'device_info') {
          const values = [];
          for (const property of ['ro.product.manufacturer', 'ro.product.model', 'ro.build.version.release', 'ro.build.version.sdk']) {
            values.push(`${property}: ${(await adbRead(deviceId, ['shell', 'getprop', property], signal)).trim()}`);
          }
          values.push(`uptime: ${(await adbRead(deviceId, ['shell', 'cat', '/proc/uptime'], signal)).trim()}`);
          output = values.join('\n');
        } else if (id === 'logcat_snapshot') output = await adbRead(deviceId, ['logcat', '-d', '-v', 'threadtime'], signal, LOG_SNAPSHOT_BYTES);
        else {
          const values = [];
          for (const args of [['shell', 'cat', '/proc/meminfo'], ['shell', 'cat', '/proc/stat'], ['shell', 'df', '/data']]) {
            values.push(`${args.slice(1).join(' ')}\n${await adbRead(deviceId, args, signal)}`);
          }
          output = values.join('\n');
        }
        raw.push({ kind: 'adb', checkId: id, label: checks().find(check => check.id === id).label, target: deviceId, text: output, capturedAt: now(),
          ...(APP_CHECKS.includes(id) ? { diagnostic, unavailable } : {}) });
      }
      if ((await adbRead(deviceId, ['get-state'], signal)).trim() !== 'device') throw fail('AI_DEVICE_OFFLINE', tr('所选设备已离线，未切换到其他设备。'));
      }
    }
    if (signal?.aborted) throw fail('CANCELLED', tr('操作已取消'));
    if (!raw.length || raw.every(item => !item.textChunks && !item.text.trim() && !item.unavailable)) throw fail('AI_EVIDENCE_EMPTY', tr('没有可分析的证据，请选择来源或补充文本。'));
    const process = processor || require('./ai-workspace-compute.cjs').computeWorkspaceJob;
    const frozen = await require('./ai-material-freeze.cjs').freezeMaterials(raw, selection, now(), { processor: process, signal });
    const entries = frozen.entries;
    if (entries.every(entry => !entry.text.trim())) throw fail('AI_EVIDENCE_EMPTY', tr('没有可分析的证据，请选择来源或补充文本。'));
    return frozen;
  }
  return { list: () => descriptors().map(({ read: _read, ...item }) => item), collect,
    async verifyTarget(deviceId, signal) {
      if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,160}$/.test(deviceId)) throw fail('AI_DEVICE_REQUIRED', tr('请选择有效的目标设备。'));
      if (isHarmonyDevice(deviceId)) { await harmonyEvidence().verifyTarget(deviceId, signal); return; }
      if ((await adbRead(deviceId, ['get-state'], signal)).trim() !== 'device') throw fail('AI_DEVICE_OFFLINE', tr('所选设备已离线，未切换到其他设备。'));
    } };
}

module.exports = { createEvidenceAdapter, checks, sanitize, stripControls, boundedText, freezeEntry, MAX_SOURCE_BYTES, MAX_EVIDENCE_BYTES };
