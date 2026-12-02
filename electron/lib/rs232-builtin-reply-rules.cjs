const { commands } = require('./rs232-protocol-catalog.json');
const xbhRules = require('./rs232-xbh-reply-rules.json');
const tclRules = require('./rs232-tcl-reply-rules.json');
const { parseCustomRs232Frame } = require('./rs232-custom-reply-rule.mjs');

const byId = new Map(commands.map(command => [command.id, command]));
const byteHex = value => value.toString(16).toUpperCase().padStart(2, '0');
const hex = bytes => Buffer.from(bytes).toString('hex').toUpperCase();

// Bind only the built-in template to the bytes actually accepted for writing.
function bindParameters(command, data, tokens) {
  const parameters = new Map(command.parameters.map(parameter => [parameter.key, parameter]));
  const bound = new Map();
  let offset = 0;
  for (const [index, token] of tokens.entries()) {
    const name = /^\{(\w+)\}$/.exec(token)?.[1];
    const parameter = parameters.get(name);
    if (parameter?.type === 'ascii' || parameter?.type === 'hex') {
      const end = data.length - (tokens.length - 1 - index);
      if (tokens.slice(index + 1).some(word => !/^[0-9A-F]{2}$/.test(word)) || end < offset) return null;
      const value = data.subarray(offset, end);
      if (value.length < (parameter.minBytes ?? 1) || value.length > parameter.maxBytes ||
          (parameter.type === 'ascii' && value.some(byte => byte < 0x21 || byte > 0x7e))) return null;
      offset = end;
    } else if (parameter?.type === 'byte') {
      const value = data[offset++];
      if (value === undefined || value < parameter.min || value > parameter.max ||
          (parameter.options && !parameter.options.some(option => option.value === value)) ||
          (bound.has(name) && bound.get(name) !== value)) return null;
      bound.set(name, value);
    } else if (!/^[0-9A-F]{2}$/.test(token) || data[offset++] !== parseInt(token, 16)) return null;
  }
  return offset === data.length ? bound : null;
}

function compile(rule, parameters) {
  if (rule.kind === 'payload') return { check: { kind: 'payload', minBytes: rule.minBytes, maxBytes: rule.maxBytes, encoding: rule.encoding } };
  const fields = rule.fields.map(field => field.echo ? parameters?.get(field.echo) : field);
  if (fields.includes(undefined)) return null;
  const expectedPattern = fields.map(field => typeof field === 'number' ? byteHex(field) : field === '*' ? '??'
    : field.values ? `[${field.values.map(byteHex).join('|')}]` : `[${byteHex(field.min)}–${byteHex(field.max)}]`).join(' ');
  return { check: { kind: 'fields', expectedPattern }, fields };
}

function parseXbhRequest(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes[0] !== 0xfe || bytes.length > 258) return null;
  return parseCustomRs232Frame(hex(bytes));
}

function bindXbhTemplate(command, bytes, frame) {
  const tokens = command.template.split(/\s+/u), [header, length] = tokens;
  if (header !== 'FE' || tokens.slice(2, 8).join('') !== '584248434D44' || tokens.at(-1) !== 'CF' ||
      parseInt(tokens[8], 16) !== frame.group || parseInt(tokens[9], 16) !== frame.opcode ||
      (length !== 'LL' && bytes[1] !== parseInt(length, 16))) return null;
  return bindParameters(command, frame.payload, tokens.slice(10, -1));
}

// Raw sends can wait for a documented response, but only explicit panel origin can enable a verdict.
function observeBuiltinXbhRequest(bytes) {
  const frame = parseXbhRequest(bytes);
  if (!frame) return null;
  const matches = commands.filter(command => command.builtin && !command.referenceOnly && bindXbhTemplate(command, bytes, frame));
  if (matches.length !== 1 || xbhRules[matches[0].id]?.status !== 'automatic') return null;
  return { commandId: matches[0].id, group: frame.group, opcode: frame.opcode, observedRequestHex: frame.hex };
}

function resolveBuiltinXbh(commandId, bytes) {
  const command = byId.get(commandId), coverage = command && xbhRules[commandId];
  if (coverage?.status !== 'automatic' || !coverage.rule) return null;
  const rule = coverage.rule, frame = parseXbhRequest(bytes);
  if (!frame || frame.group !== rule.group || frame.opcode !== rule.opcode) return null;
  const parameters = bindXbhTemplate(command, bytes, frame), compiled = parameters && compile(rule, parameters);
  return compiled && { ...compiled, group: frame.group, opcode: frame.opcode, requestHex: frame.hex };
}

function resolveBuiltinTcl(commandId, contract, bytes) {
  if (!contract || contract.commandId !== commandId) return null;
  const coverage = tclRules[commandId];
  if (coverage?.status !== 'automatic' || !coverage.rule) return null;
  const { header, offset, prefix } = coverage.rule;
  return { ...compile(coverage.rule), header, offset, prefix, requestHex: hex(bytes) };
}

function builtinTclPayload(rule, bytes) {
  if (!bytes || bytes[0] !== rule.header || bytes.length < rule.offset + rule.prefix.length + 2 ||
      (rule.offset === 4) !== (bytes[1] === 0xfe) ||
      !rule.prefix.every((byte, index) => bytes[rule.offset + index] === byte)) return null;
  return bytes.subarray(rule.offset + rule.prefix.length, -2);
}

const matchesField = (field, value) => typeof field === 'number' ? value === field
  : field === '*' || (field.values ? field.values.includes(value) : value >= field.min && value <= field.max);

function evaluateBuiltinReply({ check, fields }, payload, frameHex) {
  const actualBytes = payload.length;
  const actualHex = frameHex.slice(0, 512);
  let pass, mismatchIndex;
  if (fields) {
    const mismatch = fields.findIndex((field, index) => index >= actualBytes || !matchesField(field, payload[index]));
    pass = mismatch === -1 && actualBytes === fields.length;
    if (!pass) mismatchIndex = (mismatch === -1 ? fields.length : mismatch) + 1;
  } else {
    pass = actualBytes >= check.minBytes && actualBytes <= check.maxBytes &&
      (check.encoding !== 'ascii' || payload.every(byte => byte >= 0x20 && byte <= 0x7e));
  }
  return { status: pass ? 'pass' : 'fail', actualBytes, actualHex,
    ...(mismatchIndex === undefined ? {} : { mismatchIndex }),
    ...(actualHex.length === frameHex.length ? {} : { actualHexTruncated: true }) };
}

module.exports = { resolveBuiltinXbh, observeBuiltinXbhRequest, resolveBuiltinTcl, builtinTclPayload, evaluateBuiltinReply };
