const test = require('node:test');
const assert = require('node:assert/strict');
const { freezeRunReview } = require('../electron/lib/task-agent-review-projection.cjs');

const row = { targetIndex: 0, round: 42, stepId: 'read-volume', medium: 'ip-control', role: 'readback', caseIndex: 1,
  commandId: 'lango-043', title: 'Read volume', status: 'fail', format: 'byte', expected: '10', actual: '9',
  requestedHex: 'FE01', tx: 'FE01', ack: null, rx: 'FE09', rule: {kind:'range', min:0, max:100} };
const run = () => ({ id: 'task-123-aa', status:'failed', mode:'stress', plannedRounds:60, summary:{passed:false,totalRounds:42,failedRounds:1, successRounds:41},
  targets:[{targetIndex:0,label:'PRIVATE_DEVICE'}], failures:[{targetIndex:0,round:42,stepId:'read-volume',status:'failed',reason:'secret=privateValue'}], transactions:[row] });
test('navigate from a failed round to its recorded verdict and frame; absent data stays absent', () => {
  const x = freezeRunReview(run()), g = x.forScopes(['protocol','frames']);
  const result = g.review({offset:0,limit:10});
  const detail = g.transaction(result.failures[0].transactionRefs[0]);
  assert.equal(detail.expected,'10'); assert.equal(detail.actual,'9'); assert.equal(detail.rx,'FE09');
  assert.equal(g.evidence(detail.evidenceRef).round,42);
  assert.equal(g.evidence(detail.evidenceRef).ack,null);
  assert.deepEqual(x.locate(detail.evidenceRef),g.evidence(detail.evidenceRef));
  assert.equal(result.summary.totalRounds,42);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_DEVICE'));
  assert.ok(!JSON.stringify(result).includes('privateValue'));
  assert.equal(g.transaction('lango-043'),null);
});
test('scope, archive identity and missing evidence cannot be bypassed by guessing a reference', () => {
  const a = run(); a.transactions = [{...row,format:'ascii',expected:'confidential',actual:'privateValue',status:'acknowledged',rx:null}];
  a.transactions[0].title = 'embedded privateValue'; a.failures[0].label = 'privateValue';
  a.summary.reason = 'readback stopped at privateValue';
  const frozen = freezeRunReview(a), listed = frozen.preview.transactions[0];
  assert.equal(frozen.forScopes([]).transaction(listed.transactionRef),null);
  const safe = frozen.forScopes(['protocol']).evidence(listed.evidenceRef);
  assert.equal(safe.status,'acknowledged'); assert.equal(safe.rx,null); assert.equal(safe.actual,null);
  assert.ok(!JSON.stringify(safe).includes('confidential')); assert.ok(!JSON.stringify(safe).includes('FE01'));
  for (const scope of [[],['protocol']]) assert.ok(!JSON.stringify(frozen.forScopes(scope).review({})).includes('privateValue'));
  assert.equal(frozen.locate(listed.evidenceRef).rx,null);
  assert.deepEqual(frozen.locate(listed.evidenceRef).missing.includes('rx'),true);
  a.id='task-124-bb'; assert.equal(freezeRunReview(a).locate(listed.evidenceRef),null);
  const old = run(); old.transactions = []; const previous = freezeRunReview(old).forScopes(['protocol']).review({});
  assert.deepEqual(previous.failures[0].transactionRefs,[]); assert.equal(previous.transactionCount,0);
});
