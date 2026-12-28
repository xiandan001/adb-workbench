'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');

const maxBytes=16*1024*1024;
const maxPlans=128;
const pending=new Map();
const fail=(code='PLAN')=>{throw Object.assign(Error(code),{code});};
const text=(value,max)=>typeof value==='string'&&value.length>0&&value.length<=max&&!/\p{Cc}/u.test(value);
const local=file=>text(file,32767)&&path.isAbsolute(file)&&!/^[\\/]{2}/.test(file)&&
  (process.platform!=='win32'||/^[a-z]:[\\/][^:]+$/i.test(file));
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const summary=({id,name,revision,updated,items,autoPull})=>({id,name,revision,updated,count:items.length,autoPull});

function fields(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||
    ![Object.prototype,null].includes(Object.getPrototypeOf(value))||
    Object.keys(value).some(key=>!keys.includes(key)))fail();
}

// Descriptors are supplied by the host. The store never opens the referenced
// file and accepts only an opaque encrypted envelope, not password fields.
function descriptor(value){
  fields(value,['file','identity','storeType','alias','fingerprint','distinct','sealed']);
  const {file,identity,storeType,alias,fingerprint,distinct,sealed}=value;
  if(!local(file)||!/\.(jks|keystore)$/i.test(file)||!text(identity,1024)||!text(alias,1024)||
    !['JKS','PKCS12'].includes(storeType)||typeof distinct!=='boolean'||
    typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint))fail();
  const result={file,identity,storeType,alias,fingerprint,distinct};
  if(Object.hasOwn(value,'sealed')){
    if(!text(sealed,32768)||Buffer.from(sealed,'base64').toString('base64')!==sealed)fail();
    result.sealed=sealed;
  }
  return result;
}

function plan(value,stored=false){
  fields(value,stored?['id','name','revision','updated','items','files','approval','autoPull']:['id','name','revision','items','files','autoPull']);
  const {id,revision,updated,items,files,autoPull=false}=value;
  if(typeof autoPull!=='boolean')fail();
  if(!text(value.name,256)||!text(value.name.trim(),64))fail('PLAN_NAME');
  const name=value.name.trim();
  if(id!==undefined&&!uuid(id)||revision!==undefined&&!uuid(revision)||id===undefined&&revision!==undefined)fail();
  if(stored&&(!uuid(id)||!uuid(revision)||!Number.isSafeInteger(updated)||updated<1||name!==value.name))fail();
  if(!Array.isArray(items)||!items.length||items.length>1024||!Array.isArray(files)||files.length>items.length)fail();
  const variants=new Set(),used=new Set();
  const rows=Array.from(items,item=>{
    fields(item,['variant','packageName','signingConfig','keyIndex']);
    const {variant,packageName,signingConfig,keyIndex}=item;
    if(!text(variant,100)||!/^[A-Za-z]\w*$/.test(variant)||variants.has(variant)||
      packageName!==''&&(!text(packageName,200)||!/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(packageName))||
      signingConfig!==''&&(!text(signingConfig,64)||!/^[A-Za-z_][\w-]*$/.test(signingConfig)))fail();
    variants.add(variant);
    const row={variant,packageName,signingConfig};
    if(Object.hasOwn(item,'keyIndex')){
      if(signingConfig||!Number.isInteger(keyIndex)||keyIndex<0||keyIndex>=files.length)fail();
      used.add(keyIndex);
      row.keyIndex=keyIndex;
    }
    return row;
  });
  if(used.size!==files.length)fail();
  const result={id,name,revision,updated,items:rows,files:Array.from(files,descriptor),autoPull};
  if(stored&&typeof value.approval==='string'&&/^[a-f0-9]{64}$/.test(value.approval))result.approval=value.approval;
  return result;
}

async function read(file,root,modulePath){
  const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(!stat)return [];
  if(!stat.isFile()||stat.nlink!==1||stat.size>maxBytes||await fs.realpath(file)!==file)fail();
  const handle=await fs.open(file,'r');
  try{
    const opened=await handle.stat();
    if(stat.dev!==opened.dev||stat.ino!==opened.ino||stat.size!==opened.size)fail();
    const bytes=Buffer.allocUnsafe(stat.size+1);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    if(offset!==stat.size)fail();
    const data=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes.subarray(0,offset)));
    fields(data,['version','root','module','plans']);
    if(data.version!==1||data.root!==root||data.module!==modulePath||
      !Array.isArray(data.plans)||data.plans.length>maxPlans)fail();
    const rows=data.plans.map(row=>plan(row,true));
    if(new Set(rows.map(row=>row.id)).size!==rows.length||
      new Set(rows.map(row=>row.name.toLowerCase())).size!==rows.length)fail();
    return rows;
  }finally{await handle.close();}
}

// Serialize read/compare/write per scope across all controllers in this host.
async function serialized(file,operation){
  const next=(pending.get(file)||Promise.resolve()).catch(()=>{}).then(operation);
  pending.set(file,next);
  try{return await next;}
  finally{if(pending.get(file)===next)pending.delete(file);}
}

function createPlanStore(settings){
  if(!local(settings))fail('PLAN_STORAGE');
  const parent=path.dirname(settings);
  const dir=path.join(parent,'ide-build-plans');
  async function access(root,modulePath,update,operation){
    if(!local(root)||path.dirname(root)===root||!text(modulePath,241)||
      (modulePath!==':'&&!/^(?::[A-Za-z0-9_][\w.-]{0,63}){1,8}$/.test(modulePath)))fail();
    const scope=createHash('sha256').update(JSON.stringify([root,modulePath])).digest('hex');
    const file=path.join(dir,scope+'.json');
    return serialized(file,async()=>{
      let rows;
      try{
        if(await fs.realpath(parent)!==parent)fail();
        if(update)await fs.mkdir(dir,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
        const stat=await fs.lstat(dir).catch(error=>{if(error.code!=='ENOENT')throw error;});
        if(stat&&(!stat.isDirectory()||await fs.realpath(dir)!==dir))fail();
        rows=stat?await read(file,root,modulePath):[];
      }catch{fail('PLAN_STORAGE');}
      const result=await operation(rows);
      if(update){
        try{
          const json=JSON.stringify({version:1,root,module:modulePath,plans:rows});
          if(rows.length>maxPlans||Buffer.byteLength(json)>maxBytes)fail();
          await atomicWriteAsync(file,json);
        }catch{fail('PLAN_STORAGE');}
      }
      return result;
    });
  }
  function find(rows,id){
    if(!uuid(id))fail();
    const index=rows.findIndex(row=>row.id===id);
    if(index<0)fail('PLAN_STALE');
    return index;
  }
  function retire(rows,id,revision){
    const index=find(rows,id);
    if(rows[index].revision!==revision)fail('PLAN_STALE');
    return rows.splice(index,1)[0];
  }
  async function save(root,modulePath,value,prepare){
    const next=plan(value);
    return access(root,modulePath,true,async rows=>{
      const previous=next.id&&retire(rows,next.id,next.revision);
      if(rows.some(row=>row.name.toLowerCase()===next.name.toLowerCase()))fail('PLAN_DUPLICATE');
      next.id??=randomUUID();
      next.revision=randomUUID();
      next.updated=Date.now();
      // Bind encrypted entries to the final revision before the single atomic write.
      if(prepare)await prepare(next);
      // Renaming or re-saving the same targets rotates the revision and may
      // re-encrypt passwords, but does not change the approved Gradle actions.
      if(previous?.approval&&previous.autoPull===next.autoPull&&JSON.stringify(previous.items)===JSON.stringify(next.items)&&
          previous.files.length===next.files.length&&previous.files.every((file,i)=>
            ['file','identity','storeType','alias','fingerprint'].every(key=>file[key]===next.files[i][key]))){
        next.approval=previous.approval;
      }
      rows.unshift(next);
      return summary(next);
    });
  }
  return {
    list:(root,modulePath)=>access(root,modulePath,false,rows=>rows.map(summary)),
    signers:(root,modulePath)=>access(root,modulePath,false,rows=>rows.flatMap(row=>row.files.map(
      ({file,identity,storeType,alias,fingerprint})=>({file,identity,storeType,alias,fingerprint})))),
    targets:(root,modulePath)=>access(root,modulePath,false,rows=>rows.map(row=>({...summary(row),
      packages:[...new Set(row.items.map(item=>item.packageName).filter(Boolean))],
      needsPassword:row.files.some(file=>!file.sealed)}))),
    get:(root,modulePath,id)=>access(root,modulePath,false,rows=>rows[find(rows,id)]),
    // Host-only metadata. Changing the revision here would invalidate saved passwords.
    approve:(root,modulePath,id,revision,digest,guard)=>access(root,modulePath,true,rows=>{
      const saved=rows[find(rows,id)];
      if(saved.revision!==revision)fail('PLAN_STALE');
      if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))fail();
      guard();
      saved.approval=digest;
    }),
    save,
    remove:(root,modulePath,id,revision)=>access(root,modulePath,true,rows=>{retire(rows,id,revision);}),
  };
}

module.exports={createPlanStore};
