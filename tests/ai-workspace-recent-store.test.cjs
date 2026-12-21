const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createAsyncReportStore } = require('../electron/lib/ai-workspace-store-async.cjs');
const { createWorkspaceProcessor, createWorkerReportStore } = require('../electron/lib/ai-workspace-processor.cjs');
const { freezeEntry } = require('../electron/lib/ai-workspace-evidence.cjs');
const { conversationMessage } = require('../electron/lib/ai-workspace-history.cjs');

async function fixture(t) {
  const base = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(base, 'awb-recent-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), base);
    assert.ok(path.basename(directory).startsWith('awb-recent-'));
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  return directory;
}

function turn(question = 'Review synthetic samples', binding) {
  const entry = freezeEntry({ kind: 'text', label: 'Fixture', text: 'detail' }, 0, 1000);
  if (binding) {
    const manifest = { scope: 'workspace-batches', lines: 1, bytes: 10, parts: 1, sha256: 'd'.repeat(64) };
    Object.assign(entry, {
      provenance: { origin: 'workspace-batches', trust: 'server-snapshot', binding },
      lineCount: 2, retainedLineCount: 2, originalLineNumbers: undefined,
      text: '[L1] ' + JSON.stringify(manifest) + '\n[L2] L1..L1 original=1..1',
    });
  }
  return { id: randomUUID(), kind: 'followup', createdAt: new Date().toISOString(),
    preview: { id: randomUUID(), question, entries: [entry] },
    result: { summary: 'Review complete', findings: [], hypotheses: [], nextSteps: [], limitations: [] },
    conversation: [{ id: randomUUID(), createdAt: new Date(1000).toISOString(), question: 'Earlier', summary: 'Earlier summary', nextSteps: [] }] };
}

function answer(parent, question = 'Same first question') {
  const result = turn(question);
  result.kind = parent ? 'followup' : 'analysis';
  result.conversationId = parent?.conversationId || result.id;
  result.result.summary = 'Answer: ' + question;
  result.conversation = [];
  if (parent) {
    result.parentTurnId = parent.turnId || parent.id;
    result.conversation = [...parent.conversation, conversationMessage(parent)];
  }
  return result;
}

test('popup searches recent and explicitly named reports via the worker, without matching raw evidence', async t => {
  const root=await fixture(t);
  const directory=path.join(root,'ai-workspace-reports');
  const manual=createAsyncReportStore({directory});
  const recent=createAsyncReportStore({directory:path.join(directory,'recent'),recent:true});
  const first=answer(null,'首次提问');
  const next=answer(first,'后续提问');
  next.result.summary='独立回复';
  const saved=await manual.save(next,'手工标题');
  const thread=await recent.save(next,'');
  const handlers={};
  const owner={mainFrame:{}},event={sender:owner,senderFrame:owner.mainFrame};
  require('../electron/lib/workbench-find.cjs').register({handle:(name,fn)=>{handlers[name]=fn;}},
    {getMainWindow:()=>({isDestroyed:()=>false,webContents:owner})},root);
  t.after(()=>require('../electron/lib/ai-workspace-processor.cjs').cleanupWorkspaceProcessor());
  const query=(text,id=thread.id,caller=event)=>handlers['desktop:history-search'](caller,{id,recent:id!==saved.id,query:text,start:0});
  assert.equal(await query('首次',thread.id,{...event,senderFrame:{}}),null);
  assert.equal(await query('其他','../escape'),null);
  const initial=await query('首');
  assert.deepEqual(initial.hits.map(item=>[item.turnId,item.field]),[[first.id,'question'],[first.id,'summary']]);
  assert.equal((await query('独立')).hits[0].turnId,next.id);
  assert.equal((await query('后续')).hits[0].number,2);
  assert.equal((await query('手工',saved.id)).hits[0].field,'title');
  assert.equal((await query('detail')).hits.length,0);
});

test('message search covers folded findings, legacy rows and all pages, not just the first 24 results',async()=>{
  const {findMessages}=await import('../electron/lib/ai-message-search.mjs');
  const report=turn('Last');
  report.result.findings=[{title:'Details',detail:'Critical IO Error'}];
  report.result.verificationChecks=[{title:'Review',expectedObservation:'Read 128 bytes'}];
  report.conversation[0].nextSteps=['older followup'];
  assert.equal(findMessages(report,'io ERROR').hits[0].field,'findings');
  assert.equal(findMessages(report,'128').hits[0].field,'verification');
  assert.equal(findMessages(report,'older').hits[0].field,'steps');
  report.conversation=Array.from({length:125},(_,i)=>({id:String(i),question:'question '+i,summary:'MATCH '+i}));
  const page=findMessages(report,'match');
  const next=findMessages(report,'match',page.next);
  assert.equal(page.hits.length+next.hits.length,125);
  assert.equal(new Set([...page.hits,...next.hits].map(hit=>hit.turnId)).size,125);
  assert.equal(next.hits.at(-1).number,125);
});

test('one conversation retains its id, complete answers and order across restarts, retries and branches', async t => {
  const directory = await fixture(t);
  const store = createAsyncReportStore({ directory, recent: true });
  const root = answer(), first = await store.save(root, ''), second = await store.save(answer(), '');
  let latest = root;
  for (let i = 2; i <= 10; i++) {
    latest = answer(latest, 'Q' + i);
    const item = await store.save(latest, '');
    assert.equal(item.id, first.id);
    assert.equal(item.turnCount, i);
    assert.equal(item.conversationId, root.id);
    assert.equal(item.question, root.preview.question);
  }
  const fresh = createAsyncReportStore({ directory, recent: true });
  assert.deepEqual((await fresh.list()).map(item => item.id), [first.id, second.id]);
  const loaded = await fresh.load(first.id);
  assert.equal(loaded.conversation.length, 9);
  assert.equal(loaded.conversation[0].result.summary, root.result.summary);
  assert.equal(loaded.conversation[8].question, 'Q9');
  const next = answer(loaded, 'reopened');
  const item = await fresh.save(next, '');
  assert.equal(item.turnCount, 11);
  assert.equal(item.id, first.id);
  assert.deepEqual(await fresh.save(latest, ''), item, 'an old retry cannot create a second conversation');
  const fork = answer(root, 'branch');
  const branch = await fresh.save(fork, '');
  assert.notEqual(branch.id, first.id);
  assert.equal(branch.conversationId, fork.id);
  assert.equal((await fresh.load(first.id)).preview.question, 'reopened');
  assert.equal((await fresh.load(branch.id)).preview.question, 'branch');
  assert.equal((await fs.readdir(directory)).length, 4, 'one file per conversation plus the index');
  await fresh.delete(first.id);
  assert.deepEqual((await fresh.list()).map(row => row.id), [branch.id, second.id]);
  assert.equal((await fs.readdir(directory)).length, 3);
});

test('a failed replacement leaves the last complete turn readable', async t => {
  const directory = await fixture(t);
  const store = createAsyncReportStore({ directory, recent: true });
  const root = answer(), first = await store.save(root, '');
  const broken = createAsyncReportStore({ directory, recent: true, io: {
    ...fs, rename: async (source, target) => {
      if (target === path.join(directory, 'index.json')) throw Object.assign(Error('fixture'), { code: 'ENOSPC' });
      return fs.rename(source, target);
    },
  } });
  await assert.rejects(broken.save(answer(root, 'failed'), ''), { code: 'ENOSPC' });
  assert.deepEqual(await store.list(), [first]);
  assert.equal((await store.load(first.id)).turnId, root.id);
  assert.equal((await fs.readdir(directory)).length, 2);
});

async function writeLegacy(directory, turns) {
  const items = [];
  for (const value of turns) {
    const id = randomUUID(), turnId = value.id, name = value.preview.question;
    const report = { ...value, id, turnId, name,
      conversation: value.conversation.slice(-5).map(({ id, createdAt, question, summary, nextSteps }) =>
        ({ id, createdAt, question, summary, nextSteps })) };
    delete report.conversationId;
    delete report.parentTurnId;
    const body = JSON.stringify(report);
    await fs.writeFile(path.join(directory, id + '.json'), body);
    items.unshift({ id, turnId, name, question: name, createdAt: report.createdAt, kind: report.kind,
      bindings: [], bytes: Buffer.byteLength(body) });
  }
  await fs.writeFile(path.join(directory, 'index.json'), JSON.stringify({ version: 1, items }));
  return items;
}

test('legacy overlapping five-turn windows merge once, with full results; ambiguous or distinct evidence remains separate', async t => {
  const directory = await fixture(t);
  const chain = [answer()];
  for (let i = 2; i <= 10; i++) chain.push(answer(chain.at(-1), 'Q' + i));
  const independent = answer(), branch = answer(), other = answer(), replaced = answer(other, 'replaced');
  replaced.preview.entries[0].text = '[L1] other evidence';
  const rows = await writeLegacy(directory, [...chain, independent, branch, answer(branch, 'A'), answer(branch, 'B'),
    other, replaced, answer(answer(), 'missing parent')]);
  const broken = createAsyncReportStore({ directory, recent: true, io: {
    ...fs, rename: async (source, target) => {
      if (target === path.join(directory, 'index.json')) throw Object.assign(Error('fixture'), { code: 'ENOSPC' });
      return fs.rename(source, target);
    },
  } });
  assert.equal((await broken.list()).length, rows.length);
  assert.equal((await fs.readdir(directory)).length, rows.length + 1);
  const store = createAsyncReportStore({ directory, recent: true });
  const list = await store.list();
  assert.equal(list.length, rows.length - 9);
  const merged = list.find(item => item.conversationId === chain[0].id);
  assert.equal(merged.turnCount, 10);
  assert.equal(merged.question, chain[0].preview.question);
  assert.equal(merged.turnId, chain.at(-1).id);
  const report = await store.load(merged.id);
  assert.deepEqual(report.conversation.map(msg => msg.id), chain.slice(0, -1).map(turn => turn.id));
  assert.ok(report.conversation.every(msg => msg.result.summary === msg.summary));
  assert.equal((await store.load(list.find(row => row.turnId === replaced.id).id)).preview.entries[0].text, '[L1] other evidence');
  assert.equal((await fs.readdir(directory)).length, list.length + 1);
  assert.deepEqual(await store.list(), list);
  const next = await store.save(answer(report, 'Q11'), '');
  assert.equal(next.id, merged.id);
  assert.equal(next.turnCount, 11);
});

test('50 recent turns survive a worker restart, deduplicate, overflow atomically, and stay separate from manual reports', async t => {
  const directory = await fixture(t), recent = path.join(directory, 'recent');
  let worker = createWorkspaceProcessor();
  t.after(() => worker.dispose());
  const open = () => createWorkerReportStore({ directory: recent, recent: true, processor: worker.run });
  const history = createWorkerReportStore({ directory, processor: worker.run });
  const store = open();
  const first = turn('一'.repeat(4000), 'a'.repeat(64));
  const manual = await history.save(first, 'Keep me');
  const earliest = await store.save(first, '');
  const extra = Array.from({ length: 49 }, (_, i) => turn(String(i).padStart(2, '0') + '测'.repeat(3998)));
  for (const item of extra) await store.save(item, '');
  assert.deepEqual(await store.save(first, ''), earliest);
  await worker.dispose();
  worker = createWorkspaceProcessor();
  const restored = open();
  const list = await restored.list();
  assert.equal(list.length, 50);
  assert.deepEqual(list.at(-1), earliest);
  assert.deepEqual(list.map(x => x.turnId), [...extra].reverse().map(x => x.id).concat(first.id));
  assert.ok(list.every(x => x.recent && x.question.length <= 160 && !x.preview && !x.bindings && !x.conversation));
  const report = await restored.load(earliest.id);
  assert.equal(report.recent, true);
  assert.deepEqual(report.conversation, first.conversation);
  assert.equal(report.preview.question, first.preview.question);
  assert.deepEqual(await restored.retainedBindings(), ['a'.repeat(64)]);
  const newest = await restored.save(turn('new', 'b'.repeat(64)), '');
  assert.deepEqual(newest.retiredBindings, ['a'.repeat(64)]);
  assert.deepEqual(await restored.retainedBindings(), ['b'.repeat(64)]);
  assert.equal((await restored.list()).length, 50);
  await assert.rejects(restored.load(earliest.id), { code: 'AI_REPORT' });
  await assert.rejects(fs.stat(path.join(recent, earliest.id + '.json')), { code: 'ENOENT' });
  const keep = createWorkerReportStore({ directory, processor: worker.run });
  assert.equal((await keep.load(manual.id)).name, 'Keep me');
  assert.deepEqual(await keep.retainedBindings(), ['a'.repeat(64)]);
  assert.deepEqual((await restored.delete(newest.id)).retiredBindings, ['b'.repeat(64)]);
  assert.equal((await open().list()).length, 49);
});

test('failing to publish the 51st recent snapshot preserves the entire original index and every report', async t => {
  const directory = await fixture(t);
  const store = createAsyncReportStore({ directory, recent: true });
  for (let i = 0; i < 50; i++) await store.save(turn('turn ' + i), '');
  const originals = await store.list();
  const broken = createAsyncReportStore({ directory, recent: true, io: {
    ...fs, rename: async (source, target) => {
      if (target === path.join(directory, 'index.json')) throw Object.assign(Error('fixture'), { code: 'ENOSPC' });
      return fs.rename(source, target);
    },
  } });
  await assert.rejects(broken.save(turn(), ''), { code: 'ENOSPC' });
  assert.deepEqual(await store.list(), originals);
  assert.equal((await fs.readdir(directory)).length, 51);
  assert.equal((await store.load(originals.at(-1).id)).preview.question, 'turn 0');
});

test('material identities are validated, hidden from public metadata and preserved in a casebook copy', async t => {
  const directory = await fixture(t), binding = 'f'.repeat(64);
  const store = createAsyncReportStore({ directory, recent: true });
  const cases = createAsyncReportStore({ directory: path.join(directory, 'cases'), casebook: true });
  const auto = await store.save(turn('copied', binding), '');
  const report = await store.load(auto.id);
  const item = await cases.save(report, 'protected', {
    status: 'unverified', tags: [], rootCause: '', solution: '', verification: '', packageName: '', version: '',
  });
  assert.equal((await cases.load(item.id)).recent, undefined);
  assert.deepEqual(await cases.retainedBindings(), [binding]);
  assert.ok(!JSON.stringify(await cases.list()).includes(binding));
  const indexPath = path.join(directory, 'index.json');
  const data = JSON.parse(await fs.readFile(indexPath));
  data.items[0].untrusted = 'never send';
  await fs.writeFile(indexPath, JSON.stringify(data));
  assert.deepEqual(await store.list(), [auto]);
  data.items[0].bindings = ['../untrusted'];
  await fs.writeFile(indexPath, JSON.stringify(data));
  await assert.rejects(store.retainedBindings(), { code: 'AI_REPORT' });
});
