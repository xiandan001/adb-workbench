const { tr, getLocale } = require('./localization.cjs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { fail } = require('./ai-tools-file-safety.cjs');
const { createAiToolsSessionArchives } = require('./ai-tools-session-archives.cjs');
const { localCache } = require('./ai-tools-session-index.cjs');

function createAiToolsSessions({ home, directory, canEncrypt, encrypt, decrypt, timeoutMs = 60000 } = {}) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw fail('AI_TOOLS_SESSION_PATH', tr("会话根目录无效"));
  const archives = directory ? createAiToolsSessionArchives({ directory, home, canEncrypt, encrypt, decrypt }) : null;
  let worker; let disposed = false; let sequence = 0; let generation = 0; let scanning = false; let scanAbort; const pending = new Map(); const archiveIndex = new Map();
  function rejectAll(error) { for (const task of pending.values()) { clearTimeout(task.timer); task.reject(error); } pending.clear(); scanning = false; }
  function initialize() {
    if (worker) return;
    const workerPath = path.join(__dirname, 'ai-tools-sessions-worker.cjs').replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
    const instance = new Worker(workerPath, { workerData: { home, directory, locale: getLocale() }, resourceLimits: { maxOldGenerationSizeMb: 192 } });
    worker = instance;
    instance.on('message', reply => { if (worker !== instance) return; const task = pending.get(reply.id); if (!task) return; pending.delete(reply.id); clearTimeout(task.timer); reply.error ? task.reject(fail(reply.error.code, reply.error.message)) : task.resolve(reply.result); });
    instance.on('error', () => { if (worker === instance) { worker = null; rejectAll(fail('AI_TOOLS_SESSION_FAILED', tr("会话后台任务失败，源文件未修改"))); } });
    instance.on('exit', () => { if (worker === instance) { worker = null; rejectAll(fail('AI_TOOLS_SESSION_EXIT', tr("会话后台任务已退出，请重新扫描"))); } });
  }
  function request(command, args = {}, internal = false) {
    if (disposed) return Promise.reject(fail('AI_TOOLS_DISPOSED', tr("会话管理已退出")));
    if (!internal && scanning || pending.size >= 4) return Promise.reject(fail('AI_TOOLS_BUSY', tr("会话后台正在读取，请稍后重试")));
    initialize();
    return new Promise((resolve, reject) => {
      const id = ++sequence; const timer = setTimeout(() => { const current = worker; worker = null; rejectAll(fail('AI_TOOLS_SESSION_TIMEOUT', tr("会话读取超时，任务已停止；源文件未修改"))); void current?.terminate(); }, timeoutMs);
      pending.set(id, { command, resolve, reject, timer });
      try { worker.postMessage({ id, command, args, locale: getLocale() }); }
      catch { pending.delete(id); clearTimeout(timer); reject(fail('AI_TOOLS_SESSION_FAILED', tr("会话后台数据传输失败，请重新扫描"))); }
    });
  }
  async function cancelPending() {
    generation++; scanAbort?.abort(); scanAbort = null; archiveIndex.clear();
    const current = worker; worker = null;
    rejectAll(fail('AI_TOOLS_CANCELLED', tr("会话读取已取消"))); await current?.terminate();
  }
  async function archiveRequest(id, command, extra, expectedHash) {
    const current = generation;
    archives.requireReadable();
    const { cipher, hash } = await request('archive-envelope', {id,expectedHash}, true);
    if (current !== generation) throw fail('AI_TOOLS_CANCELLED', tr("会话读取已取消"));
    const decoded = archives.decryptEnvelope(Buffer.from(cipher));
    if (current !== generation) throw fail('AI_TOOLS_CANCELLED', tr("会话读取已取消"));
    const result = await request(command, { id, ...extra, decoded }, true);
    if (result.indexed && current === generation) archiveIndex.set(id, hash);
    return result;
  }
  async function scan() {
    if (disposed) throw fail('AI_TOOLS_DISPOSED', tr("会话管理已退出"));
    if (scanning || pending.size) throw fail('AI_TOOLS_BUSY', tr("会话后台正在读取，请稍后重试"));
    scanning = true; const current = ++generation; const abort = new AbortController(); scanAbort = abort; archiveIndex.clear();
    try {
      const cache = localCache({directory,canEncrypt,encrypt,decrypt});
      await request('scan', {cache}, true);
      // Keep the cancellable async directory walk. All per-file reads,
      // decoding and integrity checks stay with the indexing worker.
      const ids = archives ? await archives.archiveFiles(abort.signal) : [];
      for (const id of ids) {
        if (current !== generation || abort.signal.aborted) throw fail('AI_TOOLS_CANCELLED', tr("会话读取已取消"));
        await archiveRequest(id,'archive-index');
      }
      if (current !== generation || abort.signal.aborted) throw fail('AI_TOOLS_CANCELLED', tr("会话读取已取消"));
      return await request('scan-finish', {}, true);
    } catch (error) { if (current === generation) await cancelPending(); throw error; }
    finally { if (current === generation) { scanning = false; scanAbort = null; } }
  }
  function open(args = {}) {
    if (disposed) return Promise.reject(fail('AI_TOOLS_DISPOSED', tr("会话管理已退出")));
    if (scanning || pending.size >= 4) return Promise.reject(fail('AI_TOOLS_BUSY', tr("会话后台正在读取，请稍后重试")));
    const { id, offset, search, matchIndex } = args;
    if (!archiveIndex.has(id)) return request('open', {id,offset,search,matchIndex});
    return archiveRequest(id,'open',{offset,search,matchIndex},archiveIndex.get(id));
  }
  return { scan, list: args => request('list', args), open,
    resumeTarget: args => request('resume-target',{id:args?.id}),
    cancelPending,
    async dispose() { disposed = true; archives?.dispose(); await cancelPending(); } };
}

module.exports = { createAiToolsSessions };
