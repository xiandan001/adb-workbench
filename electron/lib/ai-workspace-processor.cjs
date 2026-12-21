const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { getLocale, tr } = require('./localization.cjs');
const policy = require('./ai-context-limits.json');
const { workspaceReservation } = require('./ai-workspace-memory.cjs');
const error = (code, message) => Object.assign(new Error(message), { code, safe: true });

function createWorkspaceProcessor({ workerFactory, timeoutMs = 30000 } = {}) {
  let worker, sequence = 0, disposed = false, queuedBytes = 0;
  const pending = new Map();
  const inflight = new Map();
  function acknowledge(id) { const bytes = inflight.get(id); if (bytes === undefined) return; queuedBytes -= bytes; inflight.delete(id); }
  function finish(id, result, failure) {
    const entry = pending.get(id); if (!entry) return;
    pending.delete(id); clearTimeout(entry.timer); entry.signal?.removeEventListener('abort', entry.abort);
    if (!pending.size) worker?.unref();
    failure ? entry.reject(failure) : entry.resolve(result);
  }
  function rejectAll(failure) { inflight.clear(); queuedBytes = 0; for (const id of [...pending.keys()]) finish(id, null, failure); }
  function ensureWorker() {
    if (worker) return;
    const filename = path.join(__dirname, 'ai-workspace-worker.cjs').replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
    const options = { resourceLimits: { maxOldGenerationSizeMb: policy.workspaceWorkerHeapMb } };
    const instance = workerFactory ? workerFactory(filename, options) : new Worker(filename, options);
    worker = instance;
    instance.on('message', response => { if (worker === instance) { acknowledge(response.id); finish(response.id, response.result, response.error ? error(response.error.code, response.error.message) : null); } });
    const failed = () => { if (worker === instance) { worker = null; rejectAll(error('AI_WORKER_FAILED', tr('AI 本机后台操作未完成，请重试。'))); } };
    instance.on('error', failed); instance.on('exit', failed); instance.unref();
  }
  function run(command, args, { signal, locale = getLocale() } = {}) {
    if (disposed || signal?.aborted) return Promise.reject(error('CANCELLED', tr('操作已取消')));
    if (inflight.size >= 8) return Promise.reject(error('AI_WORKER_BUSY', tr('AI 本机后台队列已满，请稍后重试。')));
    let reservation;
    try { reservation = workspaceReservation(args); }
    catch { return Promise.reject(error('AI_WORKER_BUSY', tr('AI 本机后台队列已满，请稍后重试。'))); }
    if (queuedBytes + reservation > policy.queuedBytes) return Promise.reject(error('AI_WORKER_BUSY', tr('AI 本机后台队列已满，请稍后重试。')));
    try { ensureWorker(); worker.ref(); }
    catch { return Promise.reject(error('AI_WORKER_FAILED', tr('AI 本机后台操作未完成，请重试。'))); }
    return new Promise((resolve, reject) => {
      const id = ++sequence, cancelBuffer = new SharedArrayBuffer(4), flag = new Int32Array(cancelBuffer);
      const abort = () => { Atomics.store(flag, 0, 1); finish(id, null, error('CANCELLED', tr('操作已取消'))); };
      const timer = setTimeout(() => {
        for (const entry of pending.values()) Atomics.store(entry.flag, 0, 1);
        const old = worker; worker = null;
        rejectAll(error('AI_WORKER_TIMEOUT', tr('AI 本机后台处理超时，请缩小范围后重试。'))); void old?.terminate();
      }, timeoutMs);
      inflight.set(id, reservation); queuedBytes += reservation;
      pending.set(id, { resolve, reject, signal, abort, timer, flag }); signal?.addEventListener('abort', abort, { once: true });
      try { worker.postMessage({ id, command, args, locale, cancelBuffer }); } catch { acknowledge(id); finish(id, null, error('AI_WORKER_FAILED', tr('AI 本机后台操作未完成，请重试。'))); }
      if (signal?.aborted) abort();
    });
  }
  async function dispose() {
    disposed = true;
    for (const entry of pending.values()) Atomics.store(entry.flag, 0, 1);
    const old = worker; worker = null; rejectAll(error('CANCELLED', tr('操作已取消'))); await old?.terminate();
  }
  return { run, dispose };
}
let shared, generation;
function runWorkspaceJob(command, args, options = {}) {
  if(!shared){
    shared=createWorkspaceProcessor();
    generation={abort:new AbortController(),queued:0,bytes:0};
  }
  const processor=shared, owner=generation;
  // Keep commits and checkpoint updates ordered and never interrupt a write.
  if(command==='export'||/^(checkpoint|basket):|:(save|update|delete)$/.test(command))return processor.run(command,args,options);
  let bytes;
  try { bytes=workspaceReservation(args); }
  catch { return Promise.reject(error('AI_WORKER_BUSY', tr('AI 本机后台队列已满，请稍后重试。'))); }
  if(owner.queued>=8||owner.bytes+bytes>policy.queuedBytes)return Promise.reject(error('AI_WORKER_BUSY', tr('AI 本机后台队列已满，请稍后重试。')));
  owner.queued++;owner.bytes+=bytes;
  const signal=options.signal?AbortSignal.any([options.signal,owner.abort.signal]):owner.abort.signal;
  const priority=/:(load|list)$/.test(command)?'interactive':command.endsWith(':searchTurns')?'index':'report';
  return require('./workbench-resources.cjs').schedule(priority,current=>processor.run(command,args,{...options,signal:current}),
    {source:'ai',signal,interruptible:true}).finally(()=>{owner.queued--;owner.bytes-=bytes;});
}
async function cleanupWorkspaceProcessor() {
  const current=shared;shared=null;
  generation?.abort.abort();
  await current?.dispose();
}
function createWorkerReportStore({ directory, casebook = false, recent = false, processor = runWorkspaceJob }) {
  const prefix = casebook ? 'casebook:' : 'history:';
  const call = (method, args, options) => processor(prefix + method, { directory, recent, ...args }, options);
  return {
    retainedBindings: options => call('retainedBindings', {}, options),
    list: (query = {}, options) => call('list', { query }, options),
    load: (id, options) => call('load', { id }, options),
    summary: (id, options) => call('summary', { id }, options),
    save: casebook ? (report, name, review, options) => call('save', { report, name, review }, options)
      : (report, name, options) => call('save', { report, name }, options),
    update: (id, revision, review, options) => call('update', { id, revision, review }, options),
    delete: (id, options) => call('delete', { id }, options),
    similar: (report, limit, options) => call('similar', { report, limit }, options),
    matchCases: (query, limit, options) => call('matchCases', { query, limit }, options),
  };
}
function createWorkerCheckpoints({ directory, safeStorage, processor = runWorkspaceJob }) {
  if (!safeStorage?.isEncryptionAvailable?.() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') return null;
  const run = (method, args, signal) => processor('checkpoint:' + method, { directory, ...args }, { signal });
  let cached;
  async function keyFor(write) {
    if (cached) return cached;
    let { wrapped } = await run('probe');
    if (!wrapped && !write) return null;
    if (!wrapped) {
      const key = require('node:crypto').randomBytes(32).toString('hex');
      ({ wrapped } = await run('init', { wrapped: safeStorage.encryptString(key).toString('base64') }));
    }
    cached = safeStorage.decryptString(Buffer.from(wrapped, 'base64'));
    if (!/^[a-f0-9]{64}$/.test(cached)) throw error('AI_CHECKPOINT', tr('分析断点不可用，请重新准备材料。'));
    return cached;
  }
  const call = async (method, args, signal) => {
    const key = await keyFor(method === 'begin' || method === 'prepare');
    if (!key && (method === 'bindings' || method === 'list')) return [];
    return run(method, { ...args, key }, signal);
  };
  return {
    prepare: signal => call('prepare', {}, signal),
    list: signal => call('list', {}, signal),
    retainedBindings: () => call('bindings', {}),
    load: (id, signal) => call('load', { id }, signal),
    begin: (id, snapshot, parts, model) => call('begin', { id, snapshot, parts, model }),
    read: (id, offset, length, signal) => call('read', { id, offset, length }, signal),
    append: (id, offset, answers) => call('append', { id, offset, answers }),
    discard: id => call('discard', { id }),
  };
}
module.exports = { createWorkspaceProcessor, runWorkspaceJob, cleanupWorkspaceProcessor, createWorkerReportStore, createWorkerCheckpoints };
