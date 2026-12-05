const test = require('node:test');
const assert = require('node:assert/strict');
const { createRs232RunReviews } = require('../electron/lib/task-rs232-run-review.cjs');

test('state-changing RS232 steps require every individual confirmation on the exact reviewed run', () => {
  const reviews = createRs232RunReviews();
  const request = { ownerId: 4, fingerprint: 'COM4/query-1/2-rounds', stepIds: ['set-volume', 'set-input'] };
  const id = reviews.issue(request);
  for (const patch of [{ id: 'imported-grant' }, { ownerId: 9 }, { fingerprint: 'COM5/query-1/2-rounds' },
    { fingerprint: 'COM4/query-1/5-rounds' }, { stepIds: ['set-volume'] }, { confirmed: ['set-volume'] },
    { confirmed: ['set-volume', 'set-volume'] }, { confirmed: ['set-volume', 'set-input', 'extra'] }]) {
    assert.equal(reviews.consume({ ...request, id, confirmed: [...request.stepIds], ...patch }), false);
  }
  assert.equal(reviews.consume({ ...request, id, confirmed: ['set-input', 'set-volume'] }), true);
  assert.equal(reviews.consume({ ...request, id, confirmed: request.stepIds }), false, 'a second run may not reuse the review');
});

test('expired, navigated-away, and read-only reviews cannot authorize writes', () => {
  let now = 0;
  const reviews = createRs232RunReviews({ now: () => now });
  const request = { ownerId: 4, fingerprint: 'snapshot', stepIds: ['set'] };
  const check = id => reviews.consume({ ...request, id, confirmed: ['set'] });
  assert.equal(reviews.issue({ ...request, stepIds: [] }), '');
  assert.equal(check(''), false);
  const expired = reviews.issue(request); now += 5 * 60 * 1000;
  assert.equal(check(expired), false);
  const navigated = reviews.issue(request); reviews.clearOwner(4);
  assert.equal(check(navigated), false);
});
