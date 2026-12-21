const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { tr } = require('./localization.cjs');
const { sanitize, freezeEntry } = require('./ai-workspace-evidence.cjs');
const { normalizeReview } = require('./ai-workspace-store-async.cjs');

const MAX = 128 * 1024;
const invalid = () => Object.assign(Error(tr('案例包无效、内容被修改或尚未人工验证。')),
  { code: 'AI_KNOWLEDGE', safe: true });
const hash = payload => createHash('sha256').update(JSON.stringify(payload)).digest('hex');
const format = 'workbench-knowledge-v1';
const field = (text, max) => {
  if (typeof text !== 'string' || !text.trim() || text.length > max) throw invalid();
  const value = sanitize(text.trim());
  if (value.length > max) throw invalid();
  return value;
};

// Deliberately omit evidence, reports, identities, local paths and issue links.
// A checksum detects corruption but is not proof of who exported this brief.
function exportBrief(report) {
  const review = normalizeReview(report.review);
  if (review.status !== 'verified') throw invalid();
  const data = { name: field(report.name, 80), question: field(report.preview.question, 4000), review };
  return JSON.stringify({ format, data, sha256: hash(data) }, null, 2) + '\n';
}
function importBrief(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX) throw invalid();
  let body;
  try { body = JSON.parse(raw); } catch { throw invalid(); }
  if (body?.format !== format || !body.data || body.sha256 !== hash(body.data)) throw invalid();
  const data = body.data, review = normalizeReview(data.review);
  if (review.status !== 'verified' || Object.keys(data).some(key => !['name','question','review'].includes(key))) throw invalid();
  const name = field(data.name, 80), question = field(data.question, 4000);
  const summary = tr('团队提供的历史记录，尚未在本机复核。') + '\n' + review.rootCause;
  const entry = freezeEntry({ kind: 'text', label: tr('团队案例'), target: '', text: [name, question, review.rootCause, review.solution, review.verification].join('\n') }, 0, Date.now());
  entry.provenance = { trust: 'renderer-view', origin: 'team-knowledge' };
  const report = { id: randomUUID(), kind: 'analysis', createdAt: new Date().toISOString(),
    preview: { id: randomUUID(), question, entries: [entry] },
    result: { summary, findings: [], hypotheses: [], limitations: [tr('外部案例不代表当前设备的复现结果。')], nextSteps: [] } };
  return { name, report, sourceReview:review, review: { ...review, status: 'unverified', verification: '' } };
}
async function readBrief(filename) {
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX) throw invalid();
  const handle = await fs.open(filename, 'r');
  try {
    const open = await handle.stat();
    if (!open.isFile() || stat.dev !== open.dev || stat.ino !== open.ino || open.size > MAX) throw invalid();
    const buffer = Buffer.alloc(MAX + 1);
    const { bytesRead } = await handle.read(buffer);
    if (bytesRead !== stat.size) throw invalid();
    return importBrief(buffer.toString('utf8', 0, bytesRead));
  } finally { await handle.close(); }
}
module.exports = { readBrief, importBrief, exportBrief };
