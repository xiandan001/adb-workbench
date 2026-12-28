'use strict';
const {execFile,spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const path=require('node:path');

const fail=code=>{throw Object.assign(Error(code),{code});};
const common=['--non-interactive','--no-auth-cache'];

// A prior import or an ambiguous network result is not proof that the
// server holds this APK. Only reuse the URL after checking the remote bytes.
async function matches({executable,url,signal,size,sha256}){
  const child=spawn(executable,['cat',...common,'--',url],{
    cwd:path.dirname(executable),windowsHide:true,shell:false,stdio:['ignore','pipe','ignore'],
    signal,timeout:120000
  });
  let bytes=0;
  const hash=createHash('sha256');
  const code=await new Promise(resolve=>{
    child.once('error',()=>resolve(-1));
    child.stdout.on('error',()=>resolve(-1));
    child.stdout.on('data',chunk=>{
      bytes+=chunk.length;
      if(bytes>size)child.kill();
      else hash.update(chunk);
    });
    child.once('close',resolve);
  });
  if(signal.aborted)fail('STALE');
  return code===0 && bytes===size && hash.digest('hex')===sha256;
}

async function importFile(options){
  const {executable,file,url,message,signal}=options;
  if(signal.aborted)fail('STALE');
  const {error,stdout,stderr}=await new Promise(resolve=>{
    execFile(executable,['import',...common,'--no-auto-props','--no-ignore','-m',message,'--',file,url],{
      cwd:path.dirname(file),windowsHide:true,shell:false,signal,timeout:180000,maxBuffer:256*1024,
      env:{...process.env,LC_ALL:'C.UTF-8',LANGUAGE:'en'}
    },(error,stdout,stderr)=>resolve({error,stdout,stderr}));
  });
  if(signal.aborted)fail('STALE');
  if(!error){
    const revision=/(?:Committed revision|提交版本|提交的版本为)\s*(\d+)/i.exec(stdout)?.[1];
    return {revision:revision?Number(revision):null};
  }
  if(error.code==='ENOENT')fail('SVN_CLIENT');
  if(/E160020|E150002|already exists|已经存在/i.test(stderr)){
    if(await matches(options))return {existing:true,revision:null};
    fail('SVN_EXISTS');
  }
  if(/E170001|E21500[0-9]|E175013|authentication|authorization|forbidden/i.test(stderr))fail('SVN_AUTH');
  if(error.killed||/timed out|E170013|E7300\d+/i.test(stderr))fail('SVN_NETWORK');
  fail('SVN_FAILED');
}
module.exports={importFile};
