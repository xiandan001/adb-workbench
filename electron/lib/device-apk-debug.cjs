'use strict';
const { createHash }=require('node:crypto');
const {isAbsolute}=require('node:path');
const {lstat,open}=require('node:fs/promises');
const {tr}=require('./localization.cjs');

const fail=code=>{throw Object.assign(Error(),{code});};

async function localDigest({path,size,modified},guard){
  const before=await lstat(path);
  if(!before.isFile() || before.isSymbolicLink() || size!==before.size || !Number.isFinite(modified) ||
     Math.abs(before.mtimeMs-modified)>2)fail('CHANGED');
  const handle=await open(path,'r');
  try{
    const hash=createHash('sha256');
    for await(const part of handle.createReadStream({autoClose:false,highWaterMark:256*1024})){
      guard();
      hash.update(part);
    }
    const after=await handle.stat();
    if(before.dev!==after.dev || before.ino!==after.ino || before.mtimeMs!==after.mtimeMs || before.size!==after.size)fail('CHANGED');
    return hash.digest('hex');
  }finally{await handle.close();}
}

function appFields(dump,name){
  const groups=String(dump).split(/^\s*Package \[/m).slice(1).filter(block=>block.startsWith(name+']'));
  if(!groups.length)fail('NOT_INSTALLED');
  const fields=groups[0].split(/^\s*User\s+\d+:/m)[0];
  const uid=Number(/^\s*(?:userId|appId)=(\d+)\b/m.exec(fields)?.[1]);
  const flags=/^\s*(?:pkgFlags|flags)=\[([^\]\r\n]*)\]/m.exec(fields)?.[1];
  if(!Number.isInteger(uid)||uid<10000||uid>=100000||!flags||!/\bDEBUGGABLE\b/.test(flags))fail('NOT_DEBUGGABLE');
  return uid;
}

async function inspectDebug(request,{ref,adb,guard,approve}){
  const {path,application}=request;
  if(ref.transport!=='adb'||typeof path!=='string'||!isAbsolute(path)||!path.toLowerCase().endsWith('.apk')||
     /^(?:\\\\|\/\/)|[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(path) || typeof application!=='string' ||
     !/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+$/.test(application)||application.length>220)fail('INPUT');
  guard();
  const allowed=await approve([ref],{label:tr('授权本次调试检查'),description:[application,path,
    tr('仅核对已安装 APK、进程、内存和沙箱目录用量，不读取文件内容或修改应用。')].join('\n')});
  if(!allowed)return {cancelled:true};
  guard();
  const run=async(...args)=>{
    guard();
    const response=await adb(['-s',ref.id,'shell',...args],{deviceRef:ref,timeoutMs:args[0]==='sha256sum'?45000:8000,maxBuffer:2*1024*1024});
    guard();
    return response.ok?String(response.stdout||'').trim():'';
  };
  const identity=async()=>appFields(await run('dumpsys','package',application),application);
  const uid=await identity();
  const base=async()=>{
    const paths=(await run('pm','path',application)).split(/\r?\n/);
    const match=paths.map(line=>/^package:(\/[a-zA-Z0-9_.+~=/\-]+\/base\.apk)$/.exec(line)?.[1]).filter(Boolean);
    if(match.length!==1||match[0].split('/').some(part=>part==='..'))fail('NOT_INSTALLED');
    return match[0];
  };
  const remote=await base();
  const local=await localDigest(request,guard);
  if((await run('sha256sum',remote)).split(/\s/)[0]!==local)fail('MISMATCH');
  if(Number(await run('run-as',application,'id','-u'))!==uid)fail('NOT_DEBUGGABLE');
  const pids=(await run('pidof',application)).split(/\s+/).filter(n=>/^\d+$/.test(n)).map(Number).slice(0,16);
  const memory=pids.length?await run('dumpsys','meminfo',application):'';
  const pss=Number(/TOTAL PSS:\s*(\d+)/.exec(memory)?.[1])||null;
  const usage={};
  for(const name of ['files','cache','databases','shared_prefs']){
    const result=await run('run-as',application,'du','-sk',name);
    const match=/^(\d+)\s+([a-z_]+)$/.exec(result);
    usage[name]=match&&match[2]===name?Number(match[1]):null;
  }
  if(await identity()!==uid||await base()!==remote)fail('CHANGED');
  guard();
  return {ok:true,pids,pss,usage};
}
module.exports={inspectDebug,appFields};
