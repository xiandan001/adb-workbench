const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setLocale, tr } = require('./localization.cjs');
const { normalizeSession } = require('./log-sessions.cjs');
const { compareSessions, exportContents } = require('./log-session-operations.cjs');
setLocale(workerData.locale);
const cancellation = new AbortController();
parentPort.on('message', message => { if (message?.action === 'cancel') cancellation.abort(); });
async function run() {
  const { operation, payload, maxBytes } = workerData;
  if (operation === 'decode') {
    const data = JSON.parse(Buffer.from(payload.bytes).toString('utf8'));
    if (data.schemaVersion !== 1 || data.id !== payload.id || typeof data.savedAt !== 'string' || !Number.isFinite(Date.parse(data.savedAt))) throw Error(tr('不支持的会话格式'));
    const session = { ...normalizeSession(data), id: data.id, savedAt: data.savedAt };
    if (payload.search?.anchor) {
      const {anchor,deviceId}=payload.search;
      if (session.deviceId!==deviceId) return null;
      let line=null;
      for(const [index,row] of session.entries.entries()) {
        if(row.id!==anchor.id || row.raw!==anchor.raw) continue;
        if(line!==null) return null;
        line=index+1;
      }
      return line;
    }
    if (payload.search?.conversation) {
      const term = payload.search.conversation;
      const turnIndex = session.aiTurns.findIndex(turn =>
        [turn.header, turn.content].some(value => value.toLocaleLowerCase().includes(term)));
      return turnIndex === -1 ? null : { turnIndex };
    }
    if(payload.search){
      const {redactWorkspaceText}=require('./ai-workspace-redaction.cjs');
      const {terms,line}=payload.search;
      const result=[];
      const preview=Number.isInteger(line);
      const start=preview?Math.max(0,line-6):0;
      const end=preview?Math.min(session.entries.length,line+5):session.entries.length;
      for(let i=start;i<end;i++){
        const raw=session.entries[i].raw;
        const text=raw.toLocaleLowerCase();
        if(!preview&&!terms.every(word=>text.includes(word)))continue;
        const at=preview?0:Math.max(0,text.indexOf(terms[0])-50);
        result.push({line:i+1,snippet:redactWorkspaceText(raw).slice(at,at+(preview?2048:185))});
        if(!preview&&result.length===8)break;
      }
      return result;
    }
    return payload.reviewsOnly ? require('./shared-ai-review.cjs').sessionRecords(session) : session;
  }
  if (operation === 'encode') {
    const session = { ...normalizeSession(payload.input), id: payload.id, savedAt: payload.savedAt };
    const bytes = Buffer.from(JSON.stringify(session));
    if (bytes.length > maxBytes) throw Error(tr('会话超过 64 MB 限制，未保存、未截断。请先导出原始日志后拆分分析'));
    return { bytes, summary: { id: session.id, name: session.name, savedAt: session.savedAt, entryCount: session.entries.length,
      deviceId: session.deviceId, source: session.source, markerCount: session.markers.length } };
  }
  if (operation === 'compare') return compareSessions(payload.before, payload.after);
  if (operation === 'export' || operation === 'preview') {
    const session = normalizeSession(payload.input), {format}=payload.options;
    const files = exportContents(session, { ...payload.options, format: format === 'raw' ? 'raw' : 'bundle' });
    const report = format === 'raw' ? null : require('./log-incident-report.cjs').buildLogReport(session,payload.options,payload.input);
    const bytes = Buffer.byteLength(files.raw) + Buffer.byteLength(JSON.stringify(files.markers)) + (report ? Buffer.byteLength(report.md)+Buffer.byteLength(report.html) : 0);
    if (bytes > maxBytes) throw Error(tr('导出超过 64 MiB 限制；未写入或截断。'));
    if (operation === 'preview') return { report:report.md.slice(0,12000), lines: files.raw.split('\n', 8).map(line => line.slice(0, 2000)), entryCount: session.entries.length, redacted: true };
    cancellation.signal.throwIfAborted();
    if (payload.options.format === 'raw') return { bytes: Buffer.from(files.raw), entryCount: session.entries.length };
    if (format === 'md' || format === 'html') return { bytes:Buffer.from(report[format]), entryCount:session.entries.length };
    await fs.mkdir(payload.staging, { recursive: false });
    await fs.writeFile(path.join(payload.staging, 'logs.log'), files.raw);
    await fs.writeFile(path.join(payload.staging, 'markers.json'), JSON.stringify(files.markers, null, 2));
    await fs.writeFile(path.join(payload.staging, 'manifest.json'), JSON.stringify(files.manifest, null, 2));
    await fs.writeFile(path.join(payload.staging, 'report.html'), report.html);
    if (payload.options.includeAi) await fs.writeFile(path.join(payload.staging, 'analysis.md'), report.md);
    await require('./artifact-export.cjs').exportArtifact({ type: 'log-session', title: files.title, rootPath: payload.staging }, payload.bundle,
      { temporaryDirectory: path.dirname(payload.staging), signal: cancellation.signal });
    return { entryCount: session.entries.length, bundle: payload.bundle };
  }
  throw Error(tr('会话操作无效。'));
}
run().then(result => parentPort.postMessage({ ok: true, result }), failure => parentPort.postMessage({ ok: false, error: failure.message }));
