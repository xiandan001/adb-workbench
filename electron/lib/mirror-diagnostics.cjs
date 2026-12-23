const { types } = require('node:util');

const EVENTS = new Set(['opening', 'tool-version', 'probe', 'spawn', 'startup-check', 'ready', 'startup-unconfirmed', 'exit', 'failure', 'stop']);
const PHASES = ['validation', 'audio-probe', 'launch', 'awaiting-consent', 'awaiting-first-frame', 'streaming', 'stopping', 'ended'];
const REASONS = ['NONE', 'SPAWN_FAILED', 'CLEAN_EXIT', 'EARLY_EXIT', 'DEVICE_DISCONNECTED', 'AUDIO_CAPTURE', 'VIDEO_ENCODER', 'VIDEO_DECODER', 'TRANSPORT', 'AUTHORIZATION', 'BACKPRESSURE', 'PROTOCOL_INVALID', 'FIRST_FRAME_TIMEOUT', 'WINDOW_CLOSED', 'USER_STOP', 'STARTUP_UNCONFIRMED', 'UNKNOWN',
  'ADB_SYNC_CLOSED', 'ADB_PUSH_FAILED', 'ADB_STORAGE_FULL', 'ADB_WRITE_DENIED', 'ADB_TIMEOUT'];
const SIGNALS = ['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGPIPE', 'SIGHUP', 'SIGBREAK', 'SIGILL', 'SIGFPE', 'SIGBUS', 'SIGQUIT', 'UNKNOWN'];
const ENUMS = { phase: PHASES, reason: REASONS, signal: SIGNALS, videoCodec: ['default', 'unknown', 'h264', 'h265', 'av1'], audioMode: ['default', 'required-probe', 'disabled'], readiness: ['texture', 'decoded-frame', 'process-grace', 'unconfirmed'] };
const FIELDS = [...Object.keys(ENUMS), 'exitCode', 'durationMs', 'mirrorNumber', 'attemptNumber', 'width', 'height', 'toolVersion', 'diagnosticPartial', 'diagnosticTail'];
function fields(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return key => descriptors[key] && Object.hasOwn(descriptors[key], 'value') ? descriptors[key].value : undefined;
}
function reasonTail(value) {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > 3 || Reflect.ownKeys(value).length !== value.length + 1) return null;
  const output = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !REASONS.includes(descriptor.value) || output.includes(descriptor.value)) return null;
    output.push(descriptor.value);
  }
  return output;
}
function normalizeMirrorLogEvent(value) {
  const get = fields(value);
  if (!get || get('source') !== 'mirror' || !EVENTS.has(get('event')) || !['adb', 'hdc'].includes(get('transport'))) return null;
  const row = { source: 'mirror', event: get('event'), transport: get('transport') };
  for (const [key, allowed] of Object.entries(ENUMS)) if (allowed.includes(get(key))) row[key] = get(key);
  if (Number.isInteger(get('exitCode')) && get('exitCode') >= -2147483648 && get('exitCode') <= 4294967295) row.exitCode = get('exitCode');
  for (const key of ['durationMs', 'mirrorNumber', 'attemptNumber']) if (Number.isSafeInteger(get(key)) && get(key) >= 0 && get(key) <= 1e12) row[key] = get(key);
  for (const key of ['width', 'height']) if (Number.isSafeInteger(get(key)) && get(key) >= 0 && get(key) <= 16384) row[key] = get(key);
  if (typeof get('toolVersion') === 'string' && /^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(get('toolVersion'))) row.toolVersion = get('toolVersion');
  if (typeof get('diagnosticPartial') === 'boolean') row.diagnosticPartial = get('diagnosticPartial');
  const tail = reasonTail(get('diagnosticTail')); if (tail) row.diagnosticTail = tail;
  return row;
}

const unauthorized = /unauthorized|SecurityException|not authorized|adb(?:\.exe)?\s+shell:.*permission denied/i;
const disconnected = /device.*(?:disconnected|offline|not found)|could not find any ADB device|no devices?\/emulators? found/i;
const pushFailure = /\badb(?:\.exe)? push\b.*(?:returned with value -?[1-9]|failed|error)|\badb(?:\.exe)?:.*failed to (?:copy|push)\b/i;

// The caller knows the probe is a transfer. A scrcpy stream needs extra push evidence.
function classifyAdbTransferError(text) {
  if (typeof text !== 'string' || !text) return null;
  const sample = text.slice(0, 4096);
  if (unauthorized.test(sample)) return 'AUTHORIZATION';
  if (disconnected.test(sample)) return 'DEVICE_DISCONNECTED';
  if (/no space left on device|ENOSPC|disk quota exceeded/i.test(sample)) return 'ADB_STORAGE_FULL';
  if (/permission denied|read-only file system|operation not permitted|EROFS|EACCES/i.test(sample)) return 'ADB_WRITE_DENIED';
  if (/connect failed:\s*closed\b|connection reset by peer|broken pipe/i.test(sample)) return 'ADB_SYNC_CLOSED';
  if (/\b(?:timed? out|timeout|ETIMEDOUT)\b/i.test(sample)) return 'ADB_TIMEOUT';
  return pushFailure.test(sample) ? 'ADB_PUSH_FAILED' : null;
}

function createMirrorDiagnostics({ transport, mirrorNumber, attemptNumber, phase = 'launch', audioMode = 'default', videoCodec = 'default', record = () => {}, now = Date.now } = {}) {
  const startedAt = now(), reasons = [], channels = new Map();
  let metadata = { transport, mirrorNumber, attemptNumber, phase, audioMode, videoCodec }, ended = false, disposed = false, partial = false, videoReady = false, audioStartupFailure = false, audioMention = false, demuxFailure = false;
  function emit(event, extra = {}) {
    if (disposed || ended) return null;
    const get = fields(extra), input = { ...metadata, source: 'mirror', event, diagnosticPartial: partial, diagnosticTail: [...reasons] };
    if (get) for (const key of FIELDS) if (get(key) !== undefined) input[key] = get(key);
    const row = normalizeMirrorLogEvent(input); if (!row) return null;
    for (const key of ['phase', 'width', 'height', 'toolVersion', 'audioMode', 'videoCodec']) if (row[key] !== undefined) metadata[key] = row[key];
    try { record(row); } catch { /* Optional diagnostics cannot change playback. */ }
    return row;
  }
  let deviceUnavailable = false, failureReason, transferHint, pushFailed = false;
  function transferFailure(text) {
    if (transport !== 'adb' || videoReady || !/\badb(?:\.exe)?(?:\s+push\b|:)/i.test(text)) return null;
    const hint = classifyAdbTransferError(text);
    if (hint === 'AUTHORIZATION' || hint === 'DEVICE_DISCONNECTED') return hint;
    // adb's stderr can precede scrcpy's command result on a separate pipe.
    if (hint && hint !== 'ADB_PUSH_FAILED') transferHint = hint;
    pushFailed ||= pushFailure.test(text);
    // A bare adb write denial is not proof that the USB debugging key is unauthorized.
    if (!pushFailed && hint === 'ADB_WRITE_DENIED') return 'UNKNOWN';
    return pushFailed ? transferHint || 'ADB_PUSH_FAILED' : null;
  }
  function classify(text) {
    const version = /^scrcpy\s+(\d{1,5}(?:\.\d{1,5}){1,3})(?:\s|$)/m.exec(text)?.[1];
    if (version && version !== metadata.toolVersion) emit('tool-version', { toolVersion: version });
    const size = /INFO:\s+(?:(?:New|Initial)\s+)?Texture(?:\s+\(D3D11VA\))?:\s*(\d{1,5})x(\d{1,5})\b/i.exec(text);
    if (size && Number(size[1]) > 0 && Number(size[2]) > 0 && Number(size[1]) <= 16384 && Number(size[2]) <= 16384) {
      videoReady = true;
      metadata.width = Number(size[1]); metadata.height = Number(size[2]);
    }
    audioMention ||= /audio/i.test(text); demuxFailure ||= text.includes('Demuxer error');
    const audio = text.includes('Cannot create AudioRecord') || text.includes("Demuxer 'audio': stream configuration error") || demuxFailure && audioMention;
    audioStartupFailure ||= audio;
    const problem = /ERROR|Exception|failed|cannot|could not|disconnected|unauthorized|permission denied/i.test(text);
    const reason = transferFailure(text) || (audio ? 'AUDIO_CAPTURE' : unauthorized.test(text) || /permission denied/i.test(text) ? 'AUTHORIZATION'
      : disconnected.test(text) ? 'DEVICE_DISCONNECTED'
        : problem && /decoder|decoding/i.test(text) ? 'VIDEO_DECODER'
          : problem && /MediaCodec|encoder/i.test(text) ? 'VIDEO_ENCODER'
            : problem && /connection|broken pipe|socket|demuxer/i.test(text) ? 'TRANSPORT' : problem ? 'UNKNOWN' : null);
    if (reason && reason !== 'UNKNOWN' && reason !== 'TRANSPORT' && !deviceUnavailable) {
      deviceUnavailable = reason === 'DEVICE_DISCONNECTED' || reason === 'AUTHORIZATION';
      if (deviceUnavailable || !failureReason || failureReason === 'ADB_PUSH_FAILED') failureReason = reason;
    }
    if (reason && !reasons.includes(reason)) { reasons.push(reason); if (reasons.length > 3) reasons.shift(); }
  }
  function output(data, name = 'stdout') {
    if (disposed || ended) return { videoReady, audioStartupFailure, deviceUnavailable };
    let channel = channels.get(name);
    if (!channel) { if (!['stdout', 'stderr'].includes(name)) return { videoReady, audioStartupFailure }; channel = { buffer: Buffer.alloc(0), skipping: false }; channels.set(name, channel); }
    if (typeof data === 'string' && data.length > 4096) partial = true;
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === 'string' ? data.slice(0, 4096) : '');
    for (let offset = 0; offset < bytes.length;) {
      const newline = bytes.indexOf(10, offset), end = newline < 0 ? bytes.length : newline;
      if (!channel.skipping) {
        const room = 2048 - channel.buffer.length, take = Math.min(room, end - offset);
        if (take) channel.buffer = Buffer.concat([channel.buffer, bytes.subarray(offset, offset + take)]);
        classify(channel.buffer.toString('utf8'));
        if (take < end - offset) { partial = true; channel.buffer = Buffer.alloc(0); channel.skipping = true; }
      }
      if (newline < 0) break;
      channel.buffer = Buffer.alloc(0); channel.skipping = false; offset = newline + 1;
    }
    return { videoReady, audioStartupFailure, deviceUnavailable, ...(failureReason && { failureReason }) };
  }
  function clear() { for (const channel of channels.values()) channel.buffer = Buffer.alloc(0); channels.clear(); }
  return { output, event: emit,
    finish(event, extra = {}) {
      if (disposed || ended) return;
      const get = fields(extra), safe = {};
      if (get) for (const key of FIELDS) if (get(key) !== undefined) safe[key] = get(key);
      const reason = failureReason && (!safe.reason || ['EARLY_EXIT', 'TRANSPORT', 'UNKNOWN'].includes(safe.reason))
        ? failureReason : safe.reason || reasons.at(-1) || 'UNKNOWN';
      emit(event, { ...safe, phase: 'ended', durationMs: Math.max(0, Math.min(1e12, Math.round(now() - startedAt))), reason });
      ended = true; clear();
    },
    bufferedBytes: () => [...channels.values()].reduce((total, channel) => total + channel.buffer.length, 0),
    dispose() { disposed = true; clear(); },
  };
}
function mirrorFailureReason(code) {
  const reasons = { MEDIA_BACKPRESSURE: 'BACKPRESSURE', MEDIA_PROTOCOL: 'PROTOCOL_INVALID', MEDIA_SOCKET: 'TRANSPORT', MEDIA_CLOSED: 'TRANSPORT', HDC_MEDIA: 'TRANSPORT', NON_LOOPBACK_FORWARD: 'TRANSPORT',
    CAPTURE_TIMEOUT: 'FIRST_FRAME_TIMEOUT', CAPTURE_DENIED: 'AUTHORIZATION', CAPTURE_ENDED: 'CLEAN_EXIT', CANCELLED: 'USER_STOP', DEVICE_CHANGED: 'DEVICE_DISCONNECTED', WINDOW_CLOSED: 'WINDOW_CLOSED',
    AGENT_UNAVAILABLE: 'SPAWN_FAILED', AGENT_INTEGRITY: 'SPAWN_FAILED', AGENT_HANDSHAKE: 'SPAWN_FAILED', UITEST_CHANGED: 'SPAWN_FAILED', UITEST_UNSUPPORTED: 'SPAWN_FAILED', ABI_UNSUPPORTED: 'SPAWN_FAILED' };
  return typeof code === 'string' && Object.hasOwn(reasons, code) ? reasons[code] : 'UNKNOWN';
}
module.exports = { createMirrorDiagnostics, normalizeMirrorLogEvent, mirrorFailureReason, classifyAdbTransferError };
