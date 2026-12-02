const SIGNATURE = '584248434D44';
const MAX_DATA_BYTES = 247;
const MIN_FRAME_BYTES = 11;
const LENGTH_BASE = 8;
const TCL_SHORT_BASE = 5;
const TCL_SHORT_MAX = 0xfd;
const TCL_CONTROL_OPCODES = new Set([0x0a, 0x0b, 0x0e, 0x0f]);
const byte = /^[0-9A-F]{2}$/i;
const parameter = /^\{[A-Za-z][A-Za-z0-9_]{0,31}\}$/u;
const groupByte = value => Number.isInteger(value) && value >= 1 && value <= 6;
const octet = value => Number.isInteger(value) && value >= 0 && value <= 255;
const finalTclOpcode = value => octet(value) && !TCL_CONTROL_OPCODES.has(value);

function compactHex(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  const words = value.trim().split(/\s+/u);
  if (words.some(word => !word.length || word.length % 2 || /[^0-9a-f]/i.test(word))) return null;
  return words.join('').toUpperCase();
}

export function parseCustomRs232Frame(value) {
  const hex = compactHex(value);
  if (!hex || hex.length < MIN_FRAME_BYTES * 2 || hex.length > (MIN_FRAME_BYTES + MAX_DATA_BYTES) * 2
      || !hex.startsWith('FE') || hex.slice(4, 16) !== SIGNATURE || !hex.endsWith('CF')
      || Number.parseInt(hex.slice(2, 4), 16) !== hex.length / 2 - 3) return null;
  const group = Number.parseInt(hex.slice(16, 18), 16), opcode = Number.parseInt(hex.slice(18, 20), 16);
  if (!groupByte(group)) return null;
  const payloadHex = hex.slice(20, -2);
  const payload = Uint8Array.from(payloadHex.match(/.{2}/g) || [], value => Number.parseInt(value, 16));
  return { group, opcode, hex, payload };
}

function tclCrc(bytes) {
  let crc = 0xffff;
  for (const value of bytes) {
    crc ^= value << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return crc;
}

export function parseCustomTclShortFrame(value) {
  const hex = compactHex(value);
  if (!hex || hex.length < TCL_SHORT_BASE * 2 || hex.length > TCL_SHORT_MAX * 2
      || !(hex.startsWith('AA') || hex.startsWith('AB'))) return null;
  const bytes = Uint8Array.from(hex.match(/.{2}/g), token => Number.parseInt(token, 16));
  if (bytes[1] !== bytes.length || tclCrc(bytes.subarray(0, -2)) !== ((bytes.at(-2) << 8) | bytes.at(-1))) return null;
  return { protocol: 'tcl', header: bytes[0], opcode: bytes[2], hex, payload: bytes.subarray(3, -2) };
}

function tclTemplateIdentity(tokens) {
  if (tokens.length < TCL_SHORT_BASE || tokens.length > TCL_SHORT_MAX) return null;
  const [header, length, opcodeHex] = tokens;
  if (!byte.test(opcodeHex) || !(length === 'LL' || byte.test(length) && Number.parseInt(length, 16) === tokens.length)) return null;
  const data = tokens.slice(3, -2), trailer = tokens.slice(-2);
  const generateCrc = trailer[0] === 'CRC1' && trailer[1] === 'CRC2';
  if ((!generateCrc && !trailer.every(value => byte.test(value))) || data.some(value => !byte.test(value) && !parameter.test(value))) return null;
  const opcode = Number.parseInt(opcodeHex, 16), identity = { protocol: 'tcl', opcode };
  if (data.some(value => parameter.test(value))) return generateCrc ? identity : null;
  const body = [header, tokens.length.toString(16).padStart(2, '0'), opcodeHex, ...data];
  const crc = tclCrc(body.map(value => Number.parseInt(value, 16))).toString(16).padStart(4, '0');
  if (!generateCrc && trailer.join('').toLowerCase() !== crc) return null;
  return { ...identity, hex: (body.join('') + crc).toUpperCase() };
}

export function rs232ReplyTemplateIdentity(template) {
  if (typeof template !== 'string' || template.length > 8192) return null;
  const tokens = template.trim().split(/\s+/u);
  if (tokens[0].toUpperCase() === 'AA') return tclTemplateIdentity(tokens);
  if (tokens.length < MIN_FRAME_BYTES || tokens.length > MIN_FRAME_BYTES + MAX_DATA_BYTES) return null;
  const [header, length, ...rest] = tokens;
  if (header.toUpperCase() !== 'FE' || rest.slice(0, 6).join('').toUpperCase() !== SIGNATURE
      || !rest.slice(0, 8).every(value => byte.test(value)) || rest.at(-1).toUpperCase() !== 'CF'
      || !(length === 'LL' || byte.test(length) && Number.parseInt(length, 16) === tokens.length - 3)) return null;
  const group = Number.parseInt(rest[6], 16), opcode = Number.parseInt(rest[7], 16);
  const data = rest.slice(8, -1);
  if (!groupByte(group) || data.some(value => !byte.test(value) && !parameter.test(value))) return null;
  if (data.some(value => !byte.test(value))) return { group, opcode };
  const size = (LENGTH_BASE + data.length).toString(16).padStart(2, '0');
  return { group, opcode, hex: [header, size, ...rest].join('').toUpperCase() };
}

function ownValues(value) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== 'string' || !descriptors[key].enumerable || !Object.hasOwn(descriptors[key], 'value'))) return null;
  const own = Object.create(null);
  for (const key of keys) own[key] = descriptors[key].value;
  return own;
}

function responseFor(identity, hex, opcode) {
  if (identity.protocol === 'tcl') {
    const frame = parseCustomTclShortFrame(hex);
    return frame && frame.header === 0xab && finalTclOpcode(frame.opcode)
      && (opcode === undefined || frame.opcode === opcode) && frame.hex !== compactHex(identity.hex) ? frame : null;
  }
  const frame = parseCustomRs232Frame(hex);
  return frame && frame.payload.length && frame.group === identity.group && frame.opcode === identity.opcode
    && frame.hex !== compactHex(identity.hex) ? frame : null;
}

export function normalizeCustomReplyRule(value, identity) {
  const tcl = identity?.protocol === 'tcl';
  if (!identity || !octet(identity.opcode) || (!tcl && !groupByte(identity.group))) return null;
  const rule = ownValues(value);
  if (!rule) return null;
  const count = Object.keys(rule).length;
  if (rule.kind === 'exact' && count === 2) {
    const frame = responseFor(identity, rule.expectedHex);
    return frame ? { kind: 'exact', expectedHex: frame.hex } : null;
  }
  if (tcl && !finalTclOpcode(rule.responseOpcode)) return null;
  const response = tcl ? { responseOpcode: rule.responseOpcode } : {};
  if (rule.kind === 'range' && count === (tcl ? 4 : 3) && octet(rule.min) && octet(rule.max) && rule.min <= rule.max) {
    return { kind: 'range', min: rule.min, max: rule.max, ...response };
  }
  if (rule.kind === 'payload' && count === (tcl ? 5 : 4) && Number.isInteger(rule.minBytes) && Number.isInteger(rule.maxBytes)
      && rule.minBytes >= 1 && rule.minBytes <= rule.maxBytes && rule.maxBytes <= (tcl ? TCL_SHORT_MAX - TCL_SHORT_BASE : MAX_DATA_BYTES)
      && (rule.encoding === 'bytes' || rule.encoding === 'ascii')) {
    return { kind: 'payload', minBytes: rule.minBytes, maxBytes: rule.maxBytes, encoding: rule.encoding, ...response };
  }
  return null;
}

export function evaluateCustomReply(value, identity, hex) {
  const rule = normalizeCustomReplyRule(value, identity);
  if (!rule) return { status: 'unverified' };
  const opcode = identity.protocol === 'tcl' && rule.kind === 'exact'
    ? Number.parseInt(rule.expectedHex.slice(4, 6), 16) : rule.responseOpcode;
  const frame = responseFor(identity, hex, opcode);
  if (!frame) return { status: 'unverified' };
  const observed = { actualHex: frame.hex, actualBytes: frame.payload.length };
  if (rule.kind === 'exact') return { status: frame.hex === rule.expectedHex ? 'pass' : 'fail', ...observed };
  if (rule.kind === 'range') {
    if (frame.payload.length !== 1) return { status: 'fail', ...observed };
    const actualValue = frame.payload[0];
    return { status: actualValue >= rule.min && actualValue <= rule.max ? 'pass' : 'fail', ...observed, actualValue };
  }
  const pass = observed.actualBytes >= rule.minBytes && observed.actualBytes <= rule.maxBytes
    && (rule.encoding !== 'ascii' || frame.payload.every(value => value >= 0x20 && value <= 0x7e));
  return { status: pass ? 'pass' : 'fail', ...observed };
}
