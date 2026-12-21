'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const {openAsBlob}=require('node:fs');
const {createHash}=require('node:crypto');
const {analyzeApk,apkDiff}=require('../../src/shared/studioApk.js');

// openAsBlob rejects reads if the backing file changes between slices. Never
// inflate resource files; their ZIP metadata is sufficient for the diff.
async function inspect({file,size,sha256},compare){
  const blob=await openAsBlob(file);
  if(blob.size!==size)throw Error('APK_CHANGED');
  const hash=createHash('sha256');
  for await(const part of blob.stream())hash.update(part);
  if(hash.digest('hex')!==sha256)throw Error('APK_CHANGED');
  if(!compare)return;
  const {packageName,versionCode,versionName,signatures,integrity,permissions,entries,groups}=await analyzeApk(blob);
  const verified=integrity.status==='verified';
  const summary={size,packageName:packageName.slice(0,200),versionCode:versionCode?.slice(0,80),
    version:versionName?.slice(0,80),signature:integrity.status,resourceSize:groups.res+groups.assets,
    signers:verified?signatures.map(({scheme,hash})=>scheme+' · '+hash.replaceAll(':','')):[]};
  return {summary,permissions:new Set(permissions),entries:entries.filter(row=>['res','assets'].includes(row.group))};
}

function difference(a,b){
  const changes=[...a].filter(name=>!b.has(name));
  return {count:changes.length,names:changes.slice(0,100).map(name=>name.slice(0,512))};
}

async function run(files){
  const a=await inspect(files[0],files.length===2);
  if(files.length===1)return {};
  const b=await inspect(files[1],true);
  const changes=apkDiff(a,b);
  const resources={added:0,removed:0,changed:0};
  for(const item of changes)resources[item.change]++;
  resources.items=changes.slice(0,60).map(({change,delta,name})=>({change,delta,name:name.slice(0,512)}));
  return {before:a.summary,after:b.summary,resources,
    granted:difference(b.permissions,a.permissions),removed:difference(a.permissions,b.permissions)};
}

run(workerData).then(value=>parentPort.postMessage(value),error=>parentPort.postMessage({
  code:error.code==='ENOENT'?'APK_MISSING':error.message==='APK_CHANGED'?'APK_CHANGED':'APK',
}));
