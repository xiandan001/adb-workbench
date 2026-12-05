const single = require('./task-rs232-single.json');
const { commands } = require('./rs232-protocol-catalog.json');
const { parseCustomRs232Frame } = require('./rs232-custom-reply-rule.mjs');
const { crcMatches } = require('./serial-response-framer.cjs');
const { tclRequestContract } = require('./serial-tcl-transactions.cjs');

const TCL_EXTENDED_CAP = 16 * 1024;
const MAX_SERIAL_TX_BYTES = 64 * 1024;
const xbhCommands = new Map(commands.map(command => [command.id, command]));
const octet = /^[\da-f]{2}$/i;

function compactHex(value, limit) {
  if (typeof value !== 'string' || value.length > limit * 3) return null;
  const words = value.trim().split(/\s+/u);
  if (words.some(word => !word || word.length % 2 || !/^[\da-f]+$/i.test(word))) return null;
  const hex = words.join('').toUpperCase();
  return hex.length <= 2 * limit ? hex : null;
}

function matchesCatalogueXbhRequest(id, frame) {
  const command = xbhCommands.get(id);
  if (!command || command.referenceOnly || command.needsReview) return false;
  const tokens = command.template.split(/\s+/u), bytes = Buffer.from(frame.hex, 'hex');
  if (tokens.length !== bytes.length) return false;
  const parameters = new Map(command.parameters.map(parameter => [parameter.key, parameter]));
  return tokens.every((token, index) => {
    if (octet.test(token)) return bytes[index] === parseInt(token, 16);
    const parameter = parameters.get(/^\{(\w+)\}$/u.exec(token)?.[1]);
    return parameter?.type === 'byte' && bytes[index] >= parameter.min && bytes[index] <= parameter.max &&
      (!parameter.options || parameter.options.some(option => option.value === bytes[index]));
  });
}

// These entries are direction- or definition-ambiguous. The software accepts a
// user-verified whole frame within the documented identity, not guessed bytes.
const reviewedXbhRequest = {
  'lango-009': { '0221': [0] },
  'lango-031': { '0501': [0] },
  'lango-032': { '0502': [0] },
  'lango-045': { '0221': [0], '0119': [0] },
  'lango-080': { '0421': [2] },
  'lango-092': { '0316': [0], '0216': [0] },
  'lango-102': { '0308': [0] },
  'lango-105': { '021B': [0, 1] },
  // The microphone report's note describes these as host start/stop, but the
  // source lists them as references and disagrees about the start parameter.
  'lango-report-3': { '05A0': [0, 1] },
  'lango-report-4': { '05A1': [0] },
};

function matchesReviewedGammaFrame(hex) {
  const bytes = Buffer.from(hex, 'hex');
  return bytes.length >= 264 && bytes.length <= TCL_EXTENDED_CAP && bytes[0] === 0xaa && bytes[1] === 0xfe &&
    bytes.readUInt16BE(2) === bytes.length && bytes[4] === 0xe9 && bytes[5] === 0x02 && crcMatches(bytes, 0, bytes.length);
}

function validateSingleFrame(id, input, { reviewed = false } = {}) {
  const mode = typeof id === 'string' && Object.hasOwn(single, id) && single[id];
  if (!mode || mode.kind === 'receive' || mode.kind === 'review' && reviewed !== true) return null;
  const hex = compactHex(input, id === 'tcl-044' ? TCL_EXTENDED_CAP : 258);
  if (!hex) return null;
  if (id === 'tcl-044') return matchesReviewedGammaFrame(hex) ? hex : null;
  if (mode.kind === 'receipt') return tclRequestContract(Buffer.from(hex, 'hex'))?.commandId === id ? hex : null;
  const frame = parseCustomRs232Frame(hex);
  if (!frame) return null;
  const valid = mode.kind === 'review'
    ? reviewedXbhRequest[id]?.[hex.slice(16, 20)]?.includes(frame.payload.length)
    : matchesCatalogueXbhRequest(id, frame);
  return valid ? hex : null;
}

function matchesSingleReport(id, input) {
  if (typeof id !== 'string' || !Object.hasOwn(single, id) || single[id].kind !== 'receive') return false;
  const frame = parseCustomRs232Frame(input);
  if (!frame) return false;
  const { group, opcode, payload } = frame;
  if (id === 'lango-report-1') return group === 5 && opcode === 1 && payload.length === 1 && payload[0] >= 1 && payload[0] <= 4;
  if (id === 'lango-report-2') return group === 5 && opcode === 2 && payload.length === 1 && payload[0] === 1;
  return group === 4 && opcode === 1 && /^[+-]?\d+(?:\.\d+)? [+-]?\d+(?:\.\d+)?$/.test(Buffer.from(payload).toString('latin1'));
}

// A host response carrying 05 01/02, or an echoed 04 01, can match a report.
// Track such writes for the entire port session, even when TX combined frames.
function singleReportConflictsTx(id, input) {
  const key = id === 'lango-report-1' ? '0501' : id === 'lango-report-2' ? '0502' : id === 'lango-107' ? '0401' : '';
  const hex = key && compactHex(input, MAX_SERIAL_TX_BYTES);
  if (!hex) return false;
  for (let start = 0; start + 22 <= hex.length; start += 2) {
    if (hex.slice(start, start + 2) !== 'FE' || hex.slice(start + 4, start + 20) !== `584248434D44${key}`) continue;
    const length = parseInt(hex.slice(start + 2, start + 4), 16) + 3;
    if (length >= 11 && start + length * 2 <= hex.length && parseCustomRs232Frame(hex.slice(start, start + length * 2))) return true;
  }
  return false;
}

module.exports = { validateSingleFrame, matchesSingleReport, singleReportConflictsTx };
