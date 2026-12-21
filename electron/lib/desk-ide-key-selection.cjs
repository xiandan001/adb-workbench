'use strict';
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const fail=code=>{throw Object.assign(Error(code),{code});};
const field=value=>typeof value==='string'&&value.length>0&&value.length<=1024&&!/[\p{Cc}]/u.test(value);

function password(value){
  if(!field(value))fail('KEYSTORE_PASSWORD');
  return value;
}

async function metadata(file,code){
  if(typeof file!=='string'||!path.isAbsolute(file)||/^[\\/]{2}/.test(file)||!/\.(?:jks|keystore)$/i.test(file)||
    process.platform==='win32'&&!/^[a-z]:[\\/][^:]*$/i.test(file))fail(code);
  const stat=await fs.lstat(file).catch(()=>null);
  if(!stat?.isFile()||stat.nlink!==1||await fs.realpath(file).catch(()=>null)!==file)fail(code);
  return {file,ino:stat.ino,mtime:stat.mtimeMs,size:stat.size};
}
async function unchanged(item){
  const stat=await metadata(item.file,'EXTERNAL_CHANGED');
  if(stat.ino!==item.ino||stat.mtime!==item.mtime||stat.size!==item.size)fail('EXTERNAL_CHANGED');
}

// Renderer requests use tokens only. Descriptors are for host-owned plans.
function createKeySelection({chooseKeystore,keystore}){
  const selected=new Map();
  let generation=0;
  const clear=()=>{generation++;selected.clear();};
  const release=token=>selected.delete(token);
  function current(input,root){
    const item=selected.get(input?.token);
    if(!item||item.root!==root)fail('EXTERNAL_CHANGED');
    return item;
  }
  function register(item,opened,guard){
    guard();
    if(opened!==generation)fail('EXTERNAL_CHANGED');
    if(selected.size>=1024)fail('BUSY');
    const token=randomUUID();
    selected.set(token,item);
    return {name:path.basename(item.file),token};
  }
  async function choose(root,guard){
    const opened=generation;
    if(selected.size>=1024)fail('BUSY');
    const file=await chooseKeystore();
    if(!file)return {cancelled:true};
    const item={root,...await metadata(file,'KEYSTORE')};
    return {keystore:register(item,opened,guard)};
  }
  async function inspect(input,config,signal,guard){
    const item=current(input,config.root);
    item.checked=null;
    await unchanged(item);
    guard();
    if(current(input,config.root)!==item)fail('EXTERNAL_CHANGED');
    const api=keystore||require('./desk-ide-keystore.cjs');
    const {identity,storeType,aliases,certificates}=await api.inspectKeystore({file:item.file,storePassword:password(input.storePassword),
      studio:config.studio?.file,root:config.root.file,signal});
    guard();
    if(current(input,config.root)!==item)fail('EXTERNAL_CHANGED');
    item.checked={identity,storeType,certificates,aliases:aliases.map(({alias,fingerprint})=>({alias,fingerprint}))};
    return {aliases:aliases.map(entry=>entry.alias)};
  }
  function describe(input,root){
    const item=current(input,root);
    const entry=item.checked?.aliases.find(value=>value.alias===input.alias);
    if(!entry)fail('EXTERNAL_CHANGED');
    return {file:item.file,identity:item.checked.identity,storeType:item.checked.storeType,
      alias:entry.alias,fingerprint:entry.fingerprint};
  }
  async function restore(descriptor,root,guard){
    const opened=generation;
    if(selected.size>=1024)fail('BUSY');
    if(!root||!descriptor||Object.keys(descriptor).length!==5||
      !['alias','file','fingerprint','identity','storeType'].every(key=>Object.hasOwn(descriptor,key)))fail('EXTERNAL_CHANGED');
    const {file,identity,storeType,alias,fingerprint}=descriptor;
    if(!field(alias)||!field(identity)||!['JKS','PKCS12'].includes(storeType)||
      typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint))fail('EXTERNAL_CHANGED');
    guard();
    const item={root,...await metadata(file,'EXTERNAL_CHANGED')};
    const api=keystore||require('./desk-ide-keystore.cjs');
    try { if(await api.verifyKeystore({file,identity})===false)fail('EXTERNAL_CHANGED'); }
    catch { fail('EXTERNAL_CHANGED'); }
    await unchanged(item);
    item.checked={identity,storeType,aliases:[{alias,fingerprint}]};
    return {...register(item,opened,guard),alias};
  }
  function take(input,root){
    return {...describe(input,root),storePassword:password(input.storePassword),
      keyPassword:password(input.keyPassword??input.storePassword)};
  }
  // Only the host may associate an inspected picker handle with a saved plan.
  const bind=(input,root,ref)=>{current(input,root).plan=ref;};
  const reference=(input,root)=>current(input,root).plan;
  const certificate=(input,root)=>current(input,root).checked?.certificates?.find(entry=>entry.alias===input.alias);
  return {choose,inspect,describe,restore,take,release,clear,bind,reference,certificate};
}
module.exports={createKeySelection};
