const test = require('node:test');
const assert = require('node:assert/strict');
const { createBoundedLines } = require('../electron/lib/log-bounded-lines.cjs');

test('complete records in one input chunk need no intermediate byte copies', t => {
  const input = Buffer.from('first\n中文\r\n\nlast');
  const concat = t.mock.method(Buffer, 'concat');
  const output = [];
  const lines = createBoundedLines(line => output.push(line));
  lines.push(input); lines.end();
  assert.deepEqual(output, ['first', '中文', '', 'last']);
  assert.equal(concat.mock.callCount(), 0);
});

test('fragmentation at every byte preserves UTF-8 decoding, line numbers and byte limits', () => {
  const input = Buffer.concat([Buffer.from('\n\r\né😀界\r\n'), Buffer.from([0xe2, 0x28, 0xa1, 10]), Buffer.from('12345678901\nxyz\n终\r')]);
  for (let size = 1; size <= input.length; size++) {
    const rows = [];
    const lines = createBoundedLines((line, n) => rows.push([n, line]), 10);
    for (let i = 0; i < input.length; i += size) {
      lines.push(input.subarray(i, i + size));
      assert.ok(lines.stats().pendingBytes <= 10);
    }
    lines.end(); lines.end();
    assert.deepEqual(rows, [[1, ''], [2, ''], [3, 'é😀界'], [4, '�(�'], [6, 'xyz'], [7, '终']]);
    assert.deepEqual(lines.stats(), { lineCount: 7, omittedLines: 1, omittedBytes: 11, maxPendingBytes: 10, pendingBytes: 0 });
  }
});
