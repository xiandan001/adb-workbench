import { stableKey, targetKey, isReadable } from './deviceStudio.js';

const database = 'workbench-device-ledger-v1';
let opened;
function db() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      const store = request.result;
      const entries = store.createObjectStore('events', { keyPath: 'id' });
      entries.createIndex('device', ['asset', 'at']);
      store.createObjectStore('profiles', { keyPath: 'asset' });
      store.createObjectStore('snapshots', { keyPath: 'id' });
      store.createObjectStore('templates', { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const store = request.result;
      store.onversionchange = () => { store.close(); opened = null; };
      resolve(store);
    };
  }).catch(error => { opened = null; throw error; });
  return opened;
}
async function transaction(stores, mode, work) {
  const store = await db();
  return new Promise((resolve, reject) => {
    const tx = store.transaction(stores, mode);
    let output;
    tx.onabort = () => reject(tx.error || new Error());
    tx.oncomplete = () => resolve(output);
    work(key => tx.objectStore(key), result => { output = result; });
  });
}
export function listStudioData(name, id) {
  return transaction([name], 'readonly', (table, done) => {
    const read = id ? table(name).get(id) : table(name).getAll();
    read.onsuccess = () => done(read.result);
  });
}
export function readTimeline(asset, limit = 200) {
  return transaction(['events'], 'readonly', (table, done) => {
    const rows = [];
    const request = table('events').index('device').openCursor(IDBKeyRange.bound([asset, 0], [asset, Number.MAX_SAFE_INTEGER]), 'prev');
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || rows.length >= limit) return done(rows);
      rows.push(cursor.value);
      cursor.continue();
    };
  });
}
export function templateMutation(template, remove = false) {
  return transaction(['templates'], 'readwrite', table => {
    if (remove) table('templates').delete(template.id);
    else table('templates').put(template);
  });
}

export function recordLedger(asset, type, { patch = {}, note = '', data, at = Date.now() } = {}) {
  if (!/^asset:[a-f0-9]{64}$/.test(asset)) return Promise.reject(new TypeError());
  return transaction(['profiles','events','snapshots'], 'readwrite', (table, done) => {
    const request = table('profiles').get(asset);
    request.onsuccess = () => {
      const before = request.result || { asset, firstSeen: at, snapshots: [], sessionMs: 0 };
      const profile = { ...before, ...patch, asset };
      const write = (kind, text) => {
        const item = { id: crypto.randomUUID(), asset, type: kind, note: text, at };
        table('events').put(item);
        return item;
      };
      if (type === 'disconnect') {
        if (before.since && before.lastSeen) profile.sessionMs += Math.max(0, Math.min(at, before.lastSeen + 15000) - before.since);
        profile.since = null;
      }
      if (type === 'connect') {
        // Do not count the time the application was closed as device uptime.
        if (before.since) profile.sessionMs += Math.max(0, before.lastSeen - before.since);
        profile.since = at;
        profile.lastSeen = at;
      }
      if (patch.build && before.build && before.build !== patch.build) write('build', before.build + ' → ' + patch.build);
      const event = type === 'heartbeat' ? null : write(type, note);
      if (data && type === 'snapshot') {
        const metadata = { id: event.id, at, model: data.info.model, build: data.info.build };
        const all = [metadata, ...before.snapshots];
        profile.snapshots = all.slice(0, 30);
        for (const extra of all.slice(30)) table('snapshots').delete(extra.id);
        table('snapshots').put({ ...data, asset, id: event.id });
      }
      table('profiles').put(profile);
      done(profile);
    };
  });
}

export function createConnectionTracker(write = recordLedger) {
  let online = new Map();
  return function observe(rows, now = Date.now()) {
    const next = new Map(), writes = [], grouped = new Map(), pending = new Set();
    for (const row of rows) {
      const key = stableKey(row);
      if(row.linkState!=='conflict' && (row.status==='unconfirmed'||row.status==='device'&&(!key||row.linkState==='checking')))
        pending.add(targetKey(row));
      if (!key || !isReadable(row)) continue;
      if (!grouped.has(key)) grouped.set(key, { row, channels:new Set() });
      for (const channel of row.channels?.length ? row.channels : [row]) grouped.get(key).channels.add(targetKey(channel));
    }
    for (const [key,group] of grouped) {
      const row=group.row;
      const prior = online.get(key);
      const channels = [...group.channels].sort().join('/');
      const build = row.proof?.version || prior?.build || '';
      const type = !prior ? 'connect' : prior.channels !== channels ? 'channels' : 'heartbeat';
      if (type === 'heartbeat' && build === prior.build && now - prior.at < 60000) {
        next.set(key, prior);
        continue;
      }
      next.set(key, { channels, build, at: now, bindings:[...group.channels] });
      writes.push(write(key, type, { at: now, note: row.model || '', patch: {
        model: row.model, ...(build && { build }), lastSeen: now,
      } }));
    }
    for (const [key,prior] of online) if (!next.has(key)) {
      // A delayed identity probe is not an observed disconnect. Never
      // transfer this grace period to a different transport generation.
      if (prior.bindings.some(id=>pending.has(id)))next.set(key,prior);
      else writes.push(write(key, 'disconnect', { at: now }));
    }
    online = next;
    return Promise.all(writes);
  };
}

export function labelContents(profile,events,include,title,formatTime){
  const fields=[title,profile.label,profile.model,profile.build];
  if(include)fields.push(profile.owner,profile.holder,profile.location,
    ...events.filter(e=>['issue','repair','test'].includes(e.type)).slice(0,3)
      .map(e=>formatTime(e.at)+' · '+e.note.slice(0,64)));
  // Keep one QR at M error correction, even for multi-byte asset names.
  const encoder=new TextEncoder();
  let text='';
  for(const field of fields.filter(Boolean)){
    const value=String(field).toWellFormed().replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
    const next=text?text+'\n'+value:value;
    if(encoder.encode(next).length>2100)return text+'\n…';
    text=next;
  }
  return text;
}
