'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {scan}=require('./desk-ide-index.cjs');
const fail=code=>{throw Object.assign(Error(code),{code});};

async function inspect(root,file){
  if(!file||path.isAbsolute(file)||file.includes(':')||file.split(/[\\/]/).some(part=>!part||part==='..'||part==='.'))fail('SOURCE');
  const absolute=path.resolve(root,file);
  if(!absolute.startsWith(root+path.sep)||await fs.realpath(absolute).catch(()=>null)!==absolute)fail('SOURCE');
  const stat=await fs.lstat(absolute);
  if(!stat.isFile()||stat.nlink!==1)fail('SOURCE');
  return {absolute,stamp:[stat.ino,stat.dev,stat.ctimeMs,stat.mtimeMs,stat.size].join(':')};
}

// Keep trace lookups separate from the editor's search tokens. Opening a
// location never changes the active build project or reads file contents.
function createTraceLookup(){
  const locations=new Map();
  async function find(book,{root,text},signal,guard){
    if(typeof root!=='string'||typeof text!=='string'||!text.trim()||text.length>8192)fail('INVALID');
    const record=await book.resolve(root);
    guard();
    const result=await scan(record.file,text,signal);
    guard();
    const matches=[];
    for(const row of result.matches.slice(0,12)){
      const file=await inspect(record.file,row.file).catch(()=>null);
      guard();
      if(!file)continue;
      matches.push(row);
      locations.set(row.token,{record,row,stamp:file.stamp});
      if(locations.size>48)locations.delete(locations.keys().next().value);
    }
    return {matches,partial:result.partial||result.matches.length!==matches.length};
  }
  async function open(book,token){
    const location=locations.get(token);
    if(!location)fail('STALE');
    const {record,row,stamp}=location;
    if(await book.resolve(record.file)!==record)fail('STALE');
    const file=await inspect(record.file,row.file);
    if(file.stamp!==stamp)fail('STALE');
    return {file:file.absolute,row};
  }
  return {find,open};
}
module.exports={createTraceLookup};
