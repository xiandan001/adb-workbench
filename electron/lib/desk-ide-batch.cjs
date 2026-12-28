'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const {pipeline} = require('node:stream/promises');
const {createHash} = require('node:crypto');
const {setImmediate:yieldTurn} = require('node:timers/promises');
const {apkFolder}=require('./desk-ide-build-apk.cjs');

const refuse=code=>{throw Object.assign(Error(code),{code});};
const errors=new Set(['INVALID','STALE','TIMEOUT','SOURCE_ENCODING','WRAPPER','JAVA','BUILD','APK','SPLIT','PACKAGE_MISMATCH',
  'SIGNING','SIGNING_V1','EXTERNAL_CHANGED','EXTERNAL_TOOLS','EXTERNAL_SIGN','EXTERNAL_OUTPUT']);

function planBatch(items){
  if(!Array.isArray(items)||!items.length||items.length>1024||new Set(items.map(row=>row?.variant)).size!==items.length)refuse('INVALID');
  return items.map(item=>{
    if(typeof item?.variant!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(item.variant))refuse('INVALID');
    const {variant,flavor,flavorNames,buildType,packageName,signingConfig='',externalSigning}=item;
    if(typeof signingConfig!=='string'||signingConfig&&(!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(signingConfig)||externalSigning))refuse('SIGNING');
    return {variant,flavor,flavorNames:flavorNames?.slice(),buildType,packageName,signingConfig,
      externalSigning:externalSigning&&{...externalSigning}};
  });
}

const describe=({variant,signingConfig,externalSigning})=>({
  variant,signingConfig,...(externalSigning&&{externalAlias:externalSigning.alias}),
});

function publicText(text,item){
  if(typeof text!=='string')return;
  const key=item.externalSigning;
  if(key&&[key.file,key.identity,key.storePassword,key.keyPassword].some(secret=>secret&&text.includes(secret)))return;
  return text;
}

async function outputDirectory(moduleRoot,id){
  if(await fs.realpath(moduleRoot)!==moduleRoot)refuse('APK');
  let dir=moduleRoot;
  for(const part of ['build','outputs','veylo-batch',id]){
    dir=path.join(dir,part);
    await fs.mkdir(dir).catch(error=>{if(error.code!=='EEXIST')throw error;});
    if(await fs.realpath(dir)!==dir||!(await fs.lstat(dir)).isDirectory())refuse('APK');
  }
  return dir;
}

// The next invocation can replace a Gradle output. Freeze the bytes under a
// per-item directory before advancing, checking the original build digest in flight.
async function snapshot({root,moduleDir,items},job,result,signal){
  const {apk,sha256,size,packageName,version,signerSha256}=result;
  if(typeof apk!=='string'||path.isAbsolute(apk)||apk.includes(':')||!apk.toLowerCase().endsWith('.apk')||
    typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||!Number.isSafeInteger(size)||size<=0)refuse('APK');
  const source=path.resolve(root,apk);
  const moduleRoot=path.resolve(root,moduleDir);
  if(moduleRoot!==root&&!moduleRoot.startsWith(root+path.sep)||!source.startsWith(root+path.sep)||
    await fs.realpath(source)!==source)refuse('APK');
  const stat=await fs.lstat(source);
  if(!stat.isFile()||stat.nlink!==1||stat.size!==size)refuse('APK');
  const item=items[job.index];
  const info={apk,sha256,size,packageName:publicText(packageName,item)?.slice(0,200),version:publicText(version,item)?.slice(0,80)};
  if(typeof signerSha256==='string'&&/^[a-f0-9]{64}$/.test(signerSha256))info.signerSha256=signerSha256;
  for(const key of ['signerValidFrom','signerValidTo'])if(Number.isSafeInteger(result[key]))info[key]=result[key];
  if(item.signingConfig)info.signingConfig=item.signingConfig;
  const name=path.basename(source);
  const folder=apkFolder(job.index+1,item.variant,name);
  if(!folder||publicText(name,item)!==name)refuse('APK');
  if(job.externalAlias){
    const signed=path.join(moduleRoot,'build','outputs','veylo-signed');
    const parent=path.dirname(source),leaf=path.basename(parent);
    if(parent===signed&&/-[a-f0-9-]{36}\.apk$/.test(name))return info;
    if(path.dirname(parent)===signed&&leaf===apkFolder(leaf.slice(0,36),item.variant,name))return info;
  }
  const dir=path.join(await outputDirectory(moduleRoot,job.id),folder);
  await fs.mkdir(dir);
  if(await fs.realpath(dir)!==dir||!(await fs.lstat(dir)).isDirectory())refuse('APK');
  const target=path.join(dir,name);
  const digest=createHash('sha256');
  const handle=await fs.open(target,'wx',0o600);
  try{
    const stream=createReadStream(source,{highWaterMark:256*1024});
    await pipeline(stream,async function* (chunks){
      for await(const chunk of chunks){digest.update(chunk);yield chunk;}
    },handle.createWriteStream(),{signal});
    if(digest.digest('hex')!==sha256)refuse('APK');
    return {...info,apk:path.relative(root,target)};
  }catch(error){
    await handle.close().catch(()=>{});
    await fs.unlink(target).catch(()=>{});
    await fs.rmdir(dir).catch(()=>{});
    throw error;
  }
}

function compatible(items,index){
  const group=[];
  for(const item of items.slice(index,index+8)){
    if(item.signingConfig||item.externalSigning)break;
    group.push(item);
  }
  return group;
}

async function runBatch(target,job,{build,buildGroup,signal,verifyFiles,progress,checkpoint,advance,settle}){
  const {root,module,moduleDir,studio,items}=target;
  let failed=false,groupEnd=0,readers;
  try{
    for(const [index,item] of items.entries()){
      await yieldTurn(undefined,{signal});
      const row=job.items[index];
      Object.assign(job,{index,variant:item.variant,packageName:item.packageName,signingConfig:item.signingConfig,
        flavor:item.flavor,externalAlias:row.externalAlias,externalFingerprint:row.externalFingerprint,lines:row.lines,steps:row.steps});
      row.stage='build';
      advance(row,'build');
      job.revision++;
      try{
        try{await verifyFiles(describe(item));}catch{refuse('STALE');}
        signal.throwIfAborted();
        const report=({line,percent,stage,task,phase,problem,toolchain,activityOnly,sourceWarning})=>{
          if(signal.aborted||!['build','sign'].includes(row.stage))return;
          if(stage==='sign'){
            row.stage='sign';
            advance(row,'sign');
          }
          if(Number.isFinite(percent)&&percent>row.progress&&row.progress<99){
            row.progress=Math.min(99,percent);job.revision++;
          }
          progress({stage:row.stage,task,phase,problem,toolchain,activityOnly,sourceWarning,line:publicText(line,item),percent:Math.floor((index*100+row.progress)/items.length)});
        };
        if(buildGroup&&index>=groupEnd){
          readers=null;
          const group=compatible(items,index);
          groupEnd=index+group.length;
          if(group.length>1){
            for(const next of group.slice(1)){
              try{await verifyFiles(describe(next));}catch{refuse('STALE');}
              signal.throwIfAborted();
            }
            try{
              readers=await buildGroup({root,module,moduleDir,studio,items:group,signal,verifyFiles,
                progress:({percent,task,phase,toolchain,activityOnly,sourceWarning})=>report({percent,task,phase,toolchain,activityOnly,sourceWarning})});
            }catch(error){
              // A shared failure cannot be attributed to an individual variant.
              // Re-run it alone for a precise diagnosis, never after cancellation.
              if(signal.aborted||['STALE','TIMEOUT','JAVA','WRAPPER'].includes(error.code))throw error;
              try{await verifyFiles(describe(item));}catch{refuse('STALE');}
            }
          }
        }
        signal.throwIfAborted();
        const reader=readers?.get(item.variant);
        if(reader){
          if(index===groupEnd-readers.size){
            try{await verifyFiles(describe(item));}catch{refuse('STALE');}
          }
          signal.throwIfAborted();
          row.grouped=true;
          report({line:(module===':'?'':module)+':assemble'+item.variant[0].toUpperCase()+item.variant.slice(1),percent:70});
        }
        const result=reader?await reader(report):await build({root,module,moduleDir,studio,...item,deploy:false,deviceId:'',signal,verifyFiles,
          progress:report});
        signal.throwIfAborted();
        const copy=await snapshot(target,job,result,signal).catch(()=>refuse('APK'));
        signal.throwIfAborted();
        row.result=copy;
        row.stage='completed';row.progress=100;
      }catch(error){
        if(signal.aborted)throw error;
        failed=true;
        row.stage='failed';row.code=errors.has(error?.code)?error.code:'BUILD';
        if(row.code==='STALE')throw error;
      }finally{if(['completed','failed'].includes(row.stage))settle(row);}
      job.revision++;
      progress({stage:'build',percent:Math.floor((index+1)*100/items.length)});
      if(index+1<items.length)await checkpoint?.();
    }
    job.progress=100;
    if(failed)refuse('BUILD');
  }finally{
    for(const row of job.items)if(['queued','build','sign'].includes(row.stage)){
      row.stage='cancelled';
      settle(row);
    }
  }
}

module.exports={planBatch,describe,runBatch,snapshot};
