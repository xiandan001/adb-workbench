'use strict';
const path = require('node:path');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { serialize, deserialize } = require('node:v8');
const { deflateRawSync, inflateRawSync } = require('node:zlib');
const { readSafe, atomicReplace } = require('./ai-tools-file-safety.cjs');

const cacheLimit = 48 * 1024 * 1024;
const keyPrefix = 'awb-session-search-v1:';

// Called only after an explicit scan. Only the small wrapping operation uses
// Electron's main thread; index compression and I/O run in the session worker.
function localCache({directory, canEncrypt, encrypt, decrypt}) {
  try {
    if (!directory || !canEncrypt?.() || !encrypt || !decrypt) return;
    const keyPath = path.join(directory,'session-search.key');
    const source = readSafe(keyPath, undefined, 8192);
    const key = source.exists ? decrypt(source.bytes) : keyPrefix + randomBytes(32).toString('hex');
    if (!key.startsWith(keyPrefix) || !/^[a-f0-9]{64}$/.test(key.slice(keyPrefix.length))) return;
    const wrapped = source.bytes || encrypt(key);
    const secret = key.slice(keyPrefix.length);
    const material = Buffer.from(secret,'hex');
    if (!Buffer.isBuffer(wrapped) || wrapped.includes(secret) || wrapped.includes(material)) return;
    if (!source.exists) atomicReplace(keyPath,wrapped,null,undefined,8192);
    return { file:path.join(directory,'session-search.cache'), key:material };
  } catch { return; } // No OS encryption: in-memory index only.
}

function restore(cache) {
  if (!cache) return;
  try {
    const { bytes } = readSafe(cache.file,undefined,cacheLimit);
    if (!bytes) return;
    const rows = new Map();
    for (let pos=0; pos<bytes.length;) {
      const size = bytes.readUInt32LE(pos); pos+=4;
      if (size <= 28 || pos+size>bytes.length || rows.size>=500) return;
      const part = bytes.subarray(pos,pos+size); pos+=size;
      const decoder = createDecipheriv('aes-256-gcm',cache.key,part.subarray(0,12));
      decoder.setAuthTag(part.subarray(12,28));
      const encoded = Buffer.concat([decoder.update(part.subarray(28)), decoder.final()]);
      const row = deserialize(inflateRawSync(encoded,{ maxOutputLength:32*1024*1024 }));
      if (!Array.isArray(row.daily)) return;
      rows.set(row.id,row);
    }
    return rows;
  } catch { return; } // Obsolete, damaged or externally replaced cache: rebuild.
}

function persist(cache, rows) {
  if (!cache) return;
  try {
    const parts = []; let size=0;
    for (const row of rows.values()) {
      if (row.archived) continue;
      const nonce=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',cache.key,nonce);
      const data = deflateRawSync(serialize(row),{level:1});
      const encrypted = cipher.update(data);
      cipher.final();
      const frame=Buffer.alloc(4); frame.writeUInt32LE(28+encrypted.length);
      size+=32+encrypted.length;
      if (size>cacheLimit) break;
      parts.push(frame,nonce,cipher.getAuthTag(),encrypted);
    }
    const source = readSafe(cache.file,undefined,cacheLimit);
    atomicReplace(cache.file,Buffer.concat(parts),source.hash,undefined,cacheLimit);
  } catch { /* A cache failure must not invalidate a successful read-only scan. */ }
}

function indexBody(messages) {
  // UTF-8 bytes keep the native and imported indexes off the JS object heap.
  return Buffer.from(messages.map(text=>text.replaceAll('\0','\uFFFD')).join('\0'));
}

function searchBody(buffer,search,requested=0) {
  const empty = {matchCount:0,matchIndex:-1,messageIndex:-1,offsetInMessage:-1,snippet:''};
  if (!search || !buffer.length) return empty;
  const original=buffer.toString();
  const folded=original.toLowerCase();
  let at=-1, count=0, first=-1, selected=-1;
  while ((at=folded.indexOf(search,at<0?0:at+search.length))>=0) {
    if (!count) first=at;
    if (count===requested) selected=at;
    count++;
  }
  if (!count) return empty;
  const pos=selected<0?first:selected;
  let messageIndex=0, start=0;
  while ((at=folded.indexOf('\0',start))>=0 && at<pos) { messageIndex++; start=at+1; }
  let offset=pos-start;
  if (folded.length!==original.length) {
    start=0;
    for(let i=0;i<messageIndex;i++)start=original.indexOf('\0',start)+1;
    // A case fold can expand one source character to multiple UTF-16 units.
    let foldedOffset=0, sourceOffset=0;
    while (foldedOffset<offset) {
      const point=String.fromCodePoint(original.codePointAt(start+sourceOffset));
      foldedOffset+=point.toLowerCase().length;
      if (foldedOffset>offset) break;
      sourceOffset+=point.length;
    }
    offset=sourceOffset;
  }
  const snippet=original.slice(start+Math.max(0,offset-36),start+offset+84).split('\0',1)[0].replace(/\s+/g,' ');
  return {matchCount:count,matchIndex:selected<0?0:requested,messageIndex,offsetInMessage:offset,snippet};
}
module.exports={ localCache, restore, persist, indexBody, searchBody };
