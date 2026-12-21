'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {deflateSync,inflate}=require('node:zlib');
const {promisify}=require('node:util');
const {durationLimits,traceAnomaly}=require('./performance-trace-anomaly.mjs');

const BLOCK=100,MAX_BLOCK=256*1024,RESERVE=64*1024*1024;
const inflatePage=promisify(inflate);
const kinds=['drop','io','memory',...Object.keys(durationLimits)];
const INDEX_FILES=Object.freeze(['all',...kinds].flatMap(name=>[name+'.pages',name+'.offsets']));
const invalid=()=>{throw Object.assign(Error('invalid'),{code:'invalid'});};

function write(fd,bytes) {
  for(let at=0;at<bytes.length;){
    const n=fs.writeSync(fd,bytes,at,bytes.length-at);
    if(!n)throw Error('storage');
    at+=n;
  }
}

// Worker only. Each stream stores independent compressed blocks followed via
// a fixed-width directory of end offsets. Keep at most one block per stream;
// filtering a rare anomaly never requires scanning the global stream.
function createIndexWriter(dir) {
  const streams=new Map(),handles=[];
  let failed=false,legacy,allowance=0;
  function open(name){
    const fd=fs.openSync(path.join(dir,name),'wx',0o600);
    handles.push(fd);
    return fd;
  }
  function stream(name) {
    if(!streams.has(name)){
      const pages=open(name+'.pages'),offsets=open(name+'.offsets');
      write(offsets,Buffer.alloc(8));
      streams.set(name,{pages,offsets,rows:[],end:0,total:0});
    }
    return streams.get(name);
  }
  function flush(part){
    if(!part.rows.length)return;
    const bytes=deflateSync('['+part.rows.join(',')+']',{level:1});
    if(bytes.length>MAX_BLOCK)invalid();
    if(allowance<bytes.length+8){
      const disk=fs.statfsSync(dir);
      allowance=Math.min(4*1024*1024,disk.bavail*disk.bsize-RESERVE);
      if(allowance<bytes.length+8)throw Error('storage');
    }
    allowance-=bytes.length+8;
    write(part.pages,bytes);
    part.end+=bytes.length;
    const position=Buffer.allocUnsafe(8);
    position.writeDoubleLE(part.end);
    write(part.offsets,position);
    part.rows.length=0;
  }
  function append(part,text) {
    part.rows.push(text);
    part.total++;
    if(part.rows.length===BLOCK)flush(part);
  }
  function close() {
    for(const fd of handles.splice(0))try {fs.closeSync(fd);}catch{failed=true;}
  }
  function add(event,recovered=false) {
    if(failed)return;
    try {
      if(!kinds.includes(event.kind))invalid();
      if(!streams.size&&(!path.isAbsolute(dir)||fs.realpathSync(dir)!==path.resolve(dir)))invalid();
      legacy??=recovered;
      if(legacy!==recovered)invalid();
      const text=JSON.stringify(event);
      if(Buffer.byteLength(text)>2048)invalid();
      append(stream('all'),text);
      append(stream(event.kind),text);
    }catch{
      // Indexes are disposable. Disk errors must not become parser gaps.
      failed=true;
      close();
    }
  }
  function finish(summary) {
    if(failed)return false;
    try {
      if(summary){
        if(legacy!=null&&legacy!==Boolean(summary.recoveredLineEndings))invalid();
        for(const kind of kinds)if((streams.get(kind)?.total||0)!==(summary.anomalyCounts[kind]||0))invalid();
      }
      for(const part of streams.values())flush(part);
    }catch{failed=true;}
    finally{close();}
    return !failed;
  }
  return {add,finish,close};
}

async function checkedOpen(file) {
  const stat=await fs.promises.lstat(file);
  if(!stat.isFile()||stat.nlink!==1||await fs.promises.realpath(file)!==file)invalid();
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    const opened=await handle.stat();
    if(!opened.isFile()||opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size!==stat.size)invalid();
    return handle;
  }catch(error){await handle.close();throw error;}
}

async function read(handle,position,size) {
  const data=Buffer.allocUnsafe(size);
  for(let at=0;at<size;){
    const {bytesRead}=await handle.read(data,at,size-at,position+at);
    if(!bytesRead)invalid();
    at+=bytesRead;
  }
  return data;
}

// The main process reads at most two adjacent blocks, using asynchronous I/O
// and zlib. Bound both compressed and decompressed input for damaged indexes.
async function readIndexPage(dir,kind,offset,limit) {
  if((kind!==''&&!kinds.includes(kind))||!Number.isSafeInteger(offset)||offset<0||
      !Number.isInteger(limit)||limit<1||limit>BLOCK||!path.isAbsolute(dir))invalid();
  const first=Math.floor(offset/BLOCK),skip=offset%BLOCK;
  const result=[];
  for await(const rows of indexBlocks(dir,kind,first,Math.ceil((skip+limit)/BLOCK)))result.push(...rows);
  return result.slice(skip,skip+limit);
}

// A full evidence scan reuses two checked handles for all blocks, keeping
// only one decoded page in the worker. Never load the entire offset table.
async function* indexBlocks(dir,kind,first,limit) {
  const base=path.resolve(dir,kind||'all');
  let positions,pages;
  try {
    positions=await checkedOpen(base+'.offsets');
    const {size}=await positions.stat();
    if(size<8||size%8)invalid();
    const blocks=Math.min(size/8-1-first,limit);
    if(blocks<=0)return;
    pages=await checkedOpen(base+'.pages');
    let pointers;
    for(let i=0;i<blocks;i++){
      const at=i%256;
      if(!at)pointers=await read(positions,(first+i)*8,(Math.min(256,blocks-i)+1)*8);
      const start=pointers.readDoubleLE(at*8),end=pointers.readDoubleLE((at+1)*8);
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end-start>MAX_BLOCK)invalid();
      const raw=await inflatePage(await read(pages,start,end-start),{maxOutputLength:MAX_BLOCK});
      const rows=JSON.parse(raw.toString('utf8'));
      if(!Array.isArray(rows)||!rows.length||rows.length>BLOCK||rows.length<BLOCK&&first+i<size/8-2)invalid();
      for(const row of rows){
        if(!kinds.includes(row?.kind)||kind&&row.kind!==kind||!Number.isSafeInteger(row.offset)||row.offset<0||
            !Number.isSafeInteger(row.pid)||row.pid<=0||!Number.isFinite(row.startMs)||!Number.isFinite(row.endMs)||
            row.startMs<0||row.endMs<row.startMs||!Number.isFinite(row.durationMs)||
            !traceAnomaly(row.kind,row.durationMs,row))invalid();
      }
      yield rows;
    }
  }catch(error){
    if(error.code==='ENOENT')return;
    invalid();
  }finally{await Promise.all([positions?.close(),pages?.close()]);}
}

function scanAnomalies(dir) {
  return indexBlocks(dir,'',0,Infinity);
}
module.exports={createIndexWriter,readIndexPage,scanAnomalies,INDEX_FILES};
