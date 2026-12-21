// Shared by the local log worker, fallback and offline MCP review. The key is never
// an evidence reference: references always resolve to an unchanged raw row.
function moduleKey(row) {
  return [row.source, row.sourceId, row.platform, row.deviceId, row.pid, row.pkg, row.processName, row.tag, row.domain];
}

const timestamp = /^(?:\[(?=\d))?(?:(?:\d{4}-)?\d{2}-\d{2}[ T])?\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d\d:?\d\d)?\]?\s+/;
const pointer = /\b(ptr|pointer|addr|address|fault addr|pc|sp)\b([=: ]+)0x[0-9a-f]{6,16}\b/gi;
function stableText(text) {
  // Do not generalize arbitrary numbers or bare hex: they may be commands,
  // error values, line numbers, register contents or expected/actual values.
  return text.trim().replace(timestamp, '').replace(pointer, '$1$2<ptr>').replace(/\s+/g, ' ');
}

export function incidentSignature(row, kind, ruleId, split) {
  const message = String(row.message || row.raw || '');
  const stack = Array.isArray(row.stack) ? row.stack.join('\n') : String(row.stack || '');
  if (message.length + stack.length > 8192) return JSON.stringify(['oversized', row.id]);
  const key = JSON.stringify([...moduleKey(row), row.level, row.errorType, kind, ruleId, stableText(message), stableText(stack)]);
  // User corrections are scoped to this document. Preserve even identical
  // raw rows separately after the user has explicitly rejected a merge.
  return split?.has(key) ? JSON.stringify(['split', row.id]) : key;
}

export const emptyDistribution = () => [0, 0, 0, 0, 0, 0, 0];
export function addTime(distribution, time) {
  const hour = time === null ? NaN : new Date(time).getHours();
  distribution[Number.isFinite(hour) ? Math.floor(hour / 4) : 6]++;
}

// Compare only against an explicit success from the same module in this
// selection. A quiet row is not a known-good baseline.
export function normalSamples(rows, groups) {
  const result = new Map(), pending = new Map();
  for (const group of groups) {
    if (!group.representative) continue;
    const key = JSON.stringify(moduleKey(group.representative));
    if (!pending.has(key)) pending.set(key, []);
    pending.get(key).push(group);
  }
  for (const row of rows) {
    if (!pending.size) break;
    if (!['I', 'D', 'V'].includes(row.level)) continue;
    const text = String(row.message || row.raw || '').slice(0, 2048);
    if (!/\b(?:ok|success|succeeded|successful|passed)\b|成功|正常/i.test(text)
      || /\b(?:not|no|fail(?:ure|ed)?|error|exception)\b|失败|异常|不正常|未成功/i.test(text)) continue;
    const key = JSON.stringify(moduleKey(row)), candidates = pending.get(key);
    if (!candidates) continue;
    for (const group of candidates) if (group.representativeId !== row.id) result.set(group.representativeId, row);
    pending.delete(key);
  }
  return result;
}
