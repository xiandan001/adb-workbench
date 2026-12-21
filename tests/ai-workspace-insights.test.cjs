const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { rankScope, sampleAnalysis } = require('../electron/lib/ai-analysis-scope.cjs');
const { exportBrief, importBrief } = require('../electron/lib/ai-team-knowledge.cjs');
const { createAsyncReportStore } = require('../electron/lib/ai-workspace-store-async.cjs');
const { createAiWorkspaceService } = require('../electron/lib/ai-workspace-service.cjs');
const { createEvidenceAdapter } = require('../electron/lib/ai-workspace-evidence.cjs');
const { runWorkspaceJob, cleanupWorkspaceProcessor } = require('../electron/lib/ai-workspace-processor.cjs');

const review = { status: 'verified', rootCause: 'DEADLOCK', solution: 'release lock',
  verification: 'reran scenario', packageName: 'qa.synthetic', tags: ['lock'], version: '2.0' };
const report = { name: 'DEADLOCK case', preview: { question: 'DEADLOCK on loading', entries: [{ text: 'PRIVATE' }] }, review };

async function newService(t) {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'workbench-insights-'));
  const sent = [];
  const casebook = createAsyncReportStore({ directory: path.join(dir, 'cases'), casebook: true });
  const recent = createAsyncReportStore({ directory: path.join(dir, 'recent'), recent: true });
  const service = createAiWorkspaceService({
    processor: runWorkspaceJob, casebook, recent, membership: () => ({ activated: true, scope: 'vip' }),
    evidence: createEvidenceAdapter({ processor: runWorkspaceJob, runAdb: assert.fail }),
    client: async ({ userContent, estimate }) => {
      sent.push({ content: JSON.parse(userContent), estimate });
      return { ok: true, text: JSON.stringify({ summary:'DEADLOCK', findings: [], hypotheses: [], limitations: [], nextSteps: [],
        ...(sent.at(-1).content.comparison&&{verdict:'improved'}) }) };
    },
  });
  t.after(async () => {
    await service.dispose();
    await cleanupWorkspaceProcessor();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { sent, call: (name, args) => service.call(name, args), casebook, recent };
}

test('quick/focus are opt-in, preserve original evidence, and never return sampled cache as full', async t => {
  const { call, sent, recent } = await newService(t);
  const caseId = randomUUID();
  const text = Array.from({ length: 420 }, (_, i) => i === 361 ? 'FATAL EXCEPTION UNUSUAL' : 'item ' + i).join('\n');
  const { preview } = await call('collect', { caseId, mode: 'analysis', question:'Inspect', text });
  const run = strategy => call('analyze', { caseId, previewId: preview.id, consent:true, strategy });
  assert.equal((await run('unexpected')).ok, false);
  assert.equal(sent.length, 0);
  const quick = await run('quick');
  assert.equal(quick.ok, true, quick.error);
  assert.equal(quick.turn.coverage.total, 420);
  assert.ok(quick.turn.coverage.included <= 36);
  assert.match(sent[0].content.evidence[0].text, /\[L362\] FATAL/);
  assert.equal(sent[0].estimate.scope, 'quick');
  assert.ok(sent[0].estimate.min > 0 && sent[0].estimate.max > sent[0].estimate.min);
  assert.equal(quick.turn.preview.entries[0].text, preview.entries[0].text);
  assert.ok(quick.recentItem?.id, quick.historyWarning);
  assert.equal((await recent.load(quick.recentItem.id)).coverage.included, quick.turn.coverage.included);
  const focus = await run('focus');
  assert.equal(focus.ok, true, focus.error);
  assert.ok(focus.turn.coverage.included > quick.turn.coverage.included);
  assert.match(sent[1].content.evidence[0].text, /\[L361\].*\n\[L362\] FATAL.*\n\[L363\]/);
  const full = await run();
  assert.equal(full.ok, true, full.error);
  assert.equal(full.turn.coverage, undefined);
  assert.equal(sent[2].content.evidence[0].text, preview.entries[0].text);
  assert.equal(sent[2].estimate.scope, 'full');
});

test('Perfetto counts sampled anomalies, retains rare types and blocks citations outside selected original rows', async () => {
  const text = '[L1] {"scope":"all-anomalies","offsetUnit":"byte","anomalyCount":500}\n' + Array.from({ length: 500 }, (_, i) =>
    '[L' + (i+2) + '] A' + (i+1) + ',' + (i===91 ? 'memory' : 'frame') + ',0,' + i + ',123,987,tag').join('\n');
  const sample = await sampleAnalysis({ mode: 'quick', rank: rankScope, payload: {
    evidence: [{ id: 'E1', text, provenance:{origin:'perfetto', trust:'server-snapshot'} }] } });
  assert.equal(sample.coverage.total, 500);
  assert.equal(sample.coverage.included, 36);
  assert.equal(sample.payload.evidence[0].perfetto.offsetUnit,'byte');
  assert.deepEqual(sample.coverage.groups, { frame:499, memory:1 });
  assert.match(sample.payload.evidence[0].text, /\[L93\] A92,memory/);
  const finding = line => ({ findings:[{ evidenceIds:['E1'], citations:[{evidenceId:'E1',startLine:line,endLine:line}] }] });
  sample.validate(finding(93));
  assert.throws(() => sample.validate(finding(4)), {code:'AI_CONTEXT_REFERENCE'});
});

test('only an identical follow-up on the same verified answer reuses it without creating another history turn',async t=>{
  const {call,sent,recent}=await newService(t);
  const caseId=randomUUID();
  const ask=async(question,parent,text='')=>{
    const contextRef=parent?{caseId,turnId:parent.turn.id}:undefined;
    const collected=await call('collect',{caseId,mode:'analysis',question,contextRef,text});
    assert.ok(collected.ok,collected.error);
    const answer=await call('analyze',{caseId,previewId:collected.preview.id,consent:true});
    assert.ok(answer.ok,answer.error);
    return answer;
  };
  const initial=await ask('Initial',null,'QA material');
  const first=await ask('How to verify?',initial);
  const repeat=await ask('How to verify?',first);
  assert.equal(repeat.cached,true);
  assert.equal(repeat.turn.id,first.turn.id);
  assert.equal(repeat.recentItem.id,first.recentItem.id);
  assert.equal(sent.length,2);
  assert.equal((await recent.list())[0].turnCount,2);
  const withMore=await ask('How to verify?',repeat,'New log');
  assert.equal(withMore.cached,false);
  assert.equal(sent.length,3);
});

test('team case excludes raw materials, rejects corrupt/unreviewed data and needs fresh manual verification', async t => {
  const raw = exportBrief(report);
  assert.doesNotMatch(raw,/PRIVATE/);
  assert.throws(() => importBrief(raw.replace('DEADLOCK','ANR')), {code:'AI_KNOWLEDGE'});
  assert.throws(() => exportBrief({...report,review:{...review,status:'unverified'}}), {code:'AI_KNOWLEDGE'});
  const imported = importBrief(raw);
  assert.equal(imported.review.status, 'unverified');
  assert.equal(imported.review.verification, '');
  const { call, casebook, sent } = await newService(t);
  const saved = await casebook.save(imported.report, imported.name, imported.review);
  assert.equal((await casebook.load(saved.id)).review.status,'unverified');
  const caseId = randomUUID();
  const { preview } = await call('collect', { caseId, mode:'analysis', question:'DEADLOCK', text:'QA_SOURCE' });
  const answer = await call('analyze', { caseId, previewId:preview.id, consent:true });
  assert.equal(answer.ok,true,answer.error);
  const reportRef = { caseId, turnId: answer.turn.id };
  assert.deepEqual((await call('knowledgeMatches',{reportRef})).items,[]);
  const compare = () => call('collect',{ caseId, mode:'analysis',contextRef:reportRef,referenceCaseId:saved.id,question:'Compare' });
  assert.equal((await compare()).code,'AI_KNOWLEDGE');
  await casebook.update(saved.id,saved.revision,review);
  const matches = await call('knowledgeMatches',{reportRef});
  assert.equal(matches.items[0].id,saved.id);
  const prepared = await compare();
  assert.equal(prepared.ok,true,prepared.error);
  assert.equal(prepared.preview.context.caseReview.rootCause,review.rootCause);
  assert.equal(sent.length,1);
});

test('comparison mode includes both frozen sides, is reviewed once, and never claims improvement without paired evidence',async t=>{
  const {call,sent}=await newService(t);
  async function sample(text){
    const caseId=randomUUID();
    const {preview}=await call('collect',{caseId,mode:'analysis',question:'QA',text});
    const {turn}=await call('analyze',{caseId,previewId:preview.id,consent:true});
    return {caseId,turnId:turn.id};
  }
  const beforeRef=await sample('before'),afterRef=await sample('after');
  const caseId=afterRef.caseId;
  const {preview}=await call('comparisonPreview',{caseId,beforeRef,afterRef,question:'faster?',continueConversation:true});
  assert.equal(sent.length,2);
  assert.equal(preview.question,'faster?');
  const answer=await call('analyze',{caseId,previewId:preview.id,consent:true});
  assert.equal(answer.ok,true,answer.error);
  assert.equal(sent.length,3);
  assert.equal(sent.at(-1).estimate.scope,'comparison');
  assert.equal(sent.at(-1).estimate.comparison.before,1);
  assert.equal(sent.at(-1).estimate.comparison.after,1);
  assert.equal(answer.turn.costKey,sent.at(-1).estimate.costKey);
  assert.equal(answer.turn.conversation[0].id,afterRef.turnId);
  assert.equal(answer.result.verdict,'inconclusive');
});
