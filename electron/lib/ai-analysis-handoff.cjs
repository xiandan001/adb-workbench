const { randomUUID, createHash } = require('node:crypto');
const { stripVTControlCharacters } = require('node:util');
const { tr, getLocale } = require('./localization.cjs');
const { selectSerialEvidenceInput } = require('./serial-ai-evidence.cjs');
const { runWorkspaceJob } = require('./ai-workspace-processor.cjs');
const { sanitize } = require('./ai-outbound-policy.cjs');
const capacity = require('./ai-context-limits.json');
const { createByteBudget, residentBudget } = require('./ai-context-budget.cjs');

const LIMITS = Object.freeze({ ttl: 10 * 60 * 1000, contexts: 8, totalBytes: capacity.contentBytes, sourceBytes: capacity.contentBytes });
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const fail = message => Object.assign(new Error(message), { code: 'AI_HANDOFF' });
function field(value, maximum, optional = false) {
  if (optional && value == null) return '';
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw fail(tr('AI 上下文格式无效或超过大小限制。'));
  return value;
}
function workingText(value) {
  if (value == null) return '';
  if (typeof value !== 'string') throw fail(tr('AI 上下文格式无效或超过大小限制。'));
  // Bound the original before allocating a cleaned copy; formatting must not
  // let an oversized source bypass the evidence budget. Never mutate its owner.
  if (value.length > LIMITS.sourceBytes || Buffer.byteLength(value) > LIMITS.sourceBytes) throw fail(tr('完整 AI 上下文（含来源元数据）超过 20 MiB，请缩小范围；未发送或截断。'));
  // Only display controls, not LF/CR/tab or printable evidence.
  return field(stripVTControlCharacters(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ''), LIMITS.sourceBytes);
}
function contextReference(value) {
  if (value == null) return undefined;
  if (!value || Array.isArray(value) || Object.keys(value).some(key => !['caseId', 'turnId', 'historyId', 'casebookId', 'findingIndex'].includes(key))) throw fail(tr('AI 上下文引用无效。'));
  for (const key of ['caseId', 'turnId', 'historyId', 'casebookId']) if (value[key] !== undefined && !uuid.test(value[key])) throw fail(tr('AI 上下文引用无效。'));
  if (value.findingIndex !== undefined && (!Number.isInteger(value.findingIndex) || value.findingIndex < 0 || value.findingIndex >= 100)) throw fail(tr('AI 上下文引用无效。'));
  return { ...value };
}
function targetMetadata(values) {
  if (values == null) return undefined;
  if (!Array.isArray(values) || values.length > 10) throw fail(tr('AI 上下文引用无效。'));
  return values.map(value => {
    if (!value || typeof value.token !== 'string' || value.token.length > 160 || !value.token
      || !Number.isFinite(Date.parse(value.capturedAt)) || !Number.isFinite(Date.parse(value.expiresAt))) throw fail(tr('AI 上下文引用无效。'));
    return { token: value.token, label: sanitize(field(value.label, 240)), deviceId: field(value.deviceId, 160), capturedAt: value.capturedAt, expiresAt: value.expiresAt };
  });
}
function createHandoffBroker({ getOwner, freeze, publish, readReference, basket, now = Date.now,
  freezeCarrier = (value, options) => runWorkspaceJob('freeze-preview', { value }, options) }) {
  const contexts = new Map(), watched = new WeakSet(), generations = new WeakMap(); let preparing = 0, lifecycle = 0;
  const queued = createByteBudget(capacity.queuedBytes), releases = new Map(); let readingReference = false;
  const active = new Set(); let stagedBytes = 0;
  const discardEntry = id => { contexts.delete(id); releases.get(id)?.(); releases.delete(id); };
  function watch(owner) {
    if (watched.has(owner)) return;
    watched.add(owner); generations.set(owner, 0);
    const discard = () => {
      generations.set(owner, (generations.get(owner) || 0) + 1);
      for (const item of active) if (item.owner === owner) item.controller.abort();
      for (const [id, entry] of contexts) if (entry.owner === owner) discardEntry(id);
    };
    owner.once?.('destroyed', discard);
    owner.on?.('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) discard(); });
  }
  function purge() {
    for (const [id, entry] of contexts) if (entry.expiresAt <= now() || entry.owner !== getOwner() || entry.owner.isDestroyed()) discardEntry(id);
  }
  function metadata(entry) {
    const { entries: _entries, owner: _owner, generation: _generation, materials, ...visible } = entry;
    return { ...visible, handoffId: entry.id, expiresAt: new Date(entry.expiresAt).toISOString(), contextRef: entry.contextRef ? { ...entry.contextRef } : undefined,
      ...(materials && { materials:materials.map(({ id:_id, ...item },index) => ({ ...item,index })) }),
      taskTargets: entry.taskTargets?.map(target => ({ ...target })), provenance: { ...entry.provenance } };
  }
  async function create(input, trust, binding, foreground = false) {
    const owner = getOwner();
    if (!owner || owner.isDestroyed()) throw fail(tr('AI 工作区窗口不可用。'));
    watch(owner);
    const generation = generations.get(owner), initialLifecycle = lifecycle;
    const current = () => getOwner() === owner && !owner.isDestroyed() && generations.get(owner) === generation && lifecycle === initialLifecycle;
    purge();
    if (contexts.size + preparing >= LIMITS.contexts) throw fail(tr('AI 上下文暂存已满，请稍后重试。'));
    const origin = field(input?.origin, 40), title = field(input?.title, 240), question = field(input?.question, 4000, true);
    const text = workingText(input?.text), deviceId = field(input?.deviceId, 160, true);
    const contextRef = trust === 'server-snapshot' ? contextReference(input.contextRef) : undefined;
    const taskTargets = trust === 'server-snapshot' ? targetMetadata(input.taskTargets) : undefined;
    if (!text.trim() && !taskTargets?.length) throw fail(tr('没有可带入 AI 工作区的上下文。'));
    const batched=trust==='server-snapshot'&&origin==='perfetto'&&input.spool;
    const capturedAt = now(), provenance = { trust, origin:batched?'perfetto-batches':origin, ...(binding ? { binding } : {}) };
    const releaseQueued = queued.reserve(Buffer.byteLength(text));
    const operation = { owner, controller: new AbortController() }; active.add(operation);
    const signal = operation.controller.signal;
    let releaseResident, staged = 0;
    preparing++;
    try {
      const result = await freeze({ sources: [{ kind: origin.startsWith('log-') ? 'log' : origin, label: title,
        target: trust === 'server-snapshot' ? deviceId : '', deviceId: trust === 'server-snapshot' ? deviceId : '',
        text: text || taskTargets.map(target => target.label).join('\n'), capturedAt, provenance,
        truncated: input.truncated === true, ...(origin === 'ip-control' && input.windowInfo && trust === 'server-snapshot' ? { windowInfo: input.windowInfo } : {}),
        timeBasis: trust === 'server-snapshot' && input.timeBasis || tr('冻结上下文；来源时钟与设备事实需按来源说明核对') }],
        selection: { contextLines: 0 }, now: capturedAt }, { locale: getLocale(), signal });
      if(trust==='server-snapshot'&&origin==='perfetto'){
        const entry=result.entries[0];
        if(!entry||entry.redactions||entry.originalLineCount!==entry.retainedLineCount||
          entry.retainedLineCount!==entry.lineCount||(!input.truncated&&entry.truncated)){
          throw fail(tr('异常材料未完整保留，请重新打开记录后再试，未发送。'));
        }
      }
      if (!current()) throw fail(tr('AI 工作区窗口已变化，请重新带入上下文。'));
      purge();
      if (result.bytes > LIMITS.sourceBytes || [...contexts.values()].reduce((sum, entry) => sum + entry.bytes, result.bytes) > LIMITS.totalBytes) throw fail(tr('AI 上下文暂存已满，请稍后重试。'));
      // Label/question redaction shares the worker, without promoting view metadata into device facts.
      const labels = await freeze({ sources: [{ kind: 'text', label: title, target: '', text: question || title, capturedAt, provenance }],
        selection: { contextLines: 0 }, now: capturedAt }, { locale: getLocale(), signal });
      if (!current()) throw fail(tr('AI 工作区窗口已变化，请重新带入上下文。'));
      const id = randomUUID();
      const materials = trust === 'server-snapshot' && origin === 'reproduction' && input.materials;
      const frozen = await freezeCarrier({ id, origin, title: labels.entries[0].label, ...(materials && { materials }),
        question: labels.entries[0].text.replace(/^\[L\d+\] /gm, ''), deviceId: sanitize(deviceId),
        ...(contextRef ? { contextRef } : {}), ...(taskTargets ? { taskTargets } : {}), entries: result.entries,
        provenance, createdAt: new Date(capturedAt).toISOString(), expiresAt: capturedAt + LIMITS.ttl,
        lineCount: result.entries.reduce((sum, item) => sum + item.lineCount, 0), truncated: result.truncated }, { signal, locale: getLocale() });
      if (!current()) throw fail(tr('AI 工作区窗口已变化，请重新带入上下文。'));
      if ([...contexts.values()].reduce((sum, entry) => sum + entry.bytes, stagedBytes + frozen.bytes) > LIMITS.totalBytes) throw fail(tr('AI 上下文暂存已满，请稍后重试。'));
      staged = frozen.bytes; stagedBytes += staged;
      releaseResident = residentBudget.reserve(frozen.bytes);
      const entry = { ...frozen.preview, owner, generation, bytes: frozen.bytes };
      if (basket && !taskTargets?.length && !materials) {
        const { id, origin, title, question, deviceId, createdAt, provenance, truncated, entries } = entry;
        const saved = await basket.append({ id, origin, title, question, deviceId, createdAt, provenance, truncated: Boolean(truncated), entries }, { signal });
        entry.basketItem = true; entry.basketRevision = saved.revision;
        if (!current()) throw fail(tr('AI 工作区窗口已变化，请重新带入上下文。'));
      }
      contexts.set(id, entry); releases.set(id, releaseResident); releaseResident = null;
      stagedBytes -= staged; staged = 0;
      publish(owner, { handoffId: id }, { foreground });
      return { handoffId: id };
    } finally { preparing--; stagedBytes -= staged; active.delete(operation); releaseQueued(); releaseResident?.(); }
  }
  function resolve(id) {
    purge(); const entry = contexts.get(id);
    if (!uuid.test(String(id)) || !entry || entry.owner !== getOwner() || entry.generation !== generations.get(entry.owner)) throw fail(tr('AI 上下文已过期或来源窗口已变化，请重新带入。'));
    return entry;
  }
  return {
    createInternal: input => create(input, 'server-snapshot'),
    async createFromRenderer(args) {
      if (!args || Boolean(args.reference) === Boolean(args.view)) throw fail(tr('AI 上下文格式无效或超过大小限制。'));
      if (args.reference) {
        const shapes = { serial: ['kind', 'workspace', 'sessionId'], 'ip-control': ['kind', 'sessionId'], ssh: ['kind', 'sessionId', 'terminalId'], artifact: ['kind', 'artifactId', 'name'], 'task-run': ['kind', 'taskId'], 'task-round': ['kind', 'taskId', 'round', 'targetIndex'] };
        shapes['stress-comparison'] = ['kind','beforeId','afterId'];
        shapes.perfetto = ['kind','id','digest'];
        const reference = args.reference, keys = shapes[reference.kind];
        if(reference.kind==='perfetto'&&(!uuid.test(reference.id)||!/^[a-f0-9]{64}$/.test(reference.digest)))throw fail(tr('AI 上下文引用无效。'));
        const firmwareOnly=reference.kind==='stress-comparison' && Object.hasOwn(reference,'firmwareOnly') && reference.firmwareOnly===true;
        if (!keys || Object.keys(reference).length !== keys.length+Number(firmwareOnly) || keys.some(key => typeof reference[key] !== 'string' || !reference[key] || reference[key].length > (key === 'artifactId' ? 2048 : 512))) throw fail(tr('AI 上下文引用无效。'));
        if (readingReference) throw fail(tr('正在读取一份 AI 来源，请稍后重试。'));
        const owner = getOwner();
        if (!owner || owner.isDestroyed()) throw fail(tr('AI 工作区窗口不可用。'));
        watch(owner);
        const generation = generations.get(owner), initialLifecycle = lifecycle;
        const operation = { owner, controller: new AbortController() }; active.add(operation); readingReference = true;
        try {
          const input = await readReference(reference, { signal: operation.controller.signal });
          if (owner.isDestroyed() || owner !== getOwner() || generations.get(owner) !== generation || lifecycle !== initialLifecycle) throw fail(tr('AI 工作区窗口已变化，请重新带入上下文。'));
          const binding=reference.kind==='perfetto'&&input.spool
            ? require('./performance-trace-material.cjs').keyFor(reference)
            : createHash('sha256').update(JSON.stringify(reference)).digest('hex');
          return await create(input, 'server-snapshot', binding, true);
        } finally { active.delete(operation); readingReference = false; }
      }
      const view = args.view;
      if (!view || Object.keys(view).some(key => !['origin', 'title', 'question', 'text', 'deviceId', 'truncated'].includes(key))
        || Object.hasOwn(view, 'truncated') && typeof view.truncated !== 'boolean'
        || !['log-filter', 'log-marker', 'log-diagnostic', 'serial-selection', 'ssh-selection', 'device-error', 'perfetto', 'selected-text'].includes(view.origin)) throw fail(tr('AI 上下文格式无效或超过大小限制。'));
      return create(view, 'renderer-view', undefined, true);
    },
    get: id => metadata(resolve(id)),
    list: () => basket ? basket.list() : { revision: 0, items: [], bytes: 0 },
    async remove(id) {
      if (!basket) throw fail(tr('AI 工作区暂不可用。'));
      const result = await basket.remove(id); discardEntry(id); return result;
    },
    async clear() {
      if (!basket) throw fail(tr('AI 工作区暂不可用。'));
      const result = await basket.clear();
      for (const [id, entry] of contexts) if (entry.basketItem) discardEntry(id);
      return result;
    },
    resolveBasket: (revision, options) => basket ? basket.resolve(revision, options) : { revision: 0, items: [], entries: [] },
    async resolveForWorkspace(id) {
      const entry = resolve(id);
      return { ...metadata(entry), ...(entry.materials && { materials:structuredClone(entry.materials) }),
        entries: entry.entries.map(item => ({ ...item, provenance: { ...item.provenance },
        windowInfo: item.windowInfo ? { ...item.windowInfo } : undefined,
        originalLineNumbers: item.originalLineNumbers?.slice(), events: item.events?.map(event => ({ ...event })) })) };
    },
    cleanup: () => { lifecycle++; for (const item of active) item.controller.abort(); for (const id of contexts.keys()) discardEntry(id); },
  };
}
async function readReference(reference, options) {
  if (!reference || typeof reference !== 'object') throw fail(tr('AI 上下文引用无效。'));
  if(reference.kind==='perfetto'){
    try {return await require('./performance-monitor.cjs').readTraceEvidence(reference,options);}
    catch(error){
      if(error.code==='storage')throw fail(tr('本机可用空间不足，无法准备完整异常材料。'));
      if(error.code==='cancelled')throw fail(tr('操作已取消'));
      throw fail(tr('跟踪记录已变化或无法完整读取，未发送。'));
    }
  }
  if (reference.kind === 'ip-control') {
    const ip = require('./ip-control-ipc.cjs');
    const snapshot = ip.readAnalysisSnapshot(reference.sessionId);
    if (!snapshot || snapshot.sessionId !== reference.sessionId) throw fail(tr('所选会话已变化，请重新选择上下文。'));
    const input = await runWorkspaceJob('ip-control-snapshot', snapshot, options);
    if (!ip.isAnalysisSessionCurrent(reference.sessionId)) throw fail(tr('所选会话已变化，请重新选择上下文。'));
    return input;
  }
  if (reference.kind === 'serial') {
    if (!['rs232', 'terminal'].includes(reference.workspace)) throw fail(tr('AI 上下文引用无效。'));
    const serial = require('./serial.cjs');
    const snapshot = () => serial.snapshot ? serial.snapshot(reference.workspace) : serial.snapshots()[reference.workspace];
    const state = snapshot();
    if (!state?.sessionId || state.sessionId !== reference.sessionId) throw fail(tr('所选会话已变化，请重新选择上下文。'));
    const captured = await runWorkspaceJob('serial-snapshot', selectSerialEvidenceInput((state.entries || []).filter(row => row.sessionId === state.sessionId), { maxBytes: LIMITS.sourceBytes }), options);
    if (snapshot()?.sessionId !== reference.sessionId) throw fail(tr('所选会话已变化，请重新选择上下文。'));
    return { origin: 'serial', title: `${tr('串口会话快照')} · ${reference.workspace === 'terminal' ? tr('串口终端') : tr('RS232调试')} · ${state.path || ''}`,
      timeBasis: tr('每行前缀为本机接收或发送时间，非设备事件时间'), question: tr('请分析这段已选择的串口上下文。'), deviceId: '',
      ...captured };
  }
  if (reference.kind === 'ssh') {
    const ssh = require('./ssh.cjs');
    const source = ssh.getAnalysisSources().find(item => item.sessionId === reference.sessionId && item.terminalId === reference.terminalId);
    if (!source) throw fail(tr('所选会话已变化，请重新选择上下文。'));
    return { origin: 'ssh', title: `${tr('SSH 终端快照')} · ${source.name} · ${source.title}`.slice(0, 240),
      timeBasis: tr('终端缓冲快照；无可靠逐行时间，不可据此确定跨源先后顺序'), question: tr('请分析这段已选择的 SSH 上下文。'), deviceId: '', ...ssh.readAnalysisTerminal(source) };
  }
  if (reference.kind === 'artifact') return require('./artifact-center.cjs').readAnalysisArtifact(reference.artifactId, reference.name, options);
  if (reference.kind === 'task-run') return require('./task-center.cjs').getRunEvidence(reference.taskId);
  if (reference.kind === 'stress-comparison') return require('./task-center.cjs').getStressComparison(reference);
  if (reference.kind === 'task-round') return require('./task-center.cjs').getRoundEvidence(reference);
  throw fail(tr('AI 上下文引用无效。'));
}
let broker;
function publishHandoff(ctx, owner, payload, { foreground = false } = {}) {
  const window = ctx.getMainWindow();
  if (!window || window.isDestroyed() || window.webContents !== owner) throw fail(tr('AI 工作区窗口不可用。'));
  owner.send('ai-handoff:available', payload);
  // Only the explicit contextual-entry IPC asks to foreground the destination.
  // Internal completion/progress producers never gain focus by publishing data.
  if (foreground) { if (window.isMinimized?.()) window.restore(); window.show(); window.focus(); }
}
function runtime() {
  if (!broker) {
    const ctx = require('./app-context.cjs');
    const { app } = require('electron');
    const path = require('node:path');
    broker = createHandoffBroker({ getOwner: () => ctx.getMainWindow()?.webContents,
      freeze: (args, options) => runWorkspaceJob('freeze', args, options), readReference,
      basket: require('./ai-evidence-basket-store.cjs').createEvidenceBasketStore({ filename: path.join(app.getPath('userData'), 'ai-workspace-evidence-basket.json') }),
      publish: (owner, value, options) => publishHandoff(ctx, owner, value, options) });
  }
  return broker;
}
function register(ipcMain) {
  const ctx = require('./app-context.cjs');
  for (const method of ['create', 'get', 'list', 'remove', 'clear']) ipcMain.handle(`ai-handoff:${method}`, async (event, args) => {
    const mayUseLogWindow = method === 'create' && !['ip-control','perfetto'].includes(args?.reference?.kind)
      && args?.view?.origin !== 'selected-text';
    const windows = mayUseLogWindow ? [ctx.getMainWindow(), ctx.getLogAnalyzerWindow()] : [ctx.getMainWindow()];
    const allowed = windows.some(window => window && !window.isDestroyed() && window.webContents === event.sender && event.senderFrame === window.webContents.mainFrame);
    if (!allowed) return { ok: false, code: 'AI_HANDOFF_OWNER', error: tr('仅允许在应用主窗口或日志窗口带入 AI 上下文。') };
    try {
      if (method === 'get') return { ok: true, handoff: runtime().get(args?.handoffId) };
      if (method === 'create') return { ok: true, ...await runtime().createFromRenderer(args) };
      const basket = await (method === 'list' ? runtime().list() : method === 'remove' ? runtime().remove(args?.id) : runtime().clear());
      return { ok: true, basket };
    }
    catch (error) { return { ok: false, code: error.code, error: error.message }; }
  });
}
module.exports = { createHandoffBroker, publishHandoff, LIMITS, register, createInternal: input => runtime().createInternal(input),
  resolveForWorkspace: id => runtime().resolveForWorkspace(id), resolveBasket: (revision, options) => runtime().resolveBasket(revision, options), cleanup: () => broker?.cleanup() };
