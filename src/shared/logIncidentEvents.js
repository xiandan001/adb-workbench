import { logRowByteLength, logWindowAppend } from './logStream.js';

export function incidentWindow(at, before = 30, after = 10) {
  const seconds = (value, fallback) => Number.isFinite(value) ? Math.max(1, Math.min(120, Math.round(value))) : fallback;
  return { from: at - 1000*seconds(before, 30), to: at + 1000*seconds(after, 10) };
}

// Rows are immutable view records. Keep references, not another copy of raw text.
// Reserve part of each budget for future rows even under heavy logging.
export function createIncidentShelf({ maxRows = 50000, maxBytes = 12*1024*1024,
  totalBytes = 48*1024*1024, totalRows = 180000, maxEvents = 20 } = {}) {
  const events = [];
  let source = [], used = 0, count = 0;
  let published = [];
  const observers = new Set();
  function publish() {
    published = events.map(event => ({...event}));
    for (const update of observers) update();
  }
  function append(event, row, before) {
    const time = row.receivedAt;
    if (!Number.isFinite(time)) { event.partial = true; return; }
    if (time < event.from || time > event.to || (row.deviceId && row.deviceId !== event.deviceId)) return;
    const size = logRowByteLength(row);
    const ratio = before ? .72 : 1;
    if (event.rows.length >= Math.floor(maxRows*ratio) || event.bytes+size > maxBytes*ratio ||
        count >= totalRows || used+size > totalBytes) {
      event.partial = true;
      event.omitted++;
      return;
    }
    event.rows.push(row);
    event.bytes += size;
    used += size;
    count++;
  }

  function ingest(rows) {
    const old = source;
    source = rows;
    if (old === rows || !rows.length || !events.some(e=>!e.complete)) return;
    let start = logWindowAppend(old,rows)?.kept;
    // React can batch several immutable windows before a render.
    if (start == null) start = old.length ? rows.lastIndexOf(old.at(-1)) + 1 : 0;
    for (const event of events) {
      if (event.complete) continue;
      if (!start && old.length) event.partial = true;
      for (let i=start; i<rows.length; i++) append(event,rows[i],false);
    }
  }
  function mark({id,at,deviceId,model,before,after,truncated = false}) {
    if (events.length >= maxEvents || used >= totalBytes || count >= totalRows) return false;
    const time = incidentWindow(at,before,after);
    const event = { id,at,deviceId,model,...time,rows:[],complete:false,bytes:0,omitted:0,
      partial:truncated || !source.length || source[0]?.receivedAt > time.from };
    for (let i=source.length-1; i>=0; i--) {
      if (source[i].receivedAt < time.from) break;
      append(event,source[i],true);
    }
    event.rows.reverse();
    events.unshift(event);
    publish();
    return true;
  }
  function finish(now, stop = false) {
    let changed=false;
    for (const event of events) {
      if (event.complete || (!stop && event.to > now)) continue;
      event.complete = true;
      changed = true;
      event.interrupted = now < event.to;
      event.partial ||= event.interrupted;
      Object.freeze(event.rows);
    }
    if (changed) publish();
  }
  function remove(id) {
    const index = events.findIndex(e=>e.id===id);
    if (index === -1) return;
    const [event]=events.splice(index,1);
    used -= event.bytes;
    count -= event.rows.length;
    publish();
  }
  return { mark, ingest, finish, remove,
    annotate(id, props) { const event=events.find(e=>e.id===id); if (event) { Object.assign(event,props); publish(); } },
    snapshot: () => published,
    subscribe(update) { observers.add(update); return () => observers.delete(update); },
  };
}

export function incidentAnchor(rows, at) {
  let lo=0,hi=rows.length;
  while (lo < hi) {
    const mid=(lo+hi)>>>1;
    if (rows[mid].receivedAt <= at) lo=mid+1;
    else hi=mid;
  }
  return rows[Math.max(0,lo-1)];
}
