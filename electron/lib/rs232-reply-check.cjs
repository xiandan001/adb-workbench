const { commands, format } = require('./rs232-protocol-catalog.json');
const { parseCustomRs232Frame, parseCustomTclShortFrame, normalizeCustomReplyRule } = require('./rs232-custom-reply-rule.mjs');
const { crcMatches } = require('./serial-response-framer.cjs');

const signature = [0x58, 0x42, 0x48, 0x43, 0x4d, 0x44];
const requestPattern = /^FE08584248434D44(01|02)([0-9A-F]{2})CF$/;
const replyPattern = /^FE([0-9A-F]{2})584248434D44(01|02)([0-9A-F]{2})([0-9A-F]+)CF$/;
const ranges = new Map([
  ['lango-005', [0, 2]], ['lango-015', [0, 2]], ['lango-040', [0, 1]], ['lango-043', [0, 100]],
  ['lango-047', [0, 3]], ['lango-049', [0, 100]], ['lango-051', [0, 100]], ['lango-057', [0, 100]],
  ...['059', '060', '064', '067', '069', '071', '082', '083', '085', '090', '094', '096'].map(id => [`lango-${id}`, [0, 1]]),
  ['lango-073', [0, 2]], ['lango-098', [1, 4]],
]);
const fixedDataWidths = new Map([['XX', 1], ['WW HH', 2], ['XX YY ZZ', 3], ['X1 X2 X3 X4 X5 X6', 6]]);
const rules = new Map(), checkedKeys = new Set();
const compact = text => typeof text === 'string' ? text.replaceAll(' ', '').toUpperCase() : '';
const key = (group, opcode) => group * 256 + opcode;

function queryCheck(item, opcodeHex) {
  // 02 21 names two conflicting operations in the source. 02 1B has a
  // malformed request definition and is not an ordinary parameterless query.
  if (opcodeHex === '21' || opcodeHex === '1B') return null;
  if (typeof item.sourceResponse !== 'string') return null;
  const [start, length, ...tokens] = item.sourceResponse.trim().toUpperCase().split(/\s+/u);
  if (start !== 'FE' || tokens.slice(0, 8).join('') !== '584248434D4402' + opcodeHex || tokens.at(-1) !== 'CF') return null;
  const fields = tokens.slice(8, -1).join(' ');
  if (length === 'LL' && (fields === 'X1 X2 ... XN' || fields === 'XX0 XX1 ... XXN') && /\bASCII\b/i.test(item.note)) {
    return { kind: 'payload', minBytes: 1, maxBytes: format.maxDataBytes, encoding: 'ascii' };
  }
  const count = fixedDataWidths.get(fields);
  if (!count || !/^[0-9A-F]{2}$/.test(length)) return null;
  // Timer data has three defined fields and the observed packets use 0B.
  // Do not extend this one catalog-length correction to other definitions.
  if (parseInt(length, 16) !== format.lengthBase + count && !(item.id === 'lango-099' && count === 3 && length === '0A')) return null;
  const range = ranges.get(item.id);
  return count === 1 && range ? { kind: 'range', min: range[0], max: range[1] }
    : { kind: 'payload', minBytes: count, maxBytes: count, encoding: 'bytes' };
}

for (const item of commands) {
  if (!item.builtin || item.referenceOnly || item.needsReview || item.parameters.length || item.template !== item.sourceControl) continue;
  const requestHex = compact(item.sourceControl), parsed = requestPattern.exec(requestHex);
  if (!parsed) continue;
  const [, groupHex, opcodeHex] = parsed;
  const group = parseInt(groupHex, 16), opcode = parseInt(opcodeHex, 16);
  const replyPrefix = 'FE09584248434D44' + groupHex + opcodeHex;
  const responseHex = compact(item.sourceResponse);
  let check;
  if (group === 1 && item.note === '—' && responseHex === replyPrefix + '01CF') {
    check = { kind: 'exact', expectedHex: responseHex };
  } else if (group === 2) check = queryCheck(item, opcodeHex);
  if (!check) continue;
  rules.set(item.id, Object.freeze({ requestHex, group, opcode, check: Object.freeze(check) }));
  checkedKeys.add(key(group, opcode));
}

function resolveRs232ReplyCheck(protocolCommandId, bytes) {
  const rule = rules.get(protocolCommandId);
  if (!rule || !(bytes instanceof Uint8Array) || bytes.length * 2 !== rule.requestHex.length
    || Buffer.from(bytes).toString('hex').toUpperCase() !== rule.requestHex) return null;
  return rule;
}

function resolveCustomRs232ReplyCheck(value, bytes) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || !(bytes instanceof Uint8Array) || bytes.length > 11 + format.maxDataBytes) return null;
  const fields = Object.getOwnPropertyDescriptors(value);
  const keys = ['commandId', 'commandName', 'rule'];
  if (Reflect.ownKeys(fields).length !== keys.length || keys.some(key => !fields[key]?.enumerable || !Object.hasOwn(fields[key], 'value'))) return null;
  const commandId = fields.commandId.value, commandName = fields.commandName.value;
  if (typeof commandId !== 'string' || commandId.length !== 43 || !/^custom-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(commandId)
    || typeof commandName !== 'string' || commandName.length > 80 || !commandName.trim() || /[\x00-\x1f\x7f]/.test(commandName)) return null;
  const wireHex = Buffer.from(bytes).toString('hex');
  const frame = bytes[0] === 0xaa ? parseCustomTclShortFrame(wireHex) : parseCustomRs232Frame(wireHex);
  if (!frame) return null;
  const { group, opcode, hex, protocol } = frame;
  const identity = protocol === 'tcl' ? { protocol, opcode, hex } : { group, opcode, hex };
  const check = normalizeCustomReplyRule(fields.rule.value, identity);
  return check ? { commandId, commandName: commandName.trim(), identity, check } : null;
}

function parseRs232Reply(entry) {
  if (entry.direction !== 'RX' || entry.kind !== 'frame' || entry.protocol !== 'xbh' || typeof entry.hex !== 'string'
    || entry.hex.length < 24 || entry.hex.length > (11 + format.maxDataBytes) * 2 || entry.hex.length % 2 !== 0) return null;
  const hex = entry.hex.toUpperCase(), parsed = replyPattern.exec(hex);
  if (!parsed) return null;
  const [, lengthHex, groupHex, opcodeHex, dataHex] = parsed;
  if (parseInt(lengthHex, 16) !== format.lengthBase + dataHex.length / 2 || (groupHex === '01' && dataHex.length !== 2)) return null;
  const group = parseInt(groupHex, 16), opcode = parseInt(opcodeHex, 16);
  return checkedKeys.has(key(group, opcode)) ? { group, opcode, payload: Buffer.from(dataHex, 'hex'), hex } : null;
}

function parseCustomRs232Reply(entry, allowEmpty = false) {
  if (entry.direction !== 'RX' || entry.kind !== 'frame' || entry.protocol !== 'xbh') return null;
  const frame = parseCustomRs232Frame(entry.hex);
  return frame && (allowEmpty || frame.payload.length) ? frame : null;
}

function xbhLengthAt(bytes, start) {
  const length = bytes[start + 1] + 3;
  return bytes[start] === 0xfe && start + 11 <= bytes.length && length >= 11 && start + length <= bytes.length
    && bytes[start + length - 1] === 0xcf && signature.every((byte, index) => bytes[start + 2 + index] === byte) ? length : 0;
}

// A raw write can contain several requests; bytes inside a complete XBH frame
// must not be mistaken for a standalone TCL request that could return an ACK.
function includesUncheckedTclRequest(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.includes(0xaa)) return false;
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let start = 0; start + 5 <= input.length;) {
    const xbhLength = xbhLengthAt(input, start);
    const tclLength = input[start + 1];
    if (input[start] === 0xaa && tclLength >= 5 && tclLength < 0xfe && start + tclLength <= input.length
        && crcMatches(input, start, tclLength)) return true;
    start += xbhLength || 1;
  }
  return false;
}

// An unchecked write containing a valid checked opcode can still schedule a
// reply. It must not be mistaken for a future or currently waiting checked send.
function checkedRequestsIn(bytes, includeCustom = false) {
  const found = new Set();
  if (!(bytes instanceof Uint8Array)) return found;
  for (let start = bytes.indexOf(0xfe); start !== -1 && start + 11 <= bytes.length; start = bytes.indexOf(0xfe, start + 1)) {
    const group = bytes[start + 8], code = key(group, bytes[start + 9]);
    if (includeCustom ? group < 1 || group > 6 : !checkedKeys.has(code)) continue;
    const length = xbhLengthAt(bytes, start);
    if (!length) continue;
    found.add(code);
    if (includeCustom) start += length - 1; // Header-like bytes inside data are not another written frame.
  }
  return found;
}

module.exports = { resolveRs232ReplyCheck, resolveCustomRs232ReplyCheck, parseRs232Reply, parseCustomRs232Reply, checkedRequestsIn, includesUncheckedTclRequest, rs232ReplyKey: key };
