// Checkpoints contain redacted material and validated answers, not a grant
// to contact a provider. All disk/JSON/encryption work runs on the worker.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { atomicWriteAsync, cancelled } = require('./ai-workspace-store-async.cjs');
const { UUID } = require('./ai-workspace-history.cjs');
const { tr } = require('./localization.cjs');

const error = () => Object.assign(Error(tr('分析断点不可用，请重新准备材料。')), { code: 'AI_CHECKPOINT', safe: true });
const MAX_SCOPE = 64 * 1024 * 1024;
const MAX_RESPONSE = 512 * 1024;
const MAX_STATE = 24 * 1024;
const MAX_ACTIVE = 12;
const integer = n => Number.isSafeInteger(n) && n >= 0;

function seal(key, name, data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  cipher.setAAD(Buffer.from(name));
  return Buffer.concat([iv, cipher.update(JSON.stringify(data), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

function open(key, name, encoded) {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length <= 28) throw error();
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), bytes.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8'));
}

async function checkDirectory(dir, create) {
  if (create) await fs.mkdir(dir, { mode: 0o700, recursive: true });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.resolve(await fs.realpath(dir)) !== dir) throw error();
}
async function read(file, limit) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw error();
  const handle = await fs.open(file, 'r');
  try {
    const check = await handle.stat();
    if (stat.dev !== check.dev || stat.ino !== check.ino || stat.size !== check.size) throw error();
    const data = await handle.readFile('utf8');
    if (data.length > limit) throw error();
    return data;
  } finally { await handle.close(); }
}

async function checkpointJob(method, args, flag) {
  cancelled(flag);
  const { directory, id, key } = args;
  const root = path.resolve(directory);
  if (!path.isAbsolute(directory) || path.basename(root) !== 'ai-analysis-resume') throw error();
  if (method === 'probe') {
    try {
      await checkDirectory(root, false);
      return { wrapped: await read(path.join(root, 'key.bin'), 16384) };
    } catch (failure) {
      if (failure.code === 'ENOENT') return {};
      throw error();
    }
  }
  if (method === 'init') {
    await checkDirectory(root, true);
    const file = path.join(root, 'key.bin');
    // Only create a key on the first write; never replace an existing key.
    try { return { wrapped: await read(file, 16384) }; }
    catch (failure) { if (failure.code !== 'ENOENT') throw error(); }
    await atomicWriteAsync(file, args.wrapped, { flag });
    return { wrapped: args.wrapped };
  }
  await checkDirectory(root, false);
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw error();
  const ids = async () => (await fs.readdir(root)).filter(name => UUID.test(name));
  async function loadState(token) {
    const dir = path.join(root, token);
    await checkDirectory(dir, false);
    const record = open(key, token + '/state', await read(path.join(dir, 'state'), MAX_STATE));
    if (record.id !== token || !integer(record.completed) || !integer(record.maps)) throw error();
    return record;
  }
  if (method === 'prepare' || method === 'begin') {
    if ((await ids()).length >= MAX_ACTIVE) throw Object.assign(error(), {
      message: tr('可恢复的分析已满，请先继续或移除一个分析断点。'),
    });
    if (method === 'prepare') return true;
  }
  if (method === 'list' || method === 'bindings') {
    const items = [];
    for (const token of await ids()) {
      cancelled(flag);
      try {
        const { bindings, ...item } = await loadState(token);
        if (method === 'bindings') items.push(...bindings);
        else if (item.completed) items.push(item);
        else items.push({ id: token, corrupt: true });
      } catch {
        if (method === 'bindings') return null;
        items.push({ id: token, corrupt: true });
      }
    }
    return method === 'list' ? items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) : items;
  }
  if (typeof id !== 'string' || !UUID.test(id)) throw error();
  const dir = path.join(root, id);
  const write = async (name, value) => atomicWriteAsync(path.join(dir, name), seal(key, id + '/' + name, value), { flag });
  const get = async (name, max) => open(key, id + '/' + name, await read(path.join(dir, name), max));
  if (method === 'begin') {
    const { snapshot, parts, model } = args;
    await fs.mkdir(dir, { mode: 0o700 });
    await checkDirectory(dir, false);
    const bindings = snapshot.preview.entries.filter(entry => entry.provenance?.origin === 'workspace-batches').map(entry => entry.provenance.binding);
    const state = { id, parts, model, bindings, question: snapshot.preview.question.slice(0, 100),
      createdAt: Date.now(), updatedAt: Date.now(), completed: 0, maps: 0, tokens: 0, lastSummary: '' };
    await write('snapshot', snapshot);
    await write('state', state);
    return true;
  }
  await checkDirectory(dir, false);
  if (method === 'discard') {
    const state = await loadState(id).catch(() => null);
    cancelled(flag);
    // Retire the directory first so a failure cannot present a partial job.
    const retired = path.join(root, '.' + randomUUID() + '.retired');
    await fs.rename(dir, retired);
    for (const file of await fs.readdir(retired)) {
      if (/^(state|snapshot|r\d+)$/.test(file)) await fs.unlink(path.join(retired, file)).catch(() => {});
    }
    await fs.rmdir(retired).catch(() => {});
    return { retiredBindings: state?.bindings || [] };
  }
  const state = await loadState(id);
  if (method === 'load') return { state, snapshot: await get('snapshot', MAX_SCOPE) };
  if (!integer(args.offset) || args.offset > state.completed) throw error();
  if (method === 'read') {
    if (!integer(args.length) || args.length > 16) throw error();
    const answers = [];
    for (let i = args.offset; i < Math.min(state.completed, args.offset + args.length); i++) {
      cancelled(flag);
      answers.push(await get('r' + i, MAX_RESPONSE));
    }
    return answers;
  }
  if (method === 'append') {
    if (state.completed !== args.offset || !args.answers?.length || args.answers.length > 16) throw error();
    for (const answer of args.answers) {
      cancelled(flag);
      await write('r' + state.completed, answer);
      state.completed++;
      if (answer.map) state.maps++;
      if (!answer.usage) state.tokens = null;
      else if (state.tokens != null) state.tokens += answer.usage.totalTokens;
      state.lastSummary = answer.result.summary.slice(0, 360);
    }
    state.updatedAt = Date.now();
    await write('state', state);
    return state;
  }
  throw error();
}
module.exports = { checkpointJob };
