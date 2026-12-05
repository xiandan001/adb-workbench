import { getProtocolParameters } from './rs232Protocol.js';
import { taskProtocolSnapshot } from './taskRs232Picker.js';
import queries from '../../electron/lib/task-rs232-queries.json' with { type: 'json' };

export const readbackQueries = new Set(queries);
export function canReadBack(row) {
  return row && row.role === 'write' && !row.singleKind && ['automatic', 'ack-only', 'custom'].includes(row.coverage);
}
export function expectedIsValid(format, value) {
  if (typeof value !== 'string') return false;
  if (format === 'byte') return /^(0|[1-9]\d{0,2})$/.test(value) && Number(value) <= 255;
  if (format === 'ascii') return /^[\x20-\x7e]{1,247}$/.test(value);
  return format === 'hex' && value.length <= 768 && /^(?:[\da-f]{2}[ \t]*)+$/i.test(value.trim()) && value.replace(/\s/g, '').length <= 494;
}
export function validReadbackDraft(step) {
  const table = step.rs232Readback;
  return table == null || readbackQueries.has(table.queryId) && Array.isArray(table.rows) && table.rows.length > 0 && table.rows.length <= 50 &&
    table.rows.every(row => row?.action?.id === step.rs232CommandId && row.action.hex && expectedIsValid(table.format, row.expected));
}
export function suggestReadback(action, rows) {
  const candidate = action.command.template.split(/\s+/);
  if (action.protocol !== 'xbh' || candidate[8] !== '03') return '';
  const matches = rows.filter(row => row.protocol === 'xbh' && readbackQueries.has(row.id) && row.command.template.split(/\s+/)[9] === candidate[9]);
  return matches.length === 1 ? matches[0].id : '';
}
export function parseCaseInput(text, action, format, mode) {
  const params = getProtocolParameters(action.command);
  const lines = text.split(/\r?\n/u).filter(line => line.trim());
  if (text.length > 49152 || !lines.length || lines.length > 50) return { error: 0 };
  const rows = [];
  for (const [index, line] of lines.entries()) {
    const columns = line.split(line.includes('\t') ? '\t' : '|').map(value => value.trim());
    const expected = columns.pop();
    if (columns.length !== params.length || !expectedIsValid(format, expected)) return { error: index + 1 };
    try {
      const values = Object.fromEntries(params.map(({ key }, i) => [key, columns[i]]));
      const snapshot = taskProtocolSnapshot(action, values, mode);
      if (!snapshot) return { error: index + 1 };
      rows.push({ action: snapshot, expected });
    } catch { return { error: index + 1 }; }
  }
  return { rows };
}
