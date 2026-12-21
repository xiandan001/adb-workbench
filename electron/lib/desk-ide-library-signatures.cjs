'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const fail=code=>{throw Object.assign(Error(code),{code});};
const idOf=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const limit=256;

// Never copy a plan's encrypted password or password options into the library.
function descriptor({file,identity,alias,fingerprint,storeType}){
  if(!hex(fingerprint)||!['JKS','PKCS12'].includes(storeType)||
    ![file,alias,identity].every(value=>typeof value==='string'&&value.length>0&&!/\p{Cc}/u.test(value))||
    !path.isAbsolute(file)||!/\.(?:jks|keystore)$/i.test(file)||alias.length>1024||identity.length>1024)fail('KEYSTORE');
  return {file,identity,alias,fingerprint,storeType};
}
const keyId=key=>idOf('external',key.file,key.identity,key.alias,key.fingerprint);
const dates=({validFrom,validTo})=>Number.isSafeInteger(validFrom)&&Number.isSafeInteger(validTo)&&
  validFrom<validTo&&validTo<8640000000000000&&validFrom>-8640000000000000?{validFrom,validTo}:{};

async function favorites(file){
  const saved=new Map();
  const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')fail('PLAN_STORAGE');});
  if(!stat)return saved;
  try{
    if(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024||await fs.realpath(file)!==file)fail('PLAN_STORAGE');
    const data=JSON.parse(await fs.readFile(file,'utf8'));
    if(data.version!==1||!Array.isArray(data.rows)||data.rows.length>limit)fail('PLAN_STORAGE');
    for(const row of data.rows){
      if(!hex(row.id))fail('PLAN_STORAGE');
      const key=row.key&&descriptor(row.key);
      if(key&&keyId(key)!==row.id)fail('PLAN_STORAGE');
      saved.set(row.id,{id:row.id,key,...dates(row)});
    }
  }catch{fail('PLAN_STORAGE');}
  return saved;
}

async function catalog({plans,getProjects},context,history,saved){
  const {config,project,guard}=context;
  const entries=new Map(),usage=new Map(),certs=new Map(),latest=new Map();
  function used(root,signer){
    if(!signer.fingerprint)return;
    const fp=signer.fingerprint;
    if(!usage.has(fp))usage.set(fp,new Set());
    if(root)usage.get(fp).add(root);
    if(dates(signer).validTo)certs.set(fp,dates(signer));
  }
  for(const row of history){
    used(row.root,row);
    if(row.externalAlias)continue;
    const id=idOf('project',row.root,row.module,row.signingConfig);
    if(!latest.has(id))latest.set(id,row);
  }
  function external(key,root){
    const id=keyId(key);
    used(root,key);
    if(!entries.has(id))entries.set(id,{id,key,name:path.basename(key.file),fingerprint:key.fingerprint,alias:key.alias});
  }
  for(const row of saved.values())if(row.key){
    external(row.key);
    used(null,{fingerprint:row.key.fingerprint,...dates(row)});
  }
  const projects=new Map((await getProjects()).map(info=>[info.root,info.modules]));
  if(config.root&&project)projects.set(config.root.file,project.modules);
  let partial=false;
  for(const [root,modules] of projects){
    for(const module of modules||[]){
      guard();
      for(const signingConfig of ['',...module.signingConfigs||[]]){
        const id=idOf('project',root,module.path,signingConfig);
        const last=latest.get(id);
        entries.set(id,{id,root,modulePath:module.path,signingConfig,
          fingerprint:last?.fingerprint,variant:last?.variant,date:last?.date});
      }
      try{
        for(const key of await plans.signers(root,module.path))external(descriptor(key),root);
      }catch{partial=true;}
    }
  }
  guard();
  function visible({id,name,alias,root,modulePath,signingConfig,variant,date,fingerprint}){
    return {id,name,alias,root,modulePath,signingConfig,variant,date,fingerprint,
      projects:[...(usage.get(fingerprint)||[])],favorite:saved.has(id),...certs.get(fingerprint)};
  }
  const rows=Array.from(entries.values(),visible).sort((a,b)=>Number(b.favorite)-Number(a.favorite));
  return {entries,rows,partial};
}

async function signatures(options,context,request,history){
  const {settings,keys,checkIdentity}=options;
  const {config,guard,busy}=context;
  const {op,id}=request;
  if(!['signatures','use','pin','unpin','import'].includes(op))fail('INVALID');
  const file=path.join(path.dirname(settings),'ide-favorite-signatures.json');
  const saved=await favorites(file);
  guard();
  const save=async()=>{
    const json=JSON.stringify({version:1,rows:[...saved.values()]});
    if(saved.size>limit||Buffer.byteLength(json)>2*1024*1024)fail('PLAN_STORAGE');
    guard();
    await atomicWriteAsync(file,json);
    return {};
  };
  if(op==='unpin'){
    if(!saved.delete(id))fail('STALE');
    return save();
  }
  if(op==='import'||op==='use'){
    if(busy)fail('BUSY');
    if(!config.root||config.root.file!==request.root)fail('PROJECT');
    await checkIdentity(config.root);
    guard();
  }
  if(op==='import'){
    const key=descriptor(keys.describe(request,config.root));
    const certificate=keys.certificate(request,config.root);
    if(!certificate||certificate.fingerprint!==key.fingerprint)fail('EXTERNAL_CHANGED');
    const id=keyId(key);
    saved.set(id,{id,key,...dates(certificate)});
    return save();
  }
  const {entries,rows,partial}=await catalog(options,context,history,saved);
  if(op==='signatures')return {items:rows,partial};
  const row=entries.get(id);
  if(!row)fail('STALE');
  if(op==='pin'){
    saved.set(id,{id,key:row.key,...dates(rows.find(value=>value.id===id))});
    return save();
  }
  if(row.key){
    const ref=await keys.restore(row.key,config.root,guard);
    return {external:{...ref,aliases:[ref.alias],restored:true}};
  }
  if(row.root!==config.root.file)fail('PROJECT');
  const module=context.project?.modules.find(value=>value.path===row.modulePath);
  if(!module||row.signingConfig&&!module.signingConfigs?.includes(row.signingConfig))fail('SIGNING');
  return {modulePath:row.modulePath,signingConfig:row.signingConfig};
}

module.exports={signatures};
