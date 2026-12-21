const fs = require('node:fs/promises');
const path = require('node:path');
const { tr } = require('./localization.cjs');
const { atomicWriteAsync } = require('./ai-workspace-store-async.cjs');
const { validId } = require('./shared-ai-review.cjs');

// Only manually pinned conclusions are persisted. No raw rows, account
// credentials, AI reasoning, preview IDs or consent are copied to this index.
function createReviewPins(root) {
  const invalid = () => new Error(tr('共享报告索引不可用，原记录已保留。'));
  const filename = id => {
    if (!validId(id)) throw invalid();
    return path.join(root, id + '.json');
  };
  async function ready(create) {
    if (create) await fs.mkdir(root,{recursive:true});
    const directory = await fs.lstat(root).catch(error => { if (error.code !== 'ENOENT') throw invalid(); });
    if (!directory) return false;
    if (!directory.isDirectory() || directory.isSymbolicLink() || path.resolve(await fs.realpath(root)) !== path.resolve(root)) throw invalid();
    return true;
  }
  async function list() {
    if (!await ready(false)) return [];
    const files = (await fs.readdir(root)).filter(file => file.endsWith('.json') && validId(file.slice(0,-5)));
    if (files.length > 100) throw invalid();
    const items = [];
    for (const file of files) {
      const id = file.slice(0,-5), target = filename(id);
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 1024 * 1024) throw invalid();
      const value = JSON.parse(await fs.readFile(target,'utf8'));
      if (value.id !== id) throw invalid();
      items.push(value);
    }
    return items;
  }
  async function put(record) {
    await ready(true);
    const rows = await list(), data = JSON.stringify(record);
    if (rows.some(item => item.id === record.id)) return;
    if (rows.length >= 100 || Buffer.byteLength(data) > 1024 * 1024) throw invalid();
    await atomicWriteAsync(filename(record.id), data);
  }
  async function remove(id) {
    if (!await ready(false)) throw invalid();
    const target=filename(id), stat=await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw invalid();
    await fs.unlink(target);
  }
  return {list,put,remove};
}
module.exports = { createReviewPins };
