'use strict';

const { normalizeLogIncidentRequest, readLogIncidentContext } = require('./log-incident-context.cjs');
const { parseLogLine } = require('./log-line-parser.cjs');

// Enough for 80 chart points at the slowest UI interval (10 s) and both 30 s margins.
const SECONDS = 900;
const PER_SECOND = 5;
const MAX_CHARS = 512;

function createPerformanceLogBuffer({ open, now = Date.now } = {}) {
  const sessions = new Map();
  function stop(id) {
    const session = sessions.get(id);
    if (!session || session.state !== 'running') return;
    session.state = 'stopped';
    session.ended = now();
    try { session.stream.stop(); } catch { /* Transport already closed. */ }
    session.stream = null;
  }
  function clear() {
    for (const id of sessions.keys()) stop(id);
    sessions.clear();
  }
  function sync(devices) {
    const earliest = Math.floor(now() / 1000) - SECONDS + 1;
    for (const [id, session] of sessions) {
      const next = devices.find(device => device.id === id);
      if (next && ['device','unconfirmed'].includes(next.status) &&
          ['generation','transportId','serverSession'].every(key => session.ref[key] === next[key]) &&
          (session.state === 'running' || now() - session.ended < SECONDS * 1000)) {
        // A quiet source may never wrap the ring. Purge old previews on discovery.
        session.buckets.forEach((bucket,index) => {
          if (bucket.second < earliest) delete session.buckets[index];
        });
        continue;
      }
      stop(id);
      sessions.delete(id);
    }
  }

  function start(ref) {
    if (!ref?.id || ref.status !== 'device' || !Number.isSafeInteger(ref.generation)) return false;
    const id = ref.id;
    stop(id);
    const session = { ref, state:'running', buckets:new Array(SECONDS), seq:0 };
    sessions.set(id, session);
    function receive(text) {
      if (session.state !== 'running') return;
      const receivedAt = now(), second = Math.floor(receivedAt / 1000);
      const index = second % SECONDS;
      let bucket = session.buckets[index];
      if (bucket?.second !== second) {
        bucket = session.buckets[index] = { second, entries:[], loss:false };
      }
      if (!text) { bucket.loss = true; return; }
      // Look only at the severity in the header, not words in the message.
      const level = /^\d\d-\d\d\s+[\d:.]+\s+\d+\s+\d+\s+([WEF])\s/.exec(text)?.[1];
      const priority = level === 'F' ? 3 : level === 'E' ? 2 : level === 'W' ? 1 : 0;
      if (bucket.entries.length >= PER_SECOND) {
        bucket.loss = true;
        if (!priority) return;
        let lowest = 0;
        for (let i=1; i<bucket.entries.length; i++) {
          if (bucket.entries[i].priority < bucket.entries[lowest].priority) lowest = i;
        }
        if (priority <= bucket.entries[lowest].priority) return;
        bucket.entries.splice(lowest, 1);
      }
      // Detach short previews from the potentially large parent stream chunk.
      const preview = text.slice(0, MAX_CHARS).replace(/[\uD800-\uDBFF]$/, '');
      const raw = Buffer.from(preview).toString();
      bucket.entries.push({
        source:'realtime', id:++session.seq, deviceId:id, receivedAt, raw, priority, clipped:raw.length < text.length
      });
    }
    function failed() {
      if (session.state !== 'running') return;
      session.state = 'failed';
      session.ended = now();
      session.stream = null;
    }
    try {
      const tap = open || require('./reproduction-auto-logs.cjs').openAutomaticLogs;
      session.stream = tap(id, {
        onLog: ({text}) => receive(text), onLoss: () => receive(), onEnd: failed,
      }, ref, { performanceOnly:true });
    } catch { failed(); }
    return session.state === 'running';
  }

  function read(request) {
    if (!normalizeLogIncidentRequest(request)) return null;
    const session = sessions.get(request.deviceId);
    if (!session) return null;
    const second = Math.floor(request.timestamp / 1000);
    const earliest = Math.floor(now() / 1000) - SECONDS + 1;
    const entries = [];
    let truncated = second - 30 < earliest;
    for (let t = Math.max(earliest, second - 30); t <= second + 30; t++) {
      const bucket = session.buckets[t % SECONDS];
      if (bucket?.second !== t) continue;
      entries.push(...bucket.entries);
      truncated ||= bucket.loss;
    }
    const result = readLogIncidentContext(request, { entries, deviceId:request.deviceId, truncated });
    const clips = new Set(entries.filter(entry => entry.clipped).map(entry => entry.id));
    for (const row of result.rows) {
      const parsed = parseLogLine('realtime', row.raw, { now:row.receivedAt, id:row.id });
      row.level = parsed.level || '';
      row.tag = (parsed.tag || '').slice(0, 100);
      row.previewTruncated ||= clips.has(row.id);
    }
    return { ...result, captureState:session.state };
  }

  return { start, stop, sync, clear, read };
}

module.exports = { createPerformanceLogBuffer, performanceLogs:createPerformanceLogBuffer() };
