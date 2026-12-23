import { serialTransactionEvidence, serialTransactionName, serialTransactionRecord, serialTransactionStatus, serialTransactionValue } from './serialTransactions.js';

const failure = new Set(['timeout','ambiguous','write-failed','rejected','transport-error','session-ended']);
const decoder = new TextDecoder();
function decodedText(hex) {
  const bytes = new Uint8Array(hex.length/2);
  for (let i=0;i<bytes.length;i++) bytes[i]=Number.parseInt(hex.slice(i*2,i*2+2),16);
  return decoder.decode(bytes);
}

function byteIncludes(hex, bytes) {
  for (let i = hex.indexOf(bytes); i >= 0; i = hex.indexOf(bytes, i + 1)) if (i % 2 === 0) return true;
  return false;
}

// Reuse work for unchanged rows across incoming batches without pinning evicted buffers.
export function compileTrafficSearch(input = '') {
  const text = input.trim();
  if (!text) return null;
  const query = text.toLowerCase(), cache = new WeakMap();
  const compact = query.replace(/0x/g,'').replace(/\s+/g,'');
  const hex = /^(?:[\da-f]{2})+$/.test(compact) ? compact.toUpperCase() : '';
  const includes = value => String(value || '').toLowerCase().includes(query);
  function matches(row) {
    if (cache.has(row)) return cache.get(row);
    const raw = row.hex || '';
    const hit = Boolean((hex ? byteIncludes(raw.toUpperCase(),hex) : includes(row.text ?? decodedText(raw))) ||
      includes(row.path) || includes(row.peerHost) || includes(row.peerPort) || includes(row.protocol));
    cache.set(row,hit);
    return hit;
  }
  return { matches, includes, cached: row => cache.has(row) };
}

function statusMatch(item, filter) {
  if (!filter) return true;
  if (!item) return false;
  if (filter === 'error') return failure.has(item.status) || item.replyCheck?.status === 'fail';
  if (filter === 'linked') return item.writeState === 'written' && item.status !== 'ambiguous' && !!(item.rxRecordId || item.ackRecordId);
  return item.status === filter || item.replyCheck?.status === filter;
}

export function filterTraffic(entries, transactions, criteria, matcher, locale) {
  const { direction, status } = criteria;
  if (!matcher && !direction && !status) return {rows:entries,transactions};
  if (!matcher && !status) return {rows:entries.filter(row=>row.direction===direction),
    transactions:transactions.filter(item=>direction==='TX'||item.rxRecordId||item.ackRecordId)};
  const ids = new Map(), names = new Set(), hits = new Set();
  for (const item of transactions) {
    if (!statusMatch(item,status)) continue;
    if (matcher && [serialTransactionName(item,locale),item.commandId,serialTransactionStatus(item,true),
      serialTransactionValue(item),'#'+item.id].some(matcher.includes)) names.add(item);
    for (const [,id] of serialTransactionEvidence(item)) {
      if (!id) continue;
      if (!ids.has(id)) ids.set(id,[]);
      ids.get(id).push(item);
    }
  }
  const rows = entries.filter(row=>{
    if (direction && direction!==row.direction) return false;
    const linked = ids.get(row.id)?.filter(item=>!row.sessionId||row.sessionId===item.sessionId);
    if (status && !linked?.length) return false;
    const raw = !matcher || matcher.matches(row);
    let hit = raw;
    for (const item of linked || []) if (raw || names.has(item)) { hits.add(item); hit=true; }
    return hit;
  });
  return {rows,transactions:transactions.filter(item=>hits.has(item) ||
    (!direction && statusMatch(item,status) && (!matcher || names.has(item))))};
}

const finalReplies = new Set(['matched','result','completed','rejected','transport-error']);

// Links come only from the protocol matcher; neighboring rows are never proof.
// A TCP chunk may be evidence for several transactions. Keep every link.
export function replyLinks(transactions, entries, sessionId) {
  const links = new Map();
  function add(id,link) {
    if (!links.has(id)) links.set(id,[]);
    links.get(id).push(link);
  }
  for (const item of transactions) {
    if (!item.sessionId || (sessionId && item.sessionId!==sessionId) || item.writeState!=='written') continue;
    const tx=serialTransactionRecord(entries,item.txRecordId);
    if (tx?.direction!=='TX' || (tx.sessionId && tx.sessionId!==item.sessionId)) continue;
    const final = finalReplies.has(item.status);
    if (!final && !['accepted','acknowledged','timeout'].includes(item.status)) continue;
    for (const [role,id] of serialTransactionEvidence(item).slice(1).reverse()) {
      if (!id || (!final && role!=='ACK1')) continue;
      const rx=serialTransactionRecord(entries,id);
      if (rx?.direction!=='RX' || (rx.sessionId && rx.sessionId!==item.sessionId)) continue;
      const elapsedMs = final && item.rxRecordId===id && Number.isFinite(item.elapsedMs) && item.elapsedMs>=0 ? item.elapsedMs : undefined;
      add(tx.id,{target:id,direction:role,elapsedMs,transaction:item.id});
      add(id,{target:tx.id,direction:'TX',elapsedMs,transaction:item.id});
    }
  }
  return links;
}

// IP's live viewport intentionally retains only a small tail. On filter, read the
// older part of the same frozen range once, never chasing a moving network feed.
export async function readIpHistory(snapshot, read, current=()=>true) {
  const {sessionId,recordEpoch=0,transactionRevision,entries,firstId} = snapshot;
  const limit=entries[0]?.id;
  if (!firstId || !limit || firstId>=limit) return {entries,partial:false};
  const before=[];
  let after=firstId-1;
  try {
    while (after<limit-1 && current()) {
      const page=await read({sessionId,recordEpoch,transactionRevision,after});
      if (!current()) return null;
      if (!page?.ok || page.sessionId!==sessionId || (page.recordEpoch??0)!==recordEpoch ||
          !page.entries?.length || page.entries[0].id!==after+1) break;
      const previous=after;
      for (const row of page.entries) {
        if (row.id>=limit || row.id!==after+1) break;
        before.push(row);
        after=row.id;
      }
      if (after===previous) break;
    }
  } catch { /* The visible snapshot stays usable if older pages are unavailable. */ }
  return current() ? {entries:before.concat(entries),partial:after!==limit-1} : null;
}
