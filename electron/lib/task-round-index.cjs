'use strict';
// Disk index for the application-owned round journal. A reader only receives a trusted
// recovery root and run ID, never a caller-supplied file or artifact path.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { copyTransaction, loopIdentity, occurrence } = require('./task-protocol-review.cjs');
const INDEX = 'stress-rounds.idx', JOURNAL = 'stress-rounds.jsonl';
const SIZE = 48, MAX_LINE = 16 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest().subarray(0, 16);
const integer = n => Number.isSafeInteger(n) && n >= 0;
const safeFile = stat => stat.isFile() && stat.nlink === 1;
function checkedOpen(file, write) {
  if (fs.existsSync(file) && !safeFile(fs.lstatSync(file))) throw Error('Invalid round file');
  const fd = fs.openSync(file, write ? fs.constants.O_RDWR | fs.constants.O_CREAT : 'r', 0o600);
  try {
    const opened = fs.fstatSync(fd), named = fs.lstatSync(file);
    if (!safeFile(opened) || !safeFile(named) || opened.dev !== named.dev || opened.ino !== named.ino) throw Error('Changed round file');
    return fd;
  } catch (error) { fs.closeSync(fd); throw error; }
}

function failuresOf(row) {
  const steps = row.steps.filter(s => s.status === 'failed' || s.status === 'cancelled')
    .map(s => ({ stepId:s.id, label:s.label, reason:s.error, status:s.status, ...loopIdentity(s) }));
  for (const w of row.warnings) if (w.fail) steps.push({ stepId:null, label:w.label, reason:w.detail || w.type, status:'failed' });
  if (!steps.length && row.status === 'cancelled') steps.push({stepId:null,status:'cancelled'});
  return steps;
}

function entryFor(previous, row, bytes, offset) {
  const old = previous || {rows:0, transactions:0, failures:0, bytes:0};
  if (old.bytes !== offset || bytes.length > MAX_LINE || row.index !== old.rows + 1) throw Error('Invalid protocol journal sequence');
  const meta = { version:1, rows:row.index, transactions:old.transactions + row.transactions.length,
    failures:old.failures + failuresOf(row).length, bytes:offset + bytes.length };
  const index = Buffer.alloc(SIZE);
  index.writeDoubleLE(offset);
  index.writeUInt32LE(bytes.length,8);
  index.writeUInt32LE(row.index,12);
  index.writeUInt32LE(old.transactions,16);
  index.writeUInt32LE(meta.transactions,20);
  index.writeUInt32LE(old.failures,24);
  index.writeUInt32LE(meta.failures,28);
  hash(bytes).copy(index,32);
  return {meta,index,position:old.rows * SIZE};
}

function appendIndex(dir, previous, row, bytes, offset, recover = false) {
  const {meta,index,position} = entryFor(previous,row,bytes,offset);
  const fd = checkedOpen(path.join(dir,INDEX),true);
  try {
    const length = fs.fstatSync(fd).size;
    // A crash can leave indexed rows ahead of the last snapshot; replay at the same offsets.
    if (length < position || (!recover && length !== position) || fs.writeSync(fd,index,0,SIZE,position) !== SIZE) throw Error('Invalid protocol index');
  } finally { fs.closeSync(fd); }
  return meta;
}

// Rebuild a missing derivative without replaying the commands or re-counting the checkpoint.
// Read one block at a time; a storage failure must not turn a valid run into an empty history.
function ensurePrefix(dir,meta) {
  if (!meta) return;
  const file = path.join(dir,INDEX);
  if (fs.existsSync(file)) {
    const stat=fs.lstatSync(file);
    if (!safeFile(stat)) throw Error('Unsafe protocol index');
    if (stat.size >= meta.rows * SIZE) return;
  }
  let journal, index;
  try {
    journal = checkedOpen(path.join(dir,JOURNAL));
    index = checkedOpen(file,true);
    let offset=0, tail=Buffer.alloc(0), previous;
    while (offset < meta.bytes) {
      const chunk = Buffer.alloc(Math.min(meta.bytes-offset,256*1024));
      if (fs.readSync(journal,chunk,0,chunk.length,offset) !== chunk.length) throw Error('Incomplete journal');
      offset += chunk.length;
      const block = tail.length ? Buffer.concat([tail,chunk]) : chunk;
      let start=0, end;
      while ((end=block.indexOf(10,start)) >= 0) {
        const line = block.subarray(start,end+1);
        const row = JSON.parse(line.toString('utf8'));
        if (!row.indexed || row.targetIndex !== 0) throw Error('Unexpected journal row');
        const entry = entryFor(previous,row,line,previous?.bytes || 0);
        if (fs.writeSync(index,entry.index,0,SIZE,entry.position) !== SIZE) throw Error('Incomplete index');
        previous = entry.meta;
        start=end+1;
      }
      tail=block.subarray(start);
      if (tail.length>MAX_LINE) throw Error('Invalid journal line');
    }
    if (tail.length || !previous || previous.rows !== meta.rows || previous.transactions !== meta.transactions ||
        previous.failures !== meta.failures || previous.bytes !== meta.bytes) throw Error('Mismatched journal');
    fs.fsyncSync(index);
  } finally {
    if (index != null) fs.closeSync(index);
    if (journal != null) fs.closeSync(journal);
  }
}

function flushIndex(dir) {
  const fd = checkedOpen(path.join(dir,INDEX),true);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function parseMeta(value) {
  if (value?.version !== 1 || ![value.rows,value.transactions,value.failures,value.bytes].every(integer) ||
      !value.rows || value.rows > 0xffffffff || value.transactions > 0xffffffff || value.failures > 0xffffffff) return null;
  return { version:1, rows:value.rows, transactions:value.transactions, failures:value.failures, bytes:value.bytes };
}

function openIndex(dir, value) {
  const meta = parseMeta(value);
  if (!meta) return null;
  const indexPath = path.join(dir,INDEX), journalPath = path.join(dir,JOURNAL);
  function inspect(file, min, exact) {
    const s = fs.lstatSync(file);
    if (!safeFile(s) || s.size < min || (exact && s.size !== min) || fs.realpathSync(file) !== file) throw Error('Missing protocol evidence');
    return s;
  }
  const expectedIndex = inspect(indexPath,meta.rows * SIZE,true), expectedJournal = inspect(journalPath,meta.bytes,false);
  function readAt(fd, old, offset, size) {
    if (!integer(offset) || !integer(size) || size > MAX_LINE || offset + size > old.size) throw Error('Invalid evidence offset');
    const data = Buffer.alloc(size);
    if (fs.readSync(fd,data,0,size,offset) !== size) throw Error('Missing protocol evidence');
    return data;
  }
  function page({offset=0,limit=20,round,txOnly=false,sampleStep,reverse=false}={}, rowsOnly=false) {
    if (!integer(offset) || !integer(limit) || limit < 1 || limit > 50 || (round != null && (!integer(round) || !round))) throw Error('Invalid evidence page');
    let indexFd, dataFd;
    try {
      indexFd = checkedOpen(indexPath); dataFd = checkedOpen(journalPath);
      for (const [fd, expected] of [[indexFd,expectedIndex],[dataFd,expectedJournal]]) {
        const s = fs.fstatSync(fd);
        if (s.ino !== expected.ino || s.dev !== expected.dev || s.size !== expected.size || s.mtimeMs !== expected.mtimeMs) throw Error('Stale protocol evidence');
      }
      const cache = new Map();
      function indexAt(i) {
        if (cache.has(i)) return cache.get(i);
        const b = readAt(indexFd,expectedIndex,i*SIZE,SIZE);
        if (b.readUInt32LE(12) !== i+1) throw Error('Invalid protocol row');
        const e={i,offset:b.readDoubleLE(),size:b.readUInt32LE(8),start:b.readUInt32LE(16),end:b.readUInt32LE(20),
          failureStart:b.readUInt32LE(24),failureEnd:b.readUInt32LE(28),hash:b.subarray(32)};
        cache.set(i,e);
        return e;
      }
      function find(position,key) {
        let lo=0,hi=meta.rows;
        while(lo<hi) { const i = Math.floor((lo+hi)/2); if(indexAt(i)[key] <= position) lo=i+1; else hi=i; }
        if (lo >= meta.rows) throw Error('Invalid protocol position');
        return indexAt(lo);
      }
      function load(e) {
        if (e.row) return e.row;
        const data = readAt(dataFd,expectedJournal,e.offset,e.size);
        if (!hash(data).equals(e.hash)) throw Error('Modified protocol evidence');
        const row = JSON.parse(data.toString('utf8'));
        if (row.index !== e.i + 1 || row.targetIndex !== 0 || !Array.isArray(row.transactions) ||
            row.transactions.length !== e.end-e.start) throw Error('Invalid protocol row');
        const transactions = row.transactions.map((t,i) => {
          const item = copyTransaction(t);
          if (!item || item.round !== row.index || item.targetIndex !== 0) throw Error('Invalid protocol transaction');
          return { ...item, ordinal:e.start+i };
        });
        const failures = failuresOf(row).map(f=>({ ...f, targetIndex:0,round:row.index,linked:[] }));
        const byStep = new Map(failures.map(f=>[JSON.stringify([f.stepId,occurrence(f)]),f.linked]));
        if (byStep.size) for (const tx of transactions) {
          byStep.get(JSON.stringify([tx.stepId,occurrence(tx)]))?.push(tx);
        }
        if (failures.length !== e.failureEnd-e.failureStart) throw Error('Invalid failure index');
        return e.row=rowsOnly ? { ...row,transactions } : {transactions, failures};
      }
      if (rowsOnly === 'failures') {
        const rows=[];
        if (!round || round > meta.rows) return rows;
        const anchor = indexAt(round-1);
        let position = reverse ? anchor.failureEnd-1 : anchor.failureStart;
        while (position >= 0 && position < meta.failures && rows.length < limit) {
          const entry = find(position,'failureEnd');
          if (position < entry.failureStart || position >= entry.failureEnd) throw Error('Invalid failure position');
          rows.push(load(entry));
          position = reverse ? entry.failureStart-1 : entry.failureEnd;
        }
        return rows;
      }
      if (rowsOnly) {
        const rows=[];
        for (let i=offset; i<Math.min(meta.rows,offset+limit); i++) rows.push(load(indexAt(i)));
        return rows;
      }
      const only = round && round<=meta.rows ? indexAt(round-1) : null;
      if (sampleStep) return only ? load(only).transactions.filter(t=>t.stepId===sampleStep) : [];
      const txCount = only ? only.end-only.start : round ? 0 : meta.transactions;
      const failureCount = only ? only.failureEnd-only.failureStart : round ? 0 : meta.failures;
      const transactions=[], failures=[];
      for (let j=offset;j<offset+limit && j<txCount;j++) {
        const e=only || find(j,'end');
        transactions.push(load(e).transactions[only ? j : j-e.start]);
      }
      if (!txOnly) for (let j=offset;j<offset+limit && j<failureCount;j++) {
        const e=only || find(j,'failureEnd');
        failures.push(load(e).failures[only ? j : j-e.failureStart]);
      }
      return {transactions,failures,transactionCount:txCount,failureCount};
    } finally {
      if (dataFd != null) fs.closeSync(dataFd);
      if (indexFd != null) fs.closeSync(indexFd);
    }
  }
  return {page: options=>page(options), rows:(offset,limit)=>page({offset,limit},true),
    failureRows:(round,reverse,limit=8)=>page({round,reverse,limit},'failures'),
    sample:(round,sampleStep)=>page({round,sampleStep}), transactionCount:meta.transactions, failureCount:meta.failures, rounds:meta.rows};
}

module.exports={INDEX, JOURNAL, MAX_LINE, appendIndex, flushIndex, ensurePrefix, parseMeta, openIndex};
