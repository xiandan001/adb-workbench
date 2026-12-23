import queries from '../../electron/lib/task-rs232-queries.json' with { type:'json' };
import { completeTclFrame } from '../../electron/lib/rs232-tcl-frame-codec.mjs';
import { taskProtocolRows, taskProtocolRestriction, taskProtocolSnapshot } from './taskRs232Picker.js';

// Keep conversion bounded like a canvas bulk insertion. A delay and its
// associated command are added atomically, never leaving a trailing wait.
const MAX_STEPS = 200;
const readOnly = new Set(queries);
const candidates = new Map();

function key(hex) {
  return hex.startsWith('FE') ? hex.slice(16,20) : hex.startsWith('AA') ? hex.slice(4,6) : '';
}

for (const row of taskProtocolRows()) {
  if (!row.command.builtin || row.singleKind || row.role === 'manual' || taskProtocolRestriction(row,'replay')) continue;
  const tokens = row.command.template.split(/\s+/);
  const opcode = key(tokens.join(''));
  if (!candidates.has(opcode)) candidates.set(opcode,[]);
  const template = new RegExp('^'+tokens.map(t=>/^[A-F0-9]{2}$/.test(t) ? t : '..').join('')+'$');
  const fields = row.command.parameters.map(p=>({...p,offset:2*tokens.indexOf('{'+p.key+'}')}));
  candidates.get(opcode).push({row,template,fields});
}

function recognize(value, ip) {
  if (!/^(?:\s*[0-9a-f]{2})+\s*$/i.test(value)) return;
  const hex = value.replace(/\s+/g,'').toUpperCase();
  const group = candidates.get(key(hex));
  if (!group || hex.length > 516) return;
  if (hex.startsWith('AA') && !completeTclFrame([],hex.match(/../g).map(byte=>parseInt(byte,16)))) return;
  let match;
  for (const {row,template,fields} of group) {
    if (!template.test(hex) || ip && (!readOnly.has(row.id) || row.role !== 'read')) continue;
    const values = {};
    // Reject obviously invalid bytes before invoking the full codec. A noisy
    // serial log should not construct a localized exception on every line.
    if (!fields.every(param=>{
      const value = parseInt(hex.slice(param.offset,param.offset+2),16);
      values[param.key] = value;
      return param.type === 'byte' && value >= param.min && value <= param.max &&
        (!param.options || param.options.some(option=>option.value===value));
    })) continue;
    // The IP allow-list fixes TCL version queries to the main firmware.
    if (ip && row.id === 'tcl-015' && values.XX !== 0) continue;
    let snapshot;
    try { snapshot = taskProtocolSnapshot(row,values,'replay'); }
    catch { continue; } // Bad parameters cannot become unvalidated raw steps.
    if (snapshot?.hex !== hex) continue;
    if (match) return; // An ambiguous wire definition requires manual selection.
    match = snapshot;
  }
  return match;
}

function sameSource(row,target) {
  return !['sessionId','path','peerId','peerHost','peerPort'].some(field =>
    row[field] && target?.[field] && row[field] !== target[field]);
}

export function trafficTaskDraft({ rows, kind, target, mode }) {
  const steps = [], used = new Set(), cache = new Map();
  const ip = kind === 'ip', udp = ip && (target?.mode || mode) === 'udp';
  let total = 0, skipped = 0, adjusted = 0, previous;
  for (const row of rows) {
    if (row?.direction !== 'TX') continue;
    total++;
    const time = ip ? row.at : row.time;
    const gap = previous == null ? 0 : time - previous;
    if ((!ip && kind !== 'rs232') || !sameSource(row,target) || !Number.isSafeInteger(time) ||
        time < 0 || gap < 0 || steps.length + (gap ? 2 : 1) > MAX_STEPS) { skipped++; continue; }
    if (typeof row.hex !== 'string' || row.hex.length > 1024) { skipped++; continue; }
    const command = cache.has(row.hex) ? cache.get(row.hex) : recognize(row.hex,ip);
    if (cache.size < MAX_STEPS) cache.set(row.hex,command);
    if (!command) { skipped++; continue; }
    if (udp) {
      const scope = command.id.startsWith('tcl-') ? 'tcl' : key(command.hex);
      if (used.has(scope)) { skipped++; continue; }
      used.add(scope);
    }
    if (gap) {
      const durationMs = Math.max(100,Math.min(600000,gap));
      if (durationMs !== gap) adjusted++;
      steps.push({id:'traffic-delay-'+total,type:'delay',durationMs});
    }
    const id = 'traffic-command-'+total;
    steps.push(ip ? {id,type:'ipControlQuery',ipCommandId:command.id}
      : {id,type:'rs232Query',rs232CommandId:command.id,rs232Command:{...command}});
    previous = time;
  }
  return { steps, skipped, total, adjusted };
}
