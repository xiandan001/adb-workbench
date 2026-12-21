'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {recentLines}=require('./ai-workspace-limits.cjs');

const DATA='events.bin',INDEX='events.idx',MAX_BYTES=350*1024,RESERVE=64*1024*1024;
// Fixed-width directory: payload size, row count, boundary times and offsets,
// payload digest, next entry digest. The root stays in the frozen preview.
const HEADER=104,HASH=40,NEXT=72;
const sha=bytes=>createHash('sha256').update(bytes).digest();
const fail=(code='changed')=>{throw Object.assign(Error(code),{code});};
const safeDir=dir=>typeof dir==='string'&&path.isAbsolute(dir)&&path.resolve(dir)===dir&&path.dirname(dir)!==dir;

function write(fd,buffer,position=null) {
  for(let at=0;at<buffer.length;){
    const n=fs.writeSync(fd,buffer,at,buffer.length-at,position===null?null:position+at);
    if(!n)fail('storage');
    at+=n;
  }
}

// Worker only. The reverse pass reads one small header at a time, not the
// event data. Its hash chain authenticates each forward read before release.
function seal(index,parts,total,check) {
  const span=Math.ceil(parts/(recentLines-1)),lines=[];
  const header=Buffer.alloc(HEADER);
  let next=Buffer.alloc(32),end=total,tail,last;
  for(let i=parts-1;i>=0;i--){
    check();
    if(fs.readSync(index,header,0,HEADER,i*HEADER)!==HEADER)fail('storage');
    next.copy(header,NEXT);
    write(index,next,i*HEADER+NEXT);
    next=sha(header);
    if(i===parts-1||(i+1)%span===0){
      last=i+1;
      tail={end,ms:header.readDoubleLE(16),offset:header.readDoubleLE(32)};
    }
    end-=header.readUInt32LE(4);
    if(i%span===0)lines.push(`parts=${i+1}..${last} A${end+1}..A${tail.end} relativeMs=${header.readDoubleLE(8)}..${tail.ms} offsetBytes=${header.readDoubleLE(24)}..${tail.offset}`);
  }
  if(end!==0)fail();
  return {lines:lines.reverse(),sha256:next.toString('hex')};
}

function createSpoolWriter(dir,check=()=>{}) {
  let data,index,parts=0,bytes=0,total=0,size=0;
  const records=[];
  function close(){
    for(const fd of [data,index])if(fd!==undefined)try{fs.closeSync(fd);}catch{/* already failed */}
    data=index=undefined;
  }
  try {
    if(!safeDir(dir)||fs.realpathSync(dir)!==dir)fail('storage');
    data=fs.openSync(path.join(dir,DATA),'wx',0o600);
    index=fs.openSync(path.join(dir,INDEX),'wx+',0o600);
  }catch{close();fail('storage');}
  function flush(){
    check();
    const disk=fs.statfsSync(dir);
    if(disk.bavail*disk.bsize<RESERVE+size+HEADER)fail('storage');
    const payload=Buffer.from(records.join(';'));
    const first=records[0].split(','),last=records.at(-1).split(',');
    if(payload.length!==size||first[0]!=='A'+(total+1)||last[0]!=='A'+(total+records.length))fail();
    const header=Buffer.alloc(HEADER);
    header.writeUInt32LE(size);
    header.writeUInt32LE(records.length,4);
    header.writeDoubleLE(Number(first[2]),8);
    header.writeDoubleLE(Number((Number(last[2])+Number(last[3])).toFixed(3)),16);
    header.writeDoubleLE(Number(first[5]),24);
    header.writeDoubleLE(Number(last[5]),32);
    sha(payload).copy(header,HASH);
    write(data,payload);
    write(index,header);
    parts++;
    bytes+=size;
    total+=records.length;
    records.length=size=0;
  }
  function add(record){
    // The producer emits only numeric fields and allowlisted ASCII codes.
    if(record.length>MAX_BYTES)fail();
    if(size&&size+1+record.length>MAX_BYTES)flush();
    size+=record.length+(size?1:0);
    records.push(record);
  }
  function finish(){
    try {
      if(size)flush();
      const {lines,sha256}=seal(index,parts,total,check);
      return {lines,spool:{parts,bytes,total,sha256}};
    }finally{close();}
  }
  return {add,finish,close};
}

async function openChecked(file,size) {
  const stat=await fs.promises.lstat(file);
  if(!stat.isFile()||stat.nlink!==1||stat.size!==size||await fs.promises.realpath(file)!==file)fail();
  const fd=await fs.promises.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    const actual=await fd.stat();
    if(actual.dev!==stat.dev||actual.ino!==stat.ino||actual.nlink!==1||actual.size!==size)fail();
    return fd;
  }catch(error){await fd.close();throw error;}
}

async function read(fd,size) {
  const buffer=Buffer.allocUnsafe(size);
  for(let at=0;at<size;){
    const {bytesRead}=await fd.read(buffer,at,size-at,null);
    if(!bytesRead)fail();
    at+=bytesRead;
  }
  return buffer;
}

async function* readParts(dir,spool,{signal}={}) {
  let data,table;
  try {
    if(signal?.aborted)fail('cancelled');
    const {bytes,parts,total,sha256}=spool;
    if(!safeDir(dir)||![bytes,parts,total].every(v=>Number.isSafeInteger(v)&&v>0)||
      parts>total||parts>bytes||!Number.isSafeInteger(parts*HEADER)||!/^[a-f0-9]{64}$/.test(sha256))fail();
    table=await openChecked(path.join(dir,INDEX),parts*HEADER);
    data=await openChecked(path.join(dir,DATA),bytes);
    let expected=Buffer.from(sha256,'hex'),seen=0,position=0;
    for(let index=0;index<parts;index++){
      if(signal?.aborted)fail('cancelled');
      const header=await read(table,HEADER);
      if(!sha(header).equals(expected))fail();
      const length=header.readUInt32LE(),count=header.readUInt32LE(4);
      if(!length||length>MAX_BYTES||!count||count>length)fail();
      const payload=await read(data,length);
      if(!sha(payload).equals(header.subarray(HASH,NEXT)))fail();
      expected=header.subarray(NEXT);
      const start=seen+1;
      seen+=count;
      position+=length;
      if(index===parts-1){
        if(seen!==total||position!==bytes||!expected.equals(Buffer.alloc(32)))fail();
      } else if(seen>=total||position>=bytes)fail();
      if(signal?.aborted)fail('cancelled');
      yield {index,text:payload.toString('utf8'),start,end:seen};
    }
  }catch(error){
    fail(signal?.aborted||error.code==='cancelled'?'cancelled':'changed');
  }finally{await Promise.all([data?.close(),table?.close()]);}
}

async function verifySpool(dir,spool,options) {
  for await(const part of readParts(dir,spool,options))void part;
  return true;
}

async function discardSpool(dir) {
  if(!safeDir(dir))return;
  const stat=await fs.promises.lstat(dir).catch(()=>null);
  if(!stat?.isDirectory()||stat.isSymbolicLink()||await fs.promises.realpath(dir).catch(()=>null)!==dir)return;
  for(const name of [DATA,INDEX])await fs.promises.unlink(path.join(dir,name)).catch(()=>{});
  await fs.promises.rmdir(dir).catch(()=>{});
}

module.exports={createSpoolWriter,readParts,verifySpool,discardSpool};
