const fs = require('node:fs/promises');
const { StringDecoder } = require('node:string_decoder');
const { tr } = require('./localization.cjs');
const { BLOCK_BYTES, validBlock, digest, logExcerpt } = require('./reproduction-receipt.cjs');

const WINDOW_MS = 10000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_LINE_CHARS = 256 * 1024;
const MAX_ENTRIES = 20;
const MAX_SOURCE_CHARS = 12000;
const MAX_TOTAL_CHARS = 60000;

async function expandBlocks(store, session, result, budget) {
  const raw = session.files.find(item => item.name === 'device.log');
  if (!raw) { result.truncated = true; result.entries = []; return; }
  const handle = await fs.open(await store.filePath(session.id, raw.name, true), 'r');
  try {
    const size = Math.min(raw.bytes, (await handle.stat()).size);
    const buffer = Buffer.allocUnsafe(BLOCK_BYTES), verified = [];
    let remaining = Math.min(MAX_SOURCE_CHARS, budget.chars);
    for (const entry of result.entries) {
      const { byteStart, byteLength, sha256 } = entry.block;
      delete entry.block;
      if (!remaining || byteLength > Math.min(budget.bytes, MAX_FILE_BYTES - result.scannedBytes)) {
        result.truncated = true; break;
      }
      if (byteStart + byteLength > size) { result.truncated = true; continue; }
      const { bytesRead } = await handle.read(buffer, 0, byteLength, byteStart);
      result.scannedBytes += bytesRead; budget.bytes -= bytesRead;
      const block = buffer.subarray(0, bytesRead);
      if (bytesRead !== byteLength || digest(block) !== sha256) { result.malformed++; continue; }
      const text = block.toString('utf8');
      entry.text = logExcerpt(text, 2000);
      entry.truncated = text.length > entry.text.length;
      remaining -= Math.min(remaining, entry.text.length);
      verified.push(entry);
    }
    result.entries = verified;
  } finally { await handle.close(); }
}

function recordNearMarker(value, marker, performanceFile, clockUncertain) {
  if (!value || typeof value !== 'object') return null;
  if (performanceFile ? !value.snapshot || typeof value.snapshot !== 'object' : value.sourceTime !== 'host-receipt' || typeof value.text !== 'string') return null;
  const monotonic = Number.isFinite(value.offsetMs) && value.offsetMs >= 0;
  if (!monotonic && (clockUncertain || !Number.isFinite(value.at))) return null;
  const relativeMs = monotonic ? value.offsetMs - marker.offsetMs : value.at - marker.at;
  if (Math.abs(relativeMs) > WINDOW_MS) return null;
  const fullText = performanceFile ? JSON.stringify(value.snapshot, null, 2) : value.text;
  return { at: Number.isFinite(value.at) ? value.at : null, relativeMs, clockBasis: monotonic ? 'host-monotonic' : 'host-wall',
    text: fullText.slice(0, 2000), truncated: fullText.length > 2000 };
}

async function scanSource(store, session, file, marker, budget, clockUncertain) {
  const result = { name: file.name, label: file.label, entries: [], scannedBytes: 0, truncated: Boolean(file.truncated), malformed: 0, unaligned: 0 };
  if (file.name === 'device.log') return { ...result, clockBasis: 'device-unsynchronized' };
  if (!budget.bytes || budget.chars <= 0) return { ...result, truncated: true };
  const handle = await fs.open(await store.filePath(session.id, file.name, true), 'r');
  try {
    const size = (await handle.stat()).size;
    const limit = Math.min(size, MAX_FILE_BYTES, budget.bytes);
    const buffer = Buffer.alloc(Math.min(64 * 1024, limit));
    const decoder = new StringDecoder('utf8');
    let pending = '', droppingLine = false, indexed, start = 0, seq = 0, offset = -1;
    const consume = line => {
      if (!line.trim()) return;
      if (line.length > MAX_LINE_CHARS) { result.truncated = true; return; }
      let value;
      try { value = JSON.parse(line); } catch { result.malformed++; return; }
      if (file.name === 'device-timeline.jsonl') {
        indexed ??= value?.byteStart !== undefined;
        if (indexed) {
          if (!value || !validBlock(value, start, seq) || value.offsetMs < offset) { result.malformed++; return; }
          start += value.byteLength; seq++; offset = value.offsetMs;
        } else if (value?.byteStart !== undefined) { result.malformed++; return; }
      }
      if (!Number.isFinite(value?.offsetMs) && clockUncertain) result.unaligned++;
      const entry = recordNearMarker(value, marker, file.name === 'performance.jsonl', clockUncertain);
      if (!entry) return;
      if (indexed) entry.block = value;
      result.entries.push(entry);
      result.entries.sort((a, b) => Math.abs(a.relativeMs) - Math.abs(b.relativeMs));
      if (result.entries.length > MAX_ENTRIES) { result.entries.pop(); result.truncated = true; }
    };
    while (result.scannedBytes < limit) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, limit - result.scannedBytes), result.scannedBytes);
      if (!bytesRead) break;
      result.scannedBytes += bytesRead;
      budget.bytes -= bytesRead;
      const parts = decoder.write(buffer.subarray(0, bytesRead)).split('\n');
      for (let index = 0; index < parts.length; index++) {
        if (!droppingLine) pending += parts[index];
        if (pending.length > MAX_LINE_CHARS) { pending = ''; droppingLine = true; result.truncated = true; }
        if (index < parts.length - 1) {
          if (!droppingLine) consume(pending);
          pending = ''; droppingLine = false;
        }
      }
      await new Promise(resolve => setImmediate(resolve));
    }
    if (result.scannedBytes === size && !droppingLine) consume(pending + decoder.end());
    else if (pending || droppingLine || result.scannedBytes < size) result.truncated = true;
    if (indexed && result.entries.length) await expandBlocks(store, session, result, budget);
    let remaining = Math.min(MAX_SOURCE_CHARS, budget.chars);
    const retained = [];
    for (const entry of result.entries) {
      if (!remaining) { result.truncated = true; break; }
      const text = entry.text.slice(0, remaining);
      const truncated = entry.truncated || text.length < entry.text.length;
      result.truncated ||= truncated;
      retained.push({ ...entry, text, truncated });
      remaining -= text.length;
      budget.chars -= text.length;
    }
    result.entries = retained.sort((a, b) => a.relativeMs - b.relativeMs);
    return result;
  } finally { await handle.close(); }
}

function playbackMarker(session, position) {
  if(!Number.isFinite(position)||position<0||position>session.durationLimitMs||!session.selection?.video)return null;
  const point=session.markers.find(item=>Number.isFinite(item.videoOffsetMs));
  const anchor=session.videoAnchorMs ?? (point?point.offsetMs-point.videoOffsetMs:session.videoStartedAt-session.startedAt);
  if(!Number.isFinite(anchor)||anchor<0||anchor>session.durationLimitMs)return null;
  const offsetMs=position+anchor;
  return {note:(position/1000).toFixed(2)+' s',at:session.startedAt+offsetMs,offsetMs,videoOffsetMs:position};
}

async function readMarkerNeighborhood(store, session, markerId, position) {
  const marker = position===undefined?session.markers.find(item => item.id === markerId):playbackMarker(session,position);
  if (!marker) throw new Error(tr('所选问题标记不存在，未读取其他证据。'));
  const clockUncertain = Math.abs(marker.at - session.startedAt - marker.offsetMs) > 2000 ||
    (position!==undefined&&session.markers.some(item=>Math.abs(item.at-session.startedAt-item.offsetMs)>2000));
  const budget = { bytes: MAX_TOTAL_BYTES, chars: MAX_TOTAL_CHARS };
  const files = session.files.filter(file => file.name === 'device.log' || file.name.endsWith('.jsonl'));
  // Performance is small and useful even when a large terminal stream exhausts the scan budget.
  const priority = file => file.name === 'performance.jsonl' ? 2 : file.name === 'device-timeline.jsonl' ? 1 : 0;
  files.sort((a, b) => priority(b) - priority(a));
  const sources = [];
  for (const file of files) {
    try { sources.push(await scanSource(store, session, file, marker, budget, clockUncertain)); }
    catch { sources.push({ name: file.name, label: file.label, entries: [], error: tr('证据文件无法读取，原文件未修改。') }); }
  }
  return { marker, windowMs: WINDOW_MS, clockUncertain, scannedBytes: MAX_TOTAL_BYTES - budget.bytes, sources };
}

module.exports = { playbackMarker, readMarkerNeighborhood, recordNearMarker, WINDOW_MS, MAX_FILE_BYTES, MAX_TOTAL_BYTES, MAX_TOTAL_CHARS };
