'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');

// Profiles contain approval records and public pins. Keep them in a separate
// device-bound vault; a read failure must never create a new trust decision.
function vault(root,safeStorage){
  const secure=()=>safeStorage?.isEncryptionAvailable?.() && safeStorage.getSelectedStorageBackend?.()!=='basic_text';
  function file(name){
    if(!/^[a-z0-9-]{1,180}$/.test(name))throw Error('LAB_STORAGE');
    return path.join(root,name+'.v1');
  }
  async function get(name){
    const target=file(name);
    try {
      const info=await fs.lstat(target);
      if(!secure()||!info.isFile()||info.nlink!==1||info.size>32*1024*1024)throw Error();
      const record=JSON.parse(safeStorage.decryptString(await fs.readFile(target)));
      if(record.key!==name||record.version!==1)throw Error();
      return record.value;
    }catch(error){
      if(error.code==='ENOENT')return null;
      throw Error('LAB_STORAGE');
    }
  }
  async function put(name,value){
    try{
      if(!secure())throw Error();
      await fs.mkdir(root,{recursive:true,mode:0o700});
      if(!(await fs.lstat(root)).isDirectory())throw Error();
      const encrypted=safeStorage.encryptString(JSON.stringify({version:1,key:name,value}));
      if(encrypted.length>32*1024*1024)throw Error();
      await atomicWriteAsync(file(name),encrypted);
    }catch{throw Error('LAB_STORAGE');}
  }
  return {get,put};
}
module.exports={vault};
