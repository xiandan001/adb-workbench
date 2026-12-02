const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHandoffBroker, LIMITS } = require('../electron/lib/ai-analysis-handoff.cjs');
const { runWorkspaceJob, cleanupWorkspaceProcessor } = require('../electron/lib/ai-workspace-processor.cjs');

function fixture(input) {
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const calls = [];
  const broker = createHandoffBroker({ getOwner: () => owner, publish: (...args) => calls.push(args),
    readReference: async () => input, freeze: (args, options) => runWorkspaceJob('freeze', args, options) });
  return { broker, calls };
}
test.after(cleanupWorkspaceProcessor);

test('colored view, SSH, artifact and internal reproduction use a clean redacted copy, leaving raw evidence intact', async () => {
  const raw = '\x1b]0;PRIVATE-OSC-TITLE\x07\x1b[32m正常 中文😀\x1b[0m\tpassword=body-private\r\nnext\x00\x08\x7f';
  const cases = [
    { origin: 'log-marker', payload: input => ({ view: input }) },
    { origin: 'ssh', payload: () => ({ reference: { kind: 'ssh', sessionId: 's1', terminalId: 't1' } }) },
    { origin: 'artifact', payload: () => ({ reference: { kind: 'artifact', artifactId: 'a1', name: 'report.txt' } }) },
    { origin: 'reproduction' },
  ];
  for (const entry of cases) {
    const input = Object.freeze({ origin: entry.origin, title: 'Selected evidence', question: 'Analyze selected evidence', text: raw, deviceId: '' });
    const f = fixture(input);
    try {
      const result = entry.payload ? await f.broker.createFromRenderer(entry.payload(input)) : await f.broker.createInternal(input);
      const frozen = await f.broker.resolveForWorkspace(result.handoffId);
      assert.equal(input.text, raw);
      assert.match(frozen.entries[0].text, /正常 中文😀/);
      assert.match(frozen.entries[0].text, /next/);
      assert.doesNotMatch(frozen.entries[0].text, /body-private|PRIVATE-OSC-TITLE|\x1b|\x00|\x08|\x7f/);
      assert.equal(frozen.provenance.trust, entry.origin === 'log-marker' ? 'renderer-view' : 'server-snapshot');
      if (entry.origin === 'log-marker') assert.equal(frozen.entries[0].targetKey, null);
      assert.equal(f.calls.length, 1);
    } finally { f.broker.cleanup(); }
  }
});

test('cleanup does not bypass the original byte limit, strict metadata, or empty-body rejection', async () => {
  const f = fixture();
  const view = { origin: 'ssh-selection', title: 'Selected evidence', text: 'normal\nbody' };
  try {
    for (const text of ['', ' \t\r\n', '\x1b[32m\x1b[0m\x00\x08', '\x1b]0;only-title\x07']) {
      await assert.rejects(() => f.broker.createFromRenderer({ view: { ...view, text } }), /没有可带入/);
    }
    for (const key of ['title', 'question', 'deviceId']) {
      await assert.rejects(() => f.broker.createFromRenderer({ view: { ...view, [key]: '\x1b[32mmetadata\x1b[0m' } }), /格式无效/);
    }
    await assert.rejects(() => f.broker.createFromRenderer({ view: { ...view, text: '\x1b[0m'.repeat(Math.ceil(LIMITS.sourceBytes / 4)) + 'x' } }), /20 MiB/);
    for (const text of [42, {}, []]) await assert.rejects(() => f.broker.createFromRenderer({ view: { ...view, text } }), /格式无效/);
    assert.equal(f.calls.length, 0);
    const plain = await f.broker.createFromRenderer({ view });
    assert.equal((await f.broker.resolveForWorkspace(plain.handoffId)).entries[0].text, '[L1] normal\n[L2] body');
  } finally { f.broker.cleanup(); }
});

test('basket selection is passed to the authoritative store unchanged', async () => {
  const calls = [], options = { itemIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'] };
  const broker = createHandoffBroker({ basket: { resolve: (...args) => { calls.push(args); return 'selected'; } } });
  assert.equal(await broker.resolveBasket(7, options), 'selected');
  assert.deepEqual(calls, [[7, options]]);
});
