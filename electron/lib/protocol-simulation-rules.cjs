'use strict';
const catalog = require('./rs232-protocol-catalog.json');
const tcl = require('./rs232-protocol-tcl.json');
const { normalizeProtocolPreferences, normalizeProtocolParameterOverrides } = require('./rs232-protocol-preferences.cjs');
const { createProtocolCodec } = require('./rs232-frame-codec.mjs');
const { crc16 } = require('./rs232-tcl-frame-codec.mjs');
const { resolveCustomRs232ReplyCheck } = require('./rs232-reply-check.cjs');

const builtins = new Map([...catalog.commands, ...tcl.commands.map(row => ({ ...row,protocol:'tcl' }))].map(row => [row.id,row]));
const invalid = () => { throw Error('SIM_COMMAND'); };
const codec = createProtocolCodec({ builtins, normalizeProtocolParameterOverrides, signature:catalog.format.signature, fail:invalid });
const hex = bytes => bytes.toString('hex').toUpperCase();
function tclFrame(opcode, data = []) {
  const bytes = Buffer.from([0xab,5 + data.length,opcode,...data,0,0]);
  bytes.writeUInt16BE(crc16(bytes),bytes.length - 2);
  return bytes;
}
const xbhFrame = (request, data) => Buffer.from([0xfe, 8 + data.length, ...request.subarray(2,10), ...data, 0xcf]);

// Only the local model changes. The wire IDs and byte layouts follow the two
// shipped catalogues. In particular, HDMI1 is command 03 but readback 09.
const rules = {
  'lango-001': state => { state.power = 1; return [1]; },
  'lango-002': state => { state.power = 0; return [1]; },
  'lango-003': state => { state.power = 2; return [1]; },
  'lango-004': state => { state.power = 1; return [1]; },
  'lango-005': state => [state.power],
  'lango-016': state => [state.source],
  'lango-020': state => { state.source = 9; return [1]; },
  'lango-021': state => { state.source = 10; return [1]; },
  'lango-042': (state, bytes) => { state.volume = bytes[10]; return [state.volume,1]; },
  'lango-043': state => [state.volume],
  'tcl-007': () => [0x7b,2,15],
  'tcl-012': () => [0x77,6],
  'tcl-014': (state, bytes) => { state.source = [0,9,10,19,29,29,17][bytes[3]]; },
  'tcl-023': state => { state.power = 0; },
  'tcl-027': state => { state.bluetooth = 1; },
  'tcl-028': state => { state.bluetooth = 0; },
  'tcl-029': state => [0x98,0x12,state.bluetooth],
};

function simulationCatalog(preferences) {
  const commands = new Map(Object.keys(rules).map(id => [id,builtins.get(id)]));
  if (preferences) {
    for (const entry of normalizeProtocolPreferences(preferences).overrides) {
      if (entry.reviewed && entry.replyCheck && entry.id.startsWith('custom-')) commands.set(entry.id, entry);
    }
  }
  return [...commands.values()].map(command => ({
    commandId:command.id, name:command.name, labels:command.labels,
    protocol:/^AA\s/i.test(command.template) ? 'tcl' : 'xbhcmd',
    parameters:codec.getProtocolParameters(command), custom:!rules[command.id], command,
  }));
}

function buildRequest(entry, params = {}) {
  if (!entry) invalid();
  const bytes = Buffer.from(codec.buildProtocolCommand(entry.command, params).bytes);
  if (!entry.custom) return {entry,bytes};
  const check = { commandId:entry.commandId, commandName:entry.name, rule:entry.command.replyCheck };
  if (!resolveCustomRs232ReplyCheck(check,bytes)) invalid();
  return {entry,bytes,check};
}

function identify(commands, bytes) {
  const matches = [];
  for (const row of commands) {
    const tokens = row.command.template.trim().split(/\s+/);
    if (tokens.length !== bytes.length || parseInt(tokens[0],16) !== bytes[0]) continue;
    const params = Object.fromEntries(row.parameters.map(p => [p.key,bytes[tokens.indexOf('{'+p.key+'}')]]));
    try {
      const candidate = buildRequest(row,params);
      if (candidate.bytes.equals(bytes)) matches.push(candidate);
    } catch { /* Not a valid parameter for this template. */ }
  }
  if (matches.length !== 1) invalid();
  return matches[0];
}

function replyFor({entry,bytes,check}, state, wrong) {
  const isTcl = entry.protocol === 'tcl';
  const rule = check?.rule;
  if (rule?.kind === 'exact') {
    const result = Buffer.from(rule.expectedHex,'hex');
    if (wrong) {
      if (isTcl) { result[result.length-3] ^= 1; result.writeUInt16BE(crc16(result),result.length-2); }
      else result[result.length-2] ^= 1;
    }
    return result;
  }
  let data, opcode;
  if (rule) {
    opcode = rule.responseOpcode;
    if (rule.kind === 'range') {
      if (wrong && rule.min === 0 && rule.max === 255) data = [0,0];
      else data = [wrong ? (rule.min > 0 ? 0 : 255) : rule.min];
    } else {
      const length = wrong ? (rule.minBytes > 1 ? 1 : Math.min(rule.maxBytes+1, isTcl ? 248 : 247)) : rule.minBytes;
      data = Array(length).fill(wrong ? 0 : 65);
    }
  } else {
    data = rules[entry.commandId](state,bytes);
    if (!data) return null; // Catalog promises an ACK only. Never invent a final value.
    if (isTcl) opcode = data.shift();
    if (wrong) {
      // Both queries permit any one byte; violate their field count instead.
      if (['tcl-029','lango-016'].includes(entry.commandId)) data.push(255);
      else data[data.length-1] = 255;
    }
  }
  return isTcl ? tclFrame(opcode,data) : xbhFrame(bytes,data);
}

module.exports = { simulationCatalog, buildRequest, identify, replyFor, hex, tclFrame, rules };
