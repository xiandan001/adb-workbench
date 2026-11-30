const { createSerialTransactions } = require('./serial-transactions.cjs');
const { splitSerialResponses } = require('./serial-response-framer.cjs');

const EMPTY = Buffer.alloc(0);
const UNRECOGNIZED_TCL = Buffer.of(0xaa);
const MAX_CARRY = 16 * 1024;

function createIpControlTransactions({ sessionId, mode, timing }) {
  const transactions = createSerialTransactions(timing);
  let scope = mode === 'tcp-server' ? '' : sessionId;
  let carry = EMPTY, origins = [], streamEnd = 0;

  function resetStream() { carry = EMPTY; origins = []; streamEnd = 0; }

  function setPeer(next) {
    if (scope === next) return;
    if (scope) transactions.endSession(scope);
    scope = next;
    resetStream();
  }

  function begin(bytes, cursor, time) {
    if (!scope) return null;
    // Only TCL is associated here. An unknown send may still make a pending
    // generic TCL response ambiguous, including writes with embedded TCL bytes.
    const request = bytes[0] === 0xaa ? bytes : bytes.includes(0xaa) ? UNRECOGNIZED_TCL : EMPTY;
    return transactions.begin({ sessionId: scope, bytes: request, cursor, time });
  }

  function receiveSegment(segment, recordId) {
    if (segment.kind !== 'frame' || segment.protocol === 'xbh') return;
    transactions.receive({ direction: 'RX', kind: 'frame', protocol: segment.protocol,
      hex: segment.bytes.toString('hex'), id: recordId, _order: recordId, sessionId: scope });
  }

  function processRow(row) {
    if (!scope || !row.data.length || (mode === 'tcp-server' && row.peer?.peerId !== scope)) return;
    if (mode === 'udp') {
      for (const segment of splitSerialResponses(row.data, { final: true })) receiveSegment(segment, row.id);
      return;
    }
    let offset = streamEnd - carry.length, origin = 0;
    const bytes = carry.length ? Buffer.concat([carry, row.data]) : row.data;
    streamEnd += row.data.length;
    origins.push({ end: streamEnd, id: row.id });
    carry = EMPTY;
    for (const segment of splitSerialResponses(bytes)) {
      while (origins[origin].end <= offset) origin++;
      if (segment.kind === 'pending' && segment.bytes.length < MAX_CARRY) carry = segment.bytes;
      else receiveSegment(segment, origins[origin].id);
      offset += segment.bytes.length;
    }
    if (!carry.length) resetStream();
    else if (origin) origins = origins.slice(origin);
  }

  function quarantine() {
    if (scope) transactions.begin({ sessionId: scope, bytes: UNRECOGNIZED_TCL, cursor: 1 });
  }

  function receive(row) {
    try { processRow(row); }
    catch { resetStream(); quarantine(); } // Optional identification must not interrupt raw transport.
  }

  return {
    begin, receive, setPeer, quarantine,
    written: transactions.written,
    snapshot: () => transactions.snapshot().map(row => ({ ...row, sessionId })),
    clear: () => { transactions.clear(); resetStream(); },
    end: () => setPeer(''),
    dispose: transactions.dispose
  };
}

module.exports = { createIpControlTransactions };
