const { randomUUID } = require('node:crypto');

// A review belongs to one main-window run, not to a task file or protocol entry.
function createRs232RunReviews({ now = Date.now, uuid = randomUUID } = {}) {
  const pending = new Map();
  const ttl = 5 * 60 * 1000;
  const prune = () => { for (const [id, value] of pending) if (value.until <= now()) pending.delete(id); };
  const exact = (required, supplied) => Array.isArray(supplied) && supplied.length === required.length &&
    new Set(supplied).size === supplied.length && required.every(id => supplied.includes(id));
  return {
    issue({ ownerId, fingerprint, stepIds }) {
      prune();
      if (!stepIds.length) return '';
      while (pending.size >= 64) pending.delete(pending.keys().next().value);
      const id = uuid();
      pending.set(id, { ownerId, fingerprint, stepIds: [...stepIds], until: now() + ttl });
      return id;
    },
    consume({ id, ownerId, fingerprint, stepIds, confirmed }) {
      prune();
      const item = pending.get(id);
      if (!item || item.ownerId !== ownerId || item.fingerprint !== fingerprint ||
          !exact(item.stepIds, stepIds) || !exact(item.stepIds, confirmed)) return false;
      pending.delete(id);
      return true;
    },
    clearOwner(ownerId) { for (const [id, item] of pending) if (item.ownerId === ownerId) pending.delete(id); },
    clear() { pending.clear(); },
  };
}

module.exports = { createRs232RunReviews };
