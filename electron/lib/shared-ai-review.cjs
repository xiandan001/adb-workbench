const { createHash } = require('node:crypto');
const { tr } = require('./localization.cjs');
const { UUID } = require('./ai-workspace-history.cjs');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validId = value => typeof value === 'string' && (UUID.test(value) || /^legacy-[0-9a-f]{64}$/.test(value));
const validRef = value => typeof value === 'string' && /^[LE][1-9]\d{0,7}$/.test(value);
const invalid = () => new Error(tr('分析记录不可用或引用已过期，请刷新记录。'));
const count = value => Number.isSafeInteger(value) && value >= 0;
const title = value => String(value || '').slice(0, 120);
const MAX_CONCLUSION = 512 * 1024;
const PAGE = 16384;

function modelRef(model) {
  if (model === null || model?.source === 'builtin') return { source:'builtin' };
  if (!model || model.unavailable || typeof model.providerId !== 'string' || !UUID.test(model.providerId)
    || typeof model.model !== 'string' || !model.model || model.model.length > 256) return { source:'unknown' };
  return { source: model.source === 'chatgpt' ? 'chatgpt' : 'external', providerId: model.providerId, model: model.model };
}

function recordOf({id, origin, createdAt, name, conclusion, model, range, key}) {
  if (!validId(id) || !['logs','workspace'].includes(origin) || !Number.isFinite(Date.parse(createdAt)) ||
      !count(range?.count) || !count(range.total) || range.total < range.count || (range.bytes != null && !count(range.bytes)) ||
      typeof conclusion !== 'string' || !conclusion.trim() || Buffer.byteLength(conclusion) > MAX_CONCLUSION ||
      !/^[0-9a-f]{64}$/.test(key)) throw invalid();
  return {schemaVersion:1, id, origin, status:'completed', createdAt, name:title(name), conclusion, model:modelRef(model), key,
    range:{ count: range.count, total:range.total, bytes:range.bytes ?? null, partial:range.partial === true }};
}

function workspaceRecord(turn, model = turn.modelRef) {
  const id = turn.turnId || turn.id;
  const {preview, result} = turn;
  const conclusion = [result.summary, ...result.findings.map(item => [item.title, item.detail, item.evidenceIds.join(', ')].join('\n')),
    ...(result.hypotheses || []), ...(result.nextSteps || []), ...(result.limitations || [])].join('\n\n');
  const entries = preview.entries;
  return recordOf({ id, origin:'workspace', name:turn.name || preview.question, createdAt:turn.createdAt, model, conclusion,
    key:digest([id, conclusion, entries.map(entry => [entry.id, entry.text])]),
    range:{ count:entries.length, total:entries.length, bytes:entries.reduce((n,v) => n + Buffer.byteLength(v.text), 0),
      partial:entries.some(entry => entry.truncated || entry.partial) } });
}

function logRecord({ id, refs, total, bytes, partial, name, createdAt }, conclusion, model) {
  if (!Array.isArray(refs) || refs.length > 100000 || refs.some(row => !validRef(row.ref) || !row.ref.startsWith('L') ||
      typeof row.id !== 'string' || row.id.length > 512)) throw invalid();
  const key = digest([conclusion, refs.map(({id,ref}) => [id,ref])]);
  return recordOf({ id, origin:'logs', createdAt, name, model, conclusion, key,
    range:{ count:refs.length, total:total ?? refs.length, bytes, partial } });
}

// Old session files are projected, never rewritten. The worker can emit just
// these descriptors rather than copying a 64 MiB session to every window.
function sessionRecords(session) {
  const refMap = new Map(session.evidence.map(entry => [entry.ref, entry]));
  const items = [];
  for (const [index, turn] of session.aiTurns.entries()) {
    if (!turn.content.trim() || turn.reviewStatus && turn.reviewStatus !== 'completed') continue;
    const refs = (turn.analysisRefs || turn.evidenceRefs).map(ref => refMap.get(ref));
    const id = UUID.test(turn.analysisId || '') ? turn.analysisId : 'legacy-' + digest([session.deviceId, turn.header, turn.content, refs.map(row => [row.id,row.ref])]);
    const record = logRecord({ id, refs, createdAt: session.savedAt, name:session.name,
      total:turn.reviewRange?.total, bytes:turn.reviewRange?.bytes, partial:turn.reviewRange?.partial }, turn.content, turn.modelRef);
    items.push({record, index});
  }
  return items;
}

function createSharedAiReview({ history, sessions, pins, source, model }) {
  const temporary = new Map(), originals = new Map(), fixed = new Map(), scanned = new Map();
  const get = id => fixed.get(id) || temporary.get(id)?.record || originals.get(id)?.[0]?.record;
  function remember(record, data) {
    temporary.set(record.id, {record, ...data});
    // Keep the two owners independent; one busy window cannot evict the other.
    const same = [...temporary.values()].filter(v => v.record.origin === record.origin);
    if (same.length > 6) temporary.delete(same[0].record.id);
    return record.id;
  }
  function workspace(turn, selection) {
    return remember(workspaceRecord(turn, selection), {entries:turn.preview.entries});
  }
  function log(info, content, selection) {
    if (!UUID.test(info?.id || '') || typeof info.sourceIdentity !== 'string' || !info.sourceIdentity || info.sourceIdentity.length > 512 ||
        !Array.isArray(info.refs) || info.refs.length > 50000 || temporary.has(info.id)) throw invalid();
    const record = logRecord({...info, createdAt:new Date().toISOString()}, content, selection);
    return remember(record, {identity:info.sourceIdentity, refs:info.refs.map(({id,ref}) => ({id,ref}))});
  }
  let loading;
  async function scan() {
    const next = new Map(), cache = new Map();
    let skipped = 0, indexed = 0;
    const add = descriptor => {
      const id = descriptor.record.id;
      if (!next.has(id)) next.set(id, []);
      if (next.get(id).length && next.get(id)[0].record.key !== descriptor.record.key) { skipped++; return; }
      next.get(id).push(descriptor); indexed++;
    };
    const reports = await history.list().catch(() => { skipped++; return []; });
    const logs = await sessions.list().catch(() => { skipped++; return {sessions:[]}; });
    skipped += logs.errors?.length || 0;
    for (const report of reports) {
      const key = 'report:' + report.id;
      try {
        const record = scanned.get(key) || workspaceRecord(await history.load(report.id));
        cache.set(key, record);
        add({record,reportId:report.id});
      } catch { skipped++; }
    }
    for (const session of logs.sessions) {
      const key = 'session:' + session.id + ':' + session.name;
      try {
        const items = scanned.get(key) || (sessions.reviews ? await sessions.reviews(session.id) : sessionRecords(await sessions.read(session.id)));
        cache.set(key,items);
        for (const {record,index} of items) add({record,sessionId:session.id,index});
      } catch { skipped++; }
    }
    const stored = await pins.list();
    fixed.clear();
    for (const record of stored) {
      try { if (record.schemaVersion !== 1) throw invalid(); fixed.set(record.id, recordOf(record)); }
      catch { skipped++; }
    }
    scanned.clear(); originals.clear();
    for (const [key,value] of cache) scanned.set(key,value);
    for (const [key,value] of next) originals.set(key,value);
    return {skipped,indexed};
  }
  async function list() {
    loading ||= scan().finally(() => { loading = null; });
    const stats = await loading;
    const ids = new Set([...temporary.keys(), ...fixed.keys(), ...originals.keys()]);
    return {...stats, items:[...ids].map(id => {
      const {origin, name, createdAt} = get(id);
      return {id,origin,name,createdAt,saved:fixed.has(id)};
    }).sort((a,b) => b.createdAt.localeCompare(a.createdAt))};
  }
  async function rowsOf(record) {
    const active = temporary.get(record.id);
    if (active?.record.key === record.key) {
      if (active.entries) return active.entries.map(entry => ({ref:entry.id, title:entry.title, text:entry.text}));
      const live = source(active.identity);
      if (live?.length) {
        const wanted = new Set(active.refs.map(row => row.id));
        const rows = new Map(live.filter(row => wanted.has(row.id)).map(row => [row.id,row]));
        if (active.refs.every(item => rows.has(item.id))) return active.refs.map(({id,ref}) => ({ref, text:rows.get(id).raw, rowId:id, sourceIdentity:active.identity}));
      }
    }
    for (const item of originals.get(record.id) || []) {
      if (item.record.key !== record.key) continue;
      try {
        if (item.reportId) {
          const turn = await history.load(item.reportId);
          if (workspaceRecord(turn).key === record.key) return turn.preview.entries.map(entry => ({ref:entry.id, title:entry.title, text:entry.text}));
        } else {
          const session = await sessions.read(item.sessionId);
          if (sessionRecords(session).find(result => result.index === item.index)?.record.key !== record.key) continue;
          const turn = session.aiTurns[item.index], refs = new Set(turn.analysisRefs || turn.evidenceRefs);
          return session.evidence.filter(row => refs.has(row.ref)).map(row => ({ref:row.ref, text:row.raw, rowId:row.id, sessionId:item.sessionId}));
        }
      } catch { /* Missing or invalid source. Never substitute a new capture. */ }
    }
    return [];
  }
  async function open({id,ref,offset=0}) {
    const record = get(id);
    if (!record || !count(offset) || ref != null && !validRef(ref)) throw invalid();
    const rows = await rowsOf(record);
    const index = ref == null ? 0 : rows.findIndex(row => row.ref === ref);
    if (index < 0 && rows.length) throw invalid();
    const row = rows[index], selection = model();
    if (row && offset > row.text.length) throw invalid();
    const modelStatus = selection?.unavailable ? 'unavailable' : record.model.source === 'unknown' ? 'unknown'
      : digest(record.model) === digest(modelRef(selection)) ? 'current' : 'changed';
    const evidence = row ? { ...row, text:row.text.slice(offset,offset+PAGE), offset, total:row.text.length, index, count:rows.length,
      previous:rows[index-1]?.ref, next:rows[index+1]?.ref } : null;
    const historyId = originals.get(id)?.find(item => item.reportId && item.record.key === record.key)?.reportId;
    return {record,saved:fixed.has(id),modelStatus,missing:!row,evidence,...(historyId && {historyId})};
  }
  async function save({id}) {
    if (loading) await loading;
    const record = get(id);
    if (!record) throw invalid();
    await pins.put(record);
    fixed.set(id,record);
  }
  async function remove({id}) {
    if (loading) await loading;
    if (!fixed.has(id)) throw invalid();
    await pins.remove(id);
    fixed.delete(id);
  }
  return {log,workspace,list,open,save,remove,modelRef,currentModel:() => modelRef(model())};
}
function registerReviewHandlers(ipcMain, { review, main, logs, openLogs }) {
  const pending = new Map();
  for (const action of ['list','open','jump','take','save','remove']) {
    ipcMain.handle('ai-review:' + action, async (event, args = {}) => {
      try {
        const owner = [main(),logs()].find(window => window && !window.isDestroyed() && window.webContents === event.sender);
        if (!owner || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw invalid();
        const role = owner === main() ? 'main' : 'logs';
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid();
        if (action === 'take') {
          const target = pending.get(role) || null;
          pending.delete(role);
          return {ok:true,target};
        }
        if (action !== 'list' && !validId(args.id)) throw invalid();
        if (action === 'jump') {
          if (Object.keys(args).some(key => !['id','ref'].includes(key)) || args.ref != null && !validRef(args.ref)) throw invalid();
          const target = {id:args.id,...(args.ref && {ref:args.ref})};
          await review.open(target);
          const destination = role === 'main' ? openLogs() : main();
          if (!destination || destination.isDestroyed() || destination.webContents.isDestroyed()) throw invalid();
          pending.set(role === 'main' ? 'logs':'main',target);
          destination.webContents.send('ai-review:available',target);
          if (role === 'logs') {
            if (destination.isMinimized?.()) destination.restore();
            destination.show?.(); destination.focus?.();
          }
          return {ok:true};
        }
        return {ok:true,...await review[action](args)};
      } catch { return {ok:false,error:tr('分析记录不可用或引用已过期，请刷新记录。')}; }
    });
  }
}

function register(ipcMain) {
  const ctx = require('./app-context.cjs'), path = require('node:path');
  const logs = require('./log-analyzer.cjs'), root = require('electron').app.getPath('userData');
  const review = createSharedAiReview({
    history:require('./ai-workspace-processor.cjs').createWorkerReportStore({directory:path.join(root,'ai-workspace-reports')}),
    sessions:require('./log-sessions.cjs').createSessionStore(path.join(root,'log-analysis-sessions')),
    pins:require('./shared-ai-review-store.cjs').createReviewPins(path.join(root,'ai-shared-reviews')),
    source:identity => identity === logs.getSourceIdentity() ? logs.getLogStore()[logs.getCurrentLogSource()] : null,
    model:() => require('./ai-tools.cjs').getExternalModelSelection(),
  });
  registerReviewHandlers(ipcMain,{review,main:ctx.getMainWindow,logs:ctx.getLogAnalyzerWindow,openLogs:logs.createLogAnalyzerWindow});
  return review;
}
module.exports = { createSharedAiReview, sessionRecords, modelRef, validId, validRef, registerReviewHandlers, register };
