const { randomUUID } = require('node:crypto');
const { freezeRunReview } = require('./task-agent-review-projection.cjs');

const ref = { type:'string', minLength:1, maxLength:160 };
const taskId = { type:'string', pattern:'^task-[0-9]+-[0-9a-fA-F]{1,32}$' };
const tool = (name, properties, required = []) => ({
  name, annotations:{readOnlyHint:true, destructiveHint:false, openWorldHint:false},
  inputSchema:{type:'object', additionalProperties:false, properties, required},
});
const tools = [
  tool('test_run_review',
    {taskId, reviewRef:ref, round:{type:'integer',minimum:1}, offset:{type:'integer',minimum:0}, limit:{type:'integer',minimum:1,maximum:50}}),
  tool('protocol_transaction_review',
    {reviewRef:ref, transactionRef:ref}, ['reviewRef','transactionRef']),
  tool('evidence_context',
    {reviewRef:ref, evidenceRef:ref}, ['reviewRef','evidenceRef']),
];
const fail = code => ({ok:false,code});
const validRef = v => typeof v === 'string' && /^[\w-]{1,160}$/.test(v);

function valid(name, args) {
  const schema = tools.find(t=>t.name === name)?.inputSchema;
  if (!schema || !args || typeof args !== 'object' || Array.isArray(args) ||
      !Object.keys(args).every(k=>Object.hasOwn(schema.properties,k)) || !schema.required.every(k=>Object.hasOwn(args,k))) return false;
  for (const k of ['reviewRef','transactionRef','evidenceRef']) if (Object.hasOwn(args,k) && !validRef(args[k])) return false;
  return (!Object.hasOwn(args,'taskId') || typeof args.taskId === 'string' && args.taskId.length <= 128 && /^task-\d+-[a-f\d]{1,32}$/i.test(args.taskId)) &&
    (!Object.hasOwn(args,'round') || Number.isSafeInteger(args.round) && args.round >= 1) &&
    (!Object.hasOwn(args,'offset') || Number.isSafeInteger(args.offset) && args.offset >= 0 && (!args.offset || !!args.reviewRef)) &&
    (!Object.hasOwn(args,'limit') || Number.isSafeInteger(args.limit) && args.limit >= 1 && args.limit <= 50);
}

// A reference pins a specific immutable run, never permissions. Opening a newer run
// does not redirect an existing reference to it; removing the record invalidates it.
function createRunReader(loadRun, now = Date.now) {
  const snapshots = new Map();
  function call(name, args = {}) {
    if (!valid(name,args)) return fail('REVIEW_INVALID_ARGUMENT');
    try {
      const at = now();
      for (const [key,s] of snapshots) if (s.expiresAt <= at) snapshots.delete(key);
      let key = args.reviewRef, snapshot;
      if (key) {
        snapshot = snapshots.get(key);
        if (!snapshot || !snapshot.isCurrent()) { snapshots.delete(key); return fail('REVIEW_REFERENCE_EXPIRED'); }
        if (args.taskId && args.taskId !== snapshot.projection.runId) return fail('REVIEW_RUN_MISMATCH');
      } else {
        const run = loadRun(args.taskId);
        if (!run?.isCurrent()) return fail('REVIEW_SOURCE_UNAVAILABLE');
        for (const [candidate,s] of snapshots) {
          if (s.projection.runId === run.id && s.isCurrent()) { key=candidate; snapshot=s; break; }
        }
        if (!snapshot) {
          snapshot = {projection:freezeRunReview(run).forScopes(['protocol','frames']), support:run.support, isCurrent:run.isCurrent, expiresAt:at+15*60_000};
          key = randomUUID();
          if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value);
          snapshots.set(key,snapshot);
        }
      }
      const projection = snapshot.projection;
      const value = name === 'test_run_review' ? projection.review({offset:args.offset ?? 0, limit:args.limit ?? 20,round:args.round})
        : name === 'protocol_transaction_review' ? projection.transaction(args.transactionRef) : projection.evidence(args.evidenceRef);
      if (!value) return fail('REVIEW_REFERENCE_NOT_FOUND');
      const result = {...value, ok:true, runId:projection.runId, reviewRef:key, expiresAt:snapshot.expiresAt};
      return Buffer.byteLength(JSON.stringify(result)) <= 256 * 1024 ? result : fail('REVIEW_RESULT_TOO_LARGE');
    } catch { return fail('REVIEW_DATA_UNAVAILABLE'); }
  }
  return {tools,call,support: (key,round,targetIndex) => {
    const snapshot=snapshots.get(key);
    return snapshot?.isCurrent() && snapshot.expiresAt > now() ? snapshot.support?.(round,targetIndex) : null;
  }, isCurrent: value => {
    const s = snapshots.get(value?.reviewRef);
    return !!s && now() < s.expiresAt && s.isCurrent();
  }};
}

module.exports = { tools, createRunReader };
