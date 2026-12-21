const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openEvidenceZip, assetPath, invalid } = require('./evidence-zip.cjs');
const { validateManifest } = require('./reproduction-store.cjs');
const { tr } = require('./localization.cjs');
const { createEvidenceTimeline, readContextLines, indexContextLines, TIMELINE_READ_LIMIT } = require('./evidence-timeline.cjs');

const TEXT_LIMIT = 512 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const VIDEO_LIMIT = 32 * 1024 * 1024;
const IMAGE = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg']]);
const VIDEO = new Map([['.mp4', 'video/mp4'], ['.webm', 'video/webm']]);
const TEXT = new Set(['.md', '.txt', '.log', '.json', '.jsonl', '.csv']);

function fileKind(name, bytes) {
  const extension = path.posix.extname(name).toLowerCase();
  if (TEXT.has(extension)) return { kind: 'text' };
  if (IMAGE.has(extension)) return { kind: bytes > IMAGE_LIMIT ? 'large-image' : 'image', mime: IMAGE.get(extension) };
  if (VIDEO.has(extension)) return { kind: bytes > VIDEO_LIMIT ? 'large-video' : 'video', mime: VIDEO.get(extension) };
  return { kind: 'unsupported' };
}

async function readPrefix(zip, name, limit, signal) {
  const bytes = Buffer.alloc(Math.min(zip.entries.get(name)?.size || 0, limit));
  let written = 0;
  await zip.stream(name, chunk => {
    if (written < bytes.length) written += chunk.copy(bytes, written, 0, bytes.length - written);
  }, signal);
  return bytes;
}

async function readJson(zip, name) {
  const size = zip.entries.get(name)?.size;
  if (!size || size > TEXT_LIMIT) throw invalid();
  const contents = await readPrefix(zip, name, size);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents)); } catch { throw invalid(); }
}

async function readTimelineText(zip, name, limit, signal) {
  const size = zip.entries.get(name)?.size;
  if (!Number.isSafeInteger(size) || size > limit) throw invalid();
  return new TextDecoder('utf-8', { fatal: true }).decode(await readPrefix(zip, name, size, signal));
}

function safeImage(bytes, mime) {
  const dimensions = (width, height) => width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 25_000_000;
  if (mime === 'image/png') {
    return bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.readUInt32BE(8) === 13 && bytes.subarray(12, 16).toString('ascii') === 'IHDR' &&
      dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  }
  if (bytes.length < 11 || bytes.readUInt16BE(0) !== 0xffd8) return false;
  for (let at = 2; at + 4 < bytes.length;) {
    if (bytes[at++] !== 0xff) return false;
    while (at + 3 < bytes.length && bytes[at] === 0xff) at += 1;
    const marker = bytes[at++], length = bytes.readUInt16BE(at);
    if (length < 2 || at + length > bytes.length || marker === 0xda || marker === 0xd9) return false;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return length >= 8 && dimensions(bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 3));
    }
    at += length;
  }
  return false;
}

function safeVideo(bytes, mime) {
  if (mime === 'video/webm') return bytes.length >= 8 && bytes.readUInt32BE(0) === 0x1a45dfa3;
  return bytes.length >= 16 && bytes.readUInt32BE(0) >= 16 && bytes.readUInt32BE(0) <= bytes.length &&
    bytes.subarray(4, 8).toString('ascii') === 'ftyp';
}

async function readPackageManifest(zip) {
  const manifest = await readJson(zip, 'manifest.json');
  if (manifest?.version !== 1 || typeof manifest.title !== 'string' || !manifest.title.trim() || manifest.title.length > 1024 ||
      typeof manifest.type !== 'string' || !/^[a-z-]{1,64}$/i.test(manifest.type) ||
      typeof manifest.deviceId !== 'string' || manifest.deviceId.length > 1024 ||
      typeof manifest.exportedAt !== 'string' || manifest.exportedAt.length > 64 || !Number.isFinite(Date.parse(manifest.exportedAt)) ||
      !Array.isArray(manifest.files) || zip.entries.size !== manifest.files.length + 1 || !manifest.files.length) throw invalid();

  const entries = new Map();
  for (const file of manifest.files) {
    const filePath = file?.path;
    if (typeof filePath !== 'string' || !filePath.startsWith('evidence/') || entries.has(filePath) ||
        !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes !== zip.entries.get(filePath)?.size) throw invalid();
    assetPath(filePath);
    entries.set(filePath, { name: filePath, bytes: file.bytes, ...fileKind(filePath, file.bytes) });
  }

  let reproduction = null, info = null;
  if (manifest.type === 'reproduction' && entries.has('evidence/manifest.json')) {
    try {
      const candidate = validateManifest(await readJson(zip, 'evidence/manifest.json'));
      if (candidate.files.some(file => entries.get(`evidence/${file.name}`)?.bytes !== file.bytes)) throw invalid();
      const videoName = candidate.files.map(file => `evidence/${file.name}`).find(name => entries.get(name)?.kind === 'video') || '';
      reproduction = { videoName, markers: candidate.markers.map(marker => ({ id: marker.id, note: marker.note,
        offsetMs: marker.offsetMs, videoOffsetMs: marker.videoOffsetMs })) };
      info = candidate;
    } catch { /* Optional timeline metadata cannot make otherwise valid files inaccessible. */ }
  }

  const timeline = manifest.type==='flight' ? await require('./unified-playback.cjs').readPackage(entries,
    name=>readPrefix(zip,name,entries.get(name).bytes)) : await createEvidenceTimeline({ type: manifest.type, entries, info, videoName: reproduction?.videoName,
    readText: (name, limit) => readTimelineText(zip, name, limit) });
  for(const name of timeline?.rejected||[])entries.delete(name);
  for (const event of timeline?.events || []) event.eventRef = 'ep-' + randomUUID();
  return { metadata: { id: randomUUID(), title: manifest.title, deviceId: manifest.deviceId, exportedAt: manifest.exportedAt,
    type: manifest.type, reproduction, ...(timeline ? { timeline } : {}),
    files: [...entries.values()].map(({ name, bytes, kind }) => ({ name, bytes, kind })) }, entries };
}

async function openEvidenceReview(filename) {
  const zip = await openEvidenceZip(filename);
  let closed = false;
  let inFlight = null;
  let agentRead = null;
  let cached = null; // One CRC-verified, size-limited text member per open package; never shared across sessions.
  try {
    const { metadata, entries } = await readPackageManifest(zip);
    const lineReferences = new Map();
    for (const event of metadata.timeline?.events ?? []) for (const entry of event.references) {
      if (entry.line === undefined) continue;
      const lines = lineReferences.get(entry.name) || new Set();
      lines.add(entry.line); lineReferences.set(entry.name, lines);
    }
    async function context(name, line, signal) {
      if (!lineReferences.get(name)?.has(line)) throw invalid();
      let member = cached?.name === name ? cached : null;
      if (member) {
        try { await zip.verify(); } catch (error) { cached = null; throw error; }
      } else {
        const text = await readTimelineText(zip, name, TIMELINE_READ_LIMIT, signal);
        signal.throwIfAborted();
        cached = member = { name, text, offsets: indexContextLines(text) };
      }
      signal.throwIfAborted();
      const selected = readContextLines(member.text, line, member.offsets);
      if (!selected) throw invalid();
      return { kind: 'text', ...selected, highlightedLine: line, truncated: false };
    }
    const read = async (name, line) => {
      const file = entries.get(name);
      if (closed || !file || !['text', 'image', 'video'].includes(file.kind)) throw invalid();
      if (line !== undefined && (file.kind !== 'text' || !lineReferences.get(name)?.has(line))) throw invalid();
      const last = inFlight;
      const controller = new AbortController();
      last?.controller.abort();
      const operation = (async () => {
        await last?.operation.catch(() => {});
        controller.signal.throwIfAborted();
        if (line !== undefined) return context(name, line, controller.signal);
        const limit = file.kind === 'text' ? TEXT_LIMIT : file.bytes;
        const bytes = await readPrefix(zip, name, limit, controller.signal);
        if (file.kind === 'text') return { kind: 'text', text: bytes.toString('utf8'), truncated: file.bytes > limit };
        if (file.kind === 'image' ? !safeImage(bytes, file.mime) : !safeVideo(bytes, file.mime)) throw invalid();
        return { kind: file.kind, mime: file.mime, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) };
      })();
      const current = { controller, operation };
      inFlight = current;
      try { return await operation; } finally { if (inFlight === current) inFlight = null; }
    };
    // Agent and desktop reads have independent cancellation. Neither opens an arbitrary member.
    async function readEventSource(event, reference) {
      if (closed || !metadata.timeline?.events.includes(event) || !event.references.includes(reference)) throw invalid();
      if (agentRead) throw Object.assign(new Error('EVIDENCE_BUSY'), { code: 'EVIDENCE_BUSY' });
      const file = entries.get(reference.name);
      if (!file || file.kind !== 'text') return { unavailable: 'not_text' };
      const controller = new AbortController();
      const operation = (async () => {
        if (reference.line !== undefined) return context(file.name, reference.line, controller.signal);
        // A task step may reference the entire structured run manifest; never dump it as an excerpt.
        if (!/\.(?:log|md|txt)$/i.test(file.name)) return { unavailable: 'no_anchored_text' };
        if (file.bytes > TEXT_LIMIT) return { unavailable: 'size_limit' };
        const bytes = await readPrefix(zip, file.name, 8192, controller.signal);
        return { text: bytes.toString('utf8'), startLine: 1, truncated: file.bytes > bytes.length };
      })();
      agentRead = { controller, operation };
      try { return await operation; } finally { agentRead = null; }
    }
    return { metadata, read, readEventSource, verify: async () => { if (closed) throw invalid(); await zip.verify(); }, close: async () => {
      if (closed) return;
      closed = true;
      cached = null;
      const current = inFlight;
      current?.controller.abort();
      agentRead?.controller.abort();
      await agentRead?.operation.catch(() => {});
      await current?.operation.catch(() => {});
      await zip.close();
    } };
  } catch (error) {
    await zip.close();
    throw error;
  }
}

let activeForRead = () => null;
function getActiveEvidenceReview() { return activeForRead(); }

function registerEvidenceReview(ipcMain, { getMainWindow, dialog, openReview = openEvidenceReview }) {
  let current = null;
  let opening = false;
  const own = event => {
    const owner = getMainWindow();
    return owner && !owner.isDestroyed() && owner.webContents.mainFrame && event?.sender === owner.webContents &&
      event.senderFrame === owner.webContents.mainFrame ? owner : null;
  };
  const release = async target => {
    if (!target) return;
    if (current === target) current = null;
    target.sender.removeListener('destroyed', target.destroyed);
    target.sender.removeListener('did-start-navigation', target.navigation);
    await target.review.close();
  };
  const ownerError = () => ({ ok: false, error: tr('仅允许在应用主窗口审阅证据包。') });
  const readError = () => ({ ok: false, error: tr('证据包读取失败，请重新选择卓控台导出的 ZIP。') });
  const answer = error => ({ ok: false, error: error?.code ? readError().error : error?.message || readError().error });
  activeForRead = () => {
    const owner = getMainWindow();
    return current && owner === current.owner && !owner.isDestroyed() && owner.webContents.mainFrame === current.frame
      ? current.review : null;
  };

  ipcMain.handle('artifacts:openEvidencePackage', async event => {
    const owner = own(event);
    if (!owner) return ownerError();
    if (opening) return readError();
    opening = true;
    let review;
    try {
      const choice = await dialog.showOpenDialog(owner, { title: tr('离线打开证据包'), properties: ['openFile'],
        filters: [{ name: tr('ZIP 证据包'), extensions: ['zip'] }] });
      if (choice.canceled || choice.filePaths.length !== 1) return { ok: true, cancelled: true };
      if (own(event) !== owner) return ownerError();
      const filename = choice.filePaths[0];
      if (path.extname(filename).toLowerCase() !== '.zip' || !path.isAbsolute(filename) || /^[\\/]{2}/.test(filename)) throw invalid();
      review = await openReview(filename);
      await release(current);
      if (own(event) !== owner) return ownerError();
      const sender = owner.webContents;
      const target = { owner, sender, review, frame: event.senderFrame, destroyed: () => { void release(target).catch(() => {}); } };
      target.navigation = (_e, _url, sameDocument, mainFrame) => { if (mainFrame && !sameDocument) target.destroyed(); };
      sender.once('destroyed', target.destroyed);
      sender.on('did-start-navigation', target.navigation);
      current = target;
      review = null;
      return { ok: true, review: target.review.metadata };
    } catch (error) { return answer(error); }
    finally { opening = false; await review?.close().catch(() => {}); }
  });

  ipcMain.handle('artifacts:readEvidencePackage', async (event, args) => {
    const owner = own(event);
    if (!owner) return ownerError();
    const target = current;
    if (target?.owner !== owner || target.review.metadata.id !== args?.id || typeof args.name !== 'string' || args.name.length > 1024) return readError();
    try {
      const value = await target.review.read(args.name, args.line);
      return current === target && own(event) === owner ? { ok: true, ...value } : readError();
    } catch (error) { return answer(error); }
  });

  ipcMain.handle('artifacts:closeEvidencePackage', async (event, args) => {
    const owner = own(event);
    if (!owner) return ownerError();
    if (current?.owner === owner && current.review.metadata.id === args?.id) await release(current);
    return { ok: true };
  });
}

module.exports = { openEvidenceReview, registerEvidenceReview, getActiveEvidenceReview };
