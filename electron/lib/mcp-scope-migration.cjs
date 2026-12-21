const { randomUUID } = require('node:crypto');

// A reference is a handle to one retained object in this MCP session. Never
// send the stable desktop key, even when a different client reads the same row.
// Firmware preparation already verifies its session inside the provider.
const keys = new Set(['reviewRef','transactionRef','sourceRef','evidenceRef','packageRef','eventRef','targetRef','draftRef','logRef']);
const canonical = key => key === 'firstAnomalyRef' ? 'eventRef' : key === 'expectedTargetRef' ? 'targetRef' : key;

function createMcpReferences() {
  const wire = new Map(), local = new Map();
  function alias(key, raw) {
    const id = key + ':' + raw;
    if (wire.has(id)) return wire.get(id);
    if (wire.size >= 4096) throw Error('MCP_REFERENCE_LIMIT');
    // Draft IDs are generated per submission and are also the desktop locator.
    // Unlike stable report/package IDs, they cannot be derived by another reader.
    const token = key === 'draftRef' ? raw : randomUUID();
    wire.set(id, token); local.set(token, {key,raw});
    return token;
  }
  function encode(value, key='') {
    if (value === null) return null;
    if (typeof value === 'string' && keys.has(canonical(key))) return alias(canonical(key),value);
    if (Array.isArray(value)) return value.map(item => encode(item, key === 'transactionRefs' ? 'transactionRef' : ''));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,encode(v,k)]));
    return value;
  }
  function resolve(args) {
    if (!args || Array.isArray(args) || typeof args !== 'object') return {args};
    const next = {...args};
    for (const [key, token] of Object.entries(args)) {
      if (!keys.has(canonical(key))) continue;
      const item = local.get(token);
      if (!item || item.key !== canonical(key)) return {error: key === 'packageRef' || key === 'eventRef' ? 'EVIDENCE_REFERENCE_EXPIRED' :
        key === 'sourceRef' ? 'SOURCE_CHANGED' : key === 'draftRef' || key === 'expectedTargetRef' ? 'DRAFT_EXPIRED_OR_UNKNOWN' : 'REVIEW_REFERENCE_EXPIRED'};
      next[key] = item.raw;
    }
    return {args:next};
  }
  return {encode,resolve};
}
module.exports = { createMcpReferences };
