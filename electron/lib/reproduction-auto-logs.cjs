const { StringDecoder } = require('node:string_decoder');
const { isHarmonyDevice } = require('./device-platform.cjs');
const { parseHiLogLine } = require('./harmony-log.cjs');

function automaticLogKind(text, harmony) {
  if (harmony) {
    const entry = parseHiLogLine(text);
    if (!entry || !['E', 'F'].includes(entry.level)) return '';
    if (/\b(?:JS_CRASH|CPP_CRASH|APP_CRASH)\b/i.test(entry.message)) return 'crash';
    if (/\b(?:APP_FREEZE|AppFreeze)\b/i.test(entry.message)) return 'anr';
    return '';
  }
  const frame = /^\d\d-\d\d\s+[\d:.]+\s+\d+\s+\d+\s+([VDIWEF])\s+([^:]{1,128}):\s*(.*)$/.exec(text);
  if (!frame) return '';
  const [, level, rawTag, message] = frame;
  const tag = rawTag.trim();
  if (tag === 'am_crash' || tag === 'AndroidRuntime' && ['E', 'F'].includes(level) && /^FATAL EXCEPTION\b/.test(message)
      || tag === 'libc' && level === 'F' && /^Fatal signal \d+\b/i.test(message)) return 'crash';
  if (tag === 'am_anr' || tag === 'ActivityManager' && /^ANR in\s/.test(message)) return 'anr';
  return '';
}

function openAutomaticLogs(deviceId, handlers, deviceRef, { spawnAdb = require('./adb-runtime.cjs').spawnAdb,
  spawnHiLog = require('./harmony-log.cjs').spawnHiLog, triggerOnly = false, performanceOnly = false } = {}) {
  const harmony = isHarmonyDevice(deviceId);
  // The existing read-only commands tail one old line; that initial copy cannot trigger a new incident.
  const child = harmony ? spawnHiLog(deviceId, { maxLines: 1, deviceRef })
    : spawnAdb(['-s', deviceId, 'logcat', '-b', 'main', '-b', 'system', '-b', 'crash', '-b', 'events', '-v', 'threadtime', '-T', '1',
      ...(triggerOnly?['am_anr:I','am_crash:I','ActivityManager:E','AndroidRuntime:E','libc:F','Choreographer:I','*:S']:performanceOnly?['*:I']:[])],
      deviceRef?{deviceRef}:{});
  const decoder = new StringDecoder('utf8');
  let pending = '', dropping = false, tail = true, stopped = false;
  function consume(line) {
    const text = line.replace(/\r$/, '');
    if (!text || /^-+\s+beginning of\s/i.test(text)) return;
    if (tail) { tail = false; return; }
    handlers.onLog({ text, kind: performanceOnly ? '' : automaticLogKind(text, harmony) });
  }
  let second = 0, volume = 0;
  child.stdout.on('data', bytes => {
    if (stopped) return;
    if (performanceOnly) {
      // Bound decoding work too, and never join lines across a discarded chunk.
      const current = Math.floor(Date.now() / 1000);
      if (current !== second) { second = current; volume = 0; }
      volume += bytes.length;
      if (volume > 128 * 1024) {
        decoder.end(); pending = ''; dropping = true; handlers.onLoss();
        return;
      }
    }
    const parts = decoder.write(bytes).split('\n');
    for (const [index, part] of parts.entries()) {
      if (!dropping) {
        if (pending.length + part.length > 8192) { pending = ''; dropping = true; tail = false; handlers.onLoss(); }
        else pending += part;
      }
      if (index < parts.length - 1) {
        if (!dropping) consume(pending);
        pending = ''; dropping = false;
      }
    }
  });
  child.stderr.resume();
  const ended = () => {
    if (stopped) return;
    stopped = true;
    if (pending || dropping) handlers.onLoss();
    handlers.onEnd();
  };
  child.on('error', ended);
  child.on('close', ended);
  return { stop() { if (stopped) return; stopped = true; child.kill(); } };
}

module.exports = { openAutomaticLogs, automaticLogKind };
