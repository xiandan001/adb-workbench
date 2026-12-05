import { buildProtocolCommand, getProtocolCategoryLabel, getProtocolDisplayName, listProtocolCommands } from './rs232Protocol.js';
import { defaultProtocolPreferences } from './rs232ProtocolPreferences.js';
import { normalizeCustomReplyRule, parseCustomRs232Frame, rs232ReplyTemplateIdentity } from '../../electron/lib/rs232-custom-reply-rule.mjs';
import { completeTclFrame } from './tclFactoryProtocol.js';
import policy from '../../electron/lib/task-rs232-policy.json' with { type: 'json' };
import singleCatalog from '../../electron/lib/task-rs232-single.json' with { type: 'json' };
import xbhCoverage from '../../electron/lib/rs232-xbh-reply-rules.json' with { type: 'json' };
import tclCoverage from '../../electron/lib/rs232-tcl-reply-rules.json' with { type: 'json' };

const builtinCommands = listProtocolCommands();
const builtinIndex = new Map(builtinCommands.map(command => [command.id, command]));
const fold = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase().trim();
const compactHex = value => String(value ?? '').replace(/\s+/gu, '').toUpperCase();
const MAX_REVIEW_HEX_BYTES = 16 * 1024;
export const MAX_REVIEW_HEX_INPUT = 3 * MAX_REVIEW_HEX_BYTES;

export function taskProtocolSingleKind(id) {
  return Object.hasOwn(singleCatalog, id) ? singleCatalog[id].kind : '';
}

export function taskCommandDisplayName(step, locale) {
  const id = step.rs232CommandId;
  const builtin = builtinIndex.get(id);
  return builtin ? getProtocolDisplayName(builtin, locale) : step.rs232Command?.name || id || '';
}

export function taskProtocolRows(preferences = defaultProtocolPreferences(), locale) {
  // A task's built-in ID always refers to the original wire definition. Local
  // overrides remain available in the manual panel, not in automated sends.
  const custom = listProtocolCommands(preferences).filter(command => !command.builtin);
  return [...builtinCommands, ...custom].map(command => {
    const { id, category, template } = command;
    const protocol = command.protocol === 'tcl' ? 'tcl' : 'xbh';
    const name = getProtocolDisplayName(command, locale);
    const categoryLabel = getProtocolCategoryLabel(category, locale, command);
    const coverage = command.builtin ? (protocol === 'tcl' ? tclCoverage : xbhCoverage)[id]?.status : 'custom';
    const limited = command.builtin && Object.hasOwn(singleCatalog, id) ? singleCatalog[id] : null;
    return { id, command, name, category, categoryLabel, protocol, coverage, singleKind: limited?.kind || '',
      singleOnly: Boolean(limited && limited.repeatable !== true),
      role: command.builtin ? policy[id] || 'manual' : 'write',
      searchText: fold([name, command.name, id, category, categoryLabel, protocol === 'tcl' ? 'TCL' : 'XBHCMD', template].join(' ')),
      searchHex: fold(compactHex(template)) };
  });
}

export function filterTaskProtocolRows(rows, { query = '', protocol = '', category = '' } = {}) {
  const search = fold(query), hex = search.replace(/\b0x/gu, '').replace(/\s+/gu, '');
  const isHex = /^[0-9a-f]+$/u.test(hex);
  const terms = search.split(/\s+/u).filter(Boolean);
  return rows.filter(row => (!protocol || (protocol === 'custom' ? !row.command.builtin : row.protocol === protocol))
    && (!category || row.category === category)
    && (!search || (isHex ? row.searchHex.includes(hex) || row.searchText.includes(search)
      : terms.every(term => row.searchText.includes(term)))));
}

export function taskProtocolRestriction(row, mode) {
  if (!row) return 'missing';
  const { command, coverage, role } = row;
  if (!command.builtin) {
    if (!command.reviewed || !normalizeCustomReplyRule(command.replyCheck, rs232ReplyTemplateIdentity(command.template))) return 'custom-review';
    return '';
  }
  if (row.singleKind) return row.singleOnly && mode === 'stress' ? 'single-stress' : '';
  if (command.referenceOnly || coverage === 'reference') return 'reference';
  if (command.needsReview || coverage === 'review') return 'review';
  if (command.hazardous || role === 'manual' || !['automatic', 'ack-only'].includes(coverage)) return 'manual';
  return '';
}

export function normalizeTaskReviewHex(row, value) {
  if (row?.singleKind !== 'review' || typeof value !== 'string' || !value || value.length > MAX_REVIEW_HEX_INPUT) return '';
  const tokens = value.trim().split(/\s+/u);
  if (tokens.some(token => token.length % 2 || !/^[a-f0-9]+$/iu.test(token))) return '';
  const hex = tokens.join('').toUpperCase();
  if (hex.length > MAX_REVIEW_HEX_BYTES * 2) return '';
  if (row.protocol === 'xbh') return parseCustomRs232Frame(hex) ? hex : '';
  const bytes = (hex.match(/../gu) || []).map(token => Number.parseInt(token, 16));
  return completeTclFrame([], bytes) ? hex : '';
}

export function taskProtocolSnapshot(row, values, mode, review) {
  if (taskProtocolRestriction(row, mode)) return null;
  if (row.singleKind === 'receive') return { id: row.id, hex: '' };
  if (row.singleKind === 'review') {
    const hex = normalizeTaskReviewHex(row, review?.hex);
    return review?.confirmed && hex ? { id: row.id, hex, reviewed: true } : null;
  }
  const frame = buildProtocolCommand(row.command, values);
  const hex = compactHex(frame.hex);
  if (row.command.builtin) return { id: row.id, hex };
  const replyCheck = normalizeCustomReplyRule(row.command.replyCheck, rs232ReplyTemplateIdentity(hex.match(/../gu).join(' ')));
  return replyCheck ? { id: row.id, hex, name: row.command.name, replyCheck } : null;
}
