'use strict';
const {createHash}=require('node:crypto');
const fail=code=>{throw Object.assign(Error(code),{code});};
const valid=value=>typeof value==='string'&&value.length>0&&value.length<=1024&&!/\p{Cc}/u.test(value);

function binding(root,module,plan,index){
  const file=plan.files[index];
  const targets=plan.items.filter(row=>row.keyIndex===index).map(row=>[row.variant,row.packageName]);
  const context=['ide-signing-v1',root.file,root.ino,root.birth,module.path,module.dir,plan.id,plan.revision,
    index,file.file,file.identity,file.storeType,file.alias,file.fingerprint,file.distinct,targets];
  return createHash('sha256').update(JSON.stringify(context)).digest('hex');
}

async function available(storage){
  try{
    return !!storage&&storage.getSelectedStorageBackend?.()!=='basic_text'&&
      await storage.isAsyncEncryptionAvailable()===true;
  }catch{return false;}
}

async function seal(storage,root,module,plan,index,passwords){
  if(!await available(storage))fail('PLAN_ENCRYPTION_UNAVAILABLE');
  try{
    const {storePassword,keyPassword}=passwords;
    const json=JSON.stringify({scope:binding(root,module,plan,index),storePassword,keyPassword});
    const data=await storage.encryptStringAsync(json);
    if(!Buffer.isBuffer(data)||data.length<=Buffer.byteLength(json)||data.length>24576)fail('PLAN_ENCRYPTION');
    return data.toString('base64');
  }catch{fail('PLAN_ENCRYPTION');}
}

async function open(storage,root,module,plan,index){
  try{
    if(!await available(storage))fail('PLAN_DECRYPT');
    const data=Buffer.from(plan.files[index].sealed,'base64');
    const {result}=await storage.decryptStringAsync(data);
    const {scope,storePassword,keyPassword}=JSON.parse(result);
    if(scope!==binding(root,module,plan,index)||!valid(storePassword)||!valid(keyPassword))fail('PLAN_DECRYPT');
    return {storePassword,keyPassword};
  }catch{fail('PLAN_DECRYPT');}
}

module.exports={available,seal,open};
