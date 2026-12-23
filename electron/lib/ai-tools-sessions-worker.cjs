const { tr, setLocale, normalizeLocale, getLocale } = require('./localization.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const { readSafe, decodeConfig, assertSafeParents, fail } = require('./ai-tools-file-safety.cjs');
const { parseSession, summarizeUsage } = require('./ai-tools-session-parser.cjs');
const { createAiToolsSessionArchives, sessionArchiveId, sessionRoots, isSessionCandidate, isCredentialName } = require('./ai-tools-session-archives.cjs');
const { restore, persist, indexBody, searchBody } = require('./ai-tools-session-index.cjs');

const MAX_FILE = 16 * 1024 * 1024;
const MAX_SCAN = 96 * 1024 * 1024;
let indexed = new Map(); let lastScan = null; let archivedBytes = 0; const contentIds = new Set();
let previousArchives = new Map(), lastListing;
const archives = workerData.directory ? createAiToolsSessionArchives(workerData) : null;
let totalRead = 0;

function candidates(root, toolId, budget, depth = 0) {
  if (depth > 8 || budget.entries >= 20000) { budget.incomplete = true; return []; }
  let entries;
  try { assertSafeParents(path.join(root, '.scan')); entries = fs.readdirSync(root, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') budget.skipped++; return []; }
  const files = [];
  for (const entry of entries) {
    if (++budget.entries > 20000 || files.length >= 2000) { budget.incomplete = true; break; }
    if (isCredentialName(entry.name)) continue;
    if (entry.isSymbolicLink()) { budget.skipped++; continue; }
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...candidates(file, toolId, budget, depth + 1));
    else if (entry.isFile() && isSessionCandidate(file, toolId)) {
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE || stat.nlink !== 1) { budget.skipped++; continue; }
        files.push({ file, toolId, size: stat.size, modifiedAt: stat.mtimeMs,
          fingerprint:[stat.dev,stat.ino,stat.ctimeMs,stat.mtimeMs,stat.size,getLocale()].join(':') });
      }
      catch { budget.skipped++; }
    }
  }
  return files;
}
function parseFile(row, page) {
  const source = readSafe(row.file, fs, MAX_FILE);
  if (!source.exists) throw fail('AI_TOOLS_SESSION_MISSING', tr("会话文件已移走，请重新扫描"));
  const format = row.file.endsWith('.json') ? 'json' : 'jsonl';
  const contentId = sessionArchiveId(row.toolId, format, source.bytes);
  if (row.summary && row.summary.contentId!==contentId) throw fail('AI_TOOLS_SESSION_CHANGED', tr("会话文件在扫描后已变化，请重新扫描"));
  const parsed = parseSession(decodeConfig(source.bytes), row.toolId, format, page);
  return { ...parsed, toolId: row.toolId, id: row.id, contentId, path: row.file, modifiedAt: row.modifiedAt, size: source.bytes.length };
}
function buildRow(row, parse) {
  const index = [];
  const { usage, daily, undated, messages, ...summary } = parse({index});
  summary.title ||= row.sourceName || path.basename(row.file);
  return { ...row, usage, daily, undated, usageIncomplete:summary.usageIncomplete, summary, body:indexBody(index) };
}
function scan(cache) {
  const budget = { entries: 0, skipped: 0, incomplete: false }; const all = [];
  for (const source of sessionRoots(workerData.home)) all.push(...candidates(source.root, source.toolId, budget));
  all.sort((a, b) => b.modifiedAt - a.modifiedAt);
  const previous = lastScan ? indexed : restore(cache) || new Map();
  const next = new Map(); let bytes = 0; contentIds.clear(); archivedBytes = 0; totalRead = 0;
  let reused = 0;
  previousArchives = new Map([...previous].filter(([,row])=>row.archived));
  lastListing = null;
  for (const source of all) {
    if (next.size >= 500 || bytes + source.size > MAX_SCAN) { budget.incomplete = true; continue; }
    bytes += source.size;
    const row = { ...source, id: createHash('sha256').update(`${source.toolId}:${source.file}`).digest('hex') };
    try {
      const old = previous.get(row.id);
      const same = old?.fingerprint === row.fingerprint && old.file === row.file;
      const item = same ? old : buildRow(row,page=>parseFile(row,page));
      const {summary,usage} = item;
      if (!summary.messageCount && !usage.length && !summary.sessionId) continue;
      if (contentIds.has(summary.contentId)) continue;
      contentIds.add(summary.contentId);
      if (same) reused++;
      next.set(row.id,item);
    } catch { budget.skipped++; }
  }
  indexed = next;
  if (next.size!==reused || previous.size-previousArchives.size!==next.size) persist(cache,next);
  lastScan = { scannedAt: Date.now(), count: next.size, reused, archivedCount: 0, skipped: budget.skipped, incomplete: budget.incomplete, roots: sessionRoots(workerData.home) };
  return lastScan;
}
function queryText(value) {
  return typeof value === 'string' ? value.trim().slice(0, 200).replaceAll('\0','\uFFFD').toLowerCase() : '';
}
function inProject(cwd, root) {
  if (!root) return true;
  if (!cwd || typeof root!=='string') return false;
  const paths = /^[a-z]:[\\/]/i.test(root) ? path.win32 : path;
  if (!paths.isAbsolute(root) || !paths.isAbsolute(cwd)) return false;
  const relative = paths.relative(root,cwd);
  return relative!=='..' && !relative.startsWith('..'+paths.sep) && !paths.isAbsolute(relative);
}
function list(args) {
  if (!lastScan) return { scannedAt: null, count: 0, sessions: [], roots: sessionRoots(workerData.home) };
  const query = queryText(args.search);
  const key = JSON.stringify([query,args.toolId,args.projectPath]);
  if (lastListing?.key !== key) {
    const items=[];
    for (const {summary,body} of indexed.values()) {
      if (args.toolId && args.toolId!==summary.toolId || !inProject(summary.cwd,args.projectPath)) continue;
      if (!query) { items.push(summary); continue; }
      const result=searchBody(body,query);
      if (result.matchCount || [summary.title,summary.cwd,summary.model].some(value=>value.toLowerCase().includes(query))) {
        items.push({...summary,...result});
      }
    }
    lastListing = {key,items:items.sort((a,b)=>b.modifiedAt-a.modifiedAt)};
  }
  const selected=lastListing.items;
  const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
  return { ...lastScan, count: selected.length, sessions: selected.slice(offset, offset + 50), offset, hasMore: selected.length > offset + 50 };
}
function parseArchive(row, raw, page) {
  if (!Buffer.isBuffer(raw) || raw.length > MAX_FILE || raw.length !== row.bytes) throw fail('AI_TOOLS_SESSION_ARCHIVE_FORMAT', tr("归档读取数据无效"));
  if (sessionArchiveId(row.toolId, row.format, raw) !== row.id) throw fail('AI_TOOLS_SESSION_ARCHIVE_CHANGED', tr("归档内容与扫描身份不一致，请重新扫描"));
  return { ...parseSession(decodeConfig(raw), row.toolId, row.format, page), id: row.id, contentId: row.id, toolId: row.toolId,
    imported: true, archived: true, readOnly: true, source: 'migration-archive', sourceName: row.sourceName, path: tr("迁移归档/{0}", { 0: row.sourceName }), modifiedAt: row.modifiedAt, size: raw.length };
}
function indexArchive(args) {
  if (!lastScan) throw fail('AI_TOOLS_SESSION_MISSING', tr("请先扫描会话"));
  const { record, raw } = archives.unpack(args.id, args.decoded);
  totalRead += raw.length;
  if (totalRead > MAX_SCAN) throw fail('AI_TOOLS_SESSION_ARCHIVE_LIMIT', tr("会话超过数量或容量限制（500 条 / 总计 96 MiB / 单条 16 MiB）；请取消包含会话或整理源数据，不会截断"));
  const { id, toolId, format, sourceName, modifiedAt, bytes } = record;
  const row = {id, toolId, format, sourceName, modifiedAt, bytes};
  if (!row || typeof row.id !== 'string' || !/^[a-f0-9]{64}$/.test(row.id) || !Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > MAX_FILE) throw fail('AI_TOOLS_SESSION_ARCHIVE_FORMAT', tr("归档元数据无效"));
  if (contentIds.has(row.id)) return { indexed: false, duplicate: true };
  if (indexed.size >= 1000 || lastScan.archivedCount >= 500 || archivedBytes + row.bytes > MAX_SCAN) { lastScan.incomplete = true; return { indexed: false, limited: true }; }
  const old=previousArchives.get(row.id);
  const same=old && old.locale===getLocale() && old.modifiedAt===row.modifiedAt && old.sourceName===row.sourceName;
  const item=same?old:buildRow({...row,archived:true,locale:getLocale()},page=>parseArchive(row,raw,page));
  if (same) lastScan.reused++;
  indexed.set(row.id,item);
  contentIds.add(row.id); archivedBytes += row.bytes; lastScan.count = indexed.size; lastScan.archivedCount++;
  return { indexed: true };
}
function finishScan() {
  previousArchives.clear();
  lastScan.indexedCount = indexed.size;
  lastScan.changed = indexed.size - lastScan.reused;
  lastScan.usage = summarizeUsage([...indexed.values()]);
  return lastScan;
}
function open(args) {
  const row = indexed.get(args.id); if (!row) throw fail('AI_TOOLS_SESSION_MISSING', tr("请先扫描并从列表选择会话"));
  const locate = Number.isSafeInteger(args.matchIndex) && args.matchIndex>=0;
  const hit = searchBody(row.body,queryText(args.search),locate?args.matchIndex:0);
  const offset = locate && hit.matchCount ? Math.floor(hit.messageIndex / 50) * 50 :
    Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
  const page = {offset,hit};
  const parsed = row.archived ? parseArchive(row,archives.unpack(row.id, args.decoded).raw,page) : parseFile(row,page);
  hit.offsetInMessage -= parsed.messages[hit.messageIndex-offset]?.textOffset || 0;
  return { ...parsed,...hit, offset, hasMore: parsed.messageCount > offset + 50 };
}
function resumeTarget(args) {
  const row = indexed.get(args.id);
  if (!row || row.archived) throw fail('AI_TOOLS_SESSION_MISSING', tr("请先扫描并从列表选择会话"));
  // Never use cached display metadata as the source of a launch target.
  const {id,toolId,sessionId,contentId,cwd,model,title} = parseFile(row,{offset:0});
  return {id,toolId,sessionId,contentId,cwd,model,title,archived:false,path:row.file};
}
parentPort.on('message', request => {
  setLocale(normalizeLocale(request.locale));
  try {
    if (request.command === 'archive-envelope' && archives) {
      const {cipher, hash} = archives.readEnvelope(request.args.id, request.args.expectedHash);
      // Never transfer the pool backing a small Buffer.
      const data = cipher.buffer.byteLength===cipher.byteLength ? cipher.buffer : Uint8Array.from(cipher).buffer;
      parentPort.postMessage({id:request.id,result:{cipher:data, hash}},[data]);
      return;
    }
    const result = request.command === 'scan' ? scan(request.args?.cache)
      : request.command === 'list' ? list(request.args || {}) : request.command === 'open' ? open(request.args || {})
      : request.command === 'resume-target' ? resumeTarget(request.args || {})
      : request.command === 'archive-index' ? indexArchive(request.args || {}) : request.command === 'scan-finish' ? finishScan() : null;
    if (result === null) throw fail('AI_TOOLS_SESSION_COMMAND', tr("会话操作无效"));
    parentPort.postMessage({ id: request.id, result });
  } catch (error) { parentPort.postMessage({ id: request.id, error: { code: error.code?.startsWith('AI_TOOLS_') ? error.code : 'AI_TOOLS_SESSION_FAILED', message: error.code?.startsWith('AI_TOOLS_') ? error.message : tr("读取会话未完成；源文件未修改") } }); }
});
