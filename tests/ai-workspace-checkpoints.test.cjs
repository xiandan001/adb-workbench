const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createWorkerCheckpoints, runWorkspaceJob, cleanupWorkspaceProcessor } = require('../electron/lib/ai-workspace-processor.cjs');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { createEvidenceAdapter } = require('../electron/lib/ai-workspace-evidence.cjs');

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value, 'hex'),
  decryptString: bytes => bytes.toString('hex'),
};

async function harness(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'workbench-recovery-'));
  const previous = process.env.VEYLO_AI_TEST_MATERIALS;
  process.env.VEYLO_AI_TEST_MATERIALS = root;
  const dir = path.join(root, 'ai-analysis-resume');
  let service, store, model = 'original', grants = 0, failAfter = 10;
  const sent = [];
  const evidence = createEvidenceAdapter({ processor: runWorkspaceJob, runAdb: assert.fail });
  const reopen = async () => {
    await service?.dispose();
    await cleanupWorkspaceProcessor();
    store = createWorkerCheckpoints({ directory: dir, safeStorage });
    service = createAiWorkspaceService({
      processor: runWorkspaceJob, evidence, client: assert.fail, checkpoints: store,
      membership: () => ({ activated: true, scope: 'vip' }),
      checkpointModel: () => ({ model }),
      withAnalysis: ({ onApproved }, action) => { grants++; onApproved(); return action(); },
      batchClient: async (requests, { onAnswer }) => {
        const rows = [];
        for (let index = 0; index < requests.length; index++) {
          if (sent.length >= failAfter) { rows.push({ ok: false, code: 'network' }); continue; }
          const request = requests[index];
          const data = JSON.parse(request.userContent);
          const ref = request.mapping[0];
          sent.push(data.partialResults ? 'summary' : ref.lineStart);
          const result = { summary: 'FROZEN_PARTIAL_' + ref.lineStart, findings: [], hypotheses: [], limitations: [], nextSteps: [] };
          const row = { ok: true, text: JSON.stringify(result), usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } };
          await onAnswer(index, row);
          rows.push(row);
        }
        return rows;
      },
    });
  };
  t.after(async () => {
    await service?.dispose();
    await cleanupWorkspaceProcessor();
    if (previous === undefined) delete process.env.VEYLO_AI_TEST_MATERIALS;
    else process.env.VEYLO_AI_TEST_MATERIALS = previous;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const call = (method, args = {}) => service.call(method, args);
  await reopen();
  const caseId = randomUUID();
  const original = await call('collect', { caseId, mode: 'analysis', question: 'Inspect QA_INPUT_01',
    text: Array.from({ length: 3800 }, (_, i) => 'QA_INPUT_01 ' + i + ' ' + 'x'.repeat(1024)).join('\n') });
  assert.ok(original.ok, original.error);
  const request = { caseId, previewId: original.preview.id, consent: true };
  const all = original.materialBudget.batched.parts;
  const failed = await call('analyze', request);
  assert.equal(failed.code, 'network', JSON.stringify(failed).slice(0, 400));
  const [item] = (await call('resumeList')).items;
  assert.equal(item.completed, 10);
  assert.equal(item.tokens, 60);
  assert.equal(item.maps, 10);
  assert.equal(sent.length, 10);
  assert.equal(grants, 1);
  failAfter = Infinity;
  return { reopen, call, item, all, dir, sent, get grants() { return grants; }, set model(value) { model = value; } };
}

test('interrupted batch reopens exact material and reuses validated requests without replaying consent', async t => {
  const h = await harness(t);
  for (const file of ['state', 'snapshot', 'r0']) {
    const bytes = Buffer.from(await fs.readFile(path.join(h.dir, h.item.id, file), 'utf8'), 'base64');
    assert.doesNotMatch(bytes.toString('utf8'), /QA_INPUT_01|FROZEN_PARTIAL/);
  }
  await h.reopen();
  const caseId = randomUUID();
  const load = () => h.call('resumeLoad', { caseId, id: h.item.id });
  h.model = 'different';
  assert.equal((await load()).code, 'AI_CHECKPOINT_CHANGED');
  h.model = 'original';
  const resumed = await load();
  assert.ok(resumed.ok, resumed.error);
  assert.equal(h.grants, 1);
  assert.equal((await h.call('analyze', { caseId, previewId: resumed.preview.id })).code, 'AI_PREVIEW_EXPIRED');
  assert.equal(h.sent.length, 10);
  const answer = await h.call('analyze', { caseId, previewId: resumed.preview.id, consent: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(h.grants, 2);
  assert.equal(h.sent.length, h.all + 1);
  assert.equal(h.sent.at(-1), 'summary');
  assert.equal(new Set(h.sent).size, h.sent.length);
  assert.equal(answer.usage.totalTokens, (h.all + 1 - 10) * 6);
  assert.deepEqual((await h.call('resumeList')).items, []);
});

test('corrupt checkpoint never reports a full result, cannot navigate filenames, and may be discarded', async t => {
  const h = await harness(t);
  await h.reopen();
  const caseId = randomUUID();
  const resume = await h.call('resumeLoad', { caseId, id: h.item.id });
  const bad = path.join(h.dir, h.item.id, 'r0');
  await fs.truncate(bad, 20);
  const result = await h.call('analyze', { caseId, consent: true, previewId: resume.preview.id });
  assert.equal(result.ok, false);
  assert.equal(result.turn, undefined);
  assert.equal(h.sent.length, 10);
  assert.equal((await h.call('resumeDiscard', { id: '../outside' })).ok, false);
  assert.equal((await h.call('resumeDiscard', { id: h.item.id })).ok, true);
  assert.deepEqual((await h.call('resumeList')).items, []);
});
