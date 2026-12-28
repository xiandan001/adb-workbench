'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const childProcess=require('node:child_process');
const {redactWorkspaceText}=require('./ai-workspace-redaction.cjs');

const hash=value=>typeof value==='string'&&/^[0-9a-f]{7,64}$/i.test(value);
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=signal=>{if(signal?.aborted)fail('STALE');};

async function post(base,body,signal,timeout){
  check(signal);
  const deadline=AbortSignal.timeout(timeout);
  const stop=signal?AbortSignal.any([signal,deadline]):deadline;
  try{
    const endpoint=base.replace(/\/+$/,'')+'/appSvnVersion/appSvnFileUpload';
    const response=await fetch(endpoint,{method:'POST',headers:{source:'APP'},body,
      signal:stop,redirect:'manual',credentials:'omit'});
    if(!response.ok||!response.body){
      await response.body?.cancel();
      fail('FSCP_REJECTED');
    }
    let size=0;
    const chunks=[];
    for await(const chunk of response.body){
      size+=chunk.length;
      if(size>64*1024)fail('FSCP_REJECTED');
      chunks.push(chunk);
    }
    check(signal);
    const reply=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(reply?.code!=='0'&&reply?.code!==0)fail('FSCP_REJECTED');
    return reply.data;
  }catch(error){
    check(signal);
    if(error.code==='FSCP_REJECTED'||error instanceof SyntaxError)fail('FSCP_REJECTED');
    fail('FSCP_NETWORK');
  }
}

async function lastCommit({base,appPackage,svnUrl,signal}){
  const data=await post(base,new URLSearchParams({appPackage,isGetCommit:'true',svnUrl}),signal,10000);
  if(data===null)return '';
  if(!hash(data))fail('FSCP_REJECTED');
  return data;
}

async function publish({base,appPackage,svnUrl,signal,commitId,remarks,archive,name}){
  check(signal);
  if(!hash(commitId))fail('FSCP_REJECTED');
  const body=new FormData();
  for(const [key,value] of Object.entries({commitId,svnUrl,appPackage,isGetCommit:'false',remarks}))body.set(key,value);
  if(archive){
    if(!(archive instanceof Blob)||typeof name!=='string'||!name||/[\\/\p{Cc}"]/u.test(name))fail('FSCP_REJECTED');
    body.set('file',archive,name);
  }
  await post(base,body,signal,archive?120000:15000);
  return true;
}

function summary(log){
  // Scrub full subjects before truncating so a clipped prefix cannot leak a credential.
  const clean=redactWorkspaceText(log).replace(/[\p{Cc}\p{Cf}]/gu,ch=>ch==='\n'?ch:' ')
    .replace(/\b(?:password|passwd|secret|token|api[_-]?key)\s*(?::|=|\s)\s*[^\n]*/gi,'[REDACTED]').trim();
  if(clean.length<=2000)return clean;
  return clean.slice(0,1999).replace(/[\ud800-\udbff]$/,'')+'…';
}

async function gitChanges({root,previous,signal}){
  check(signal);
  const {findCommand}=require('./desk-ide-svn-detect.cjs');
  try{
    if(typeof root!=='string'||!path.isAbsolute(root)||/^[\\/]{2}/.test(root))fail('FSCP_GIT');
    const dir=path.join(root,'.git');
    if(!(await fs.lstat(dir)).isDirectory()||await fs.realpath(dir)!==dir)fail('FSCP_GIT');
    const git=await findCommand('git',process.env,root);
    if(!git)fail('FSCP_GIT');
    const cwd=path.dirname(git),windows=process.platform==='win32',none=windows?'NUL':'/dev/null';
    const options={cwd,signal,shell:false,windowsHide:true,timeout:4000,maxBuffer:128*1024,
      env:{PATH:cwd,...(windows&&{SystemRoot:process.env.SystemRoot}),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:none,
        GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''}};
    const read=async args=>{
      check(signal);
      const result=await new Promise(resolve=>{
        childProcess.execFile(git,['--no-pager','--git-dir='+dir,'-c','core.hooksPath='+none,
          '-c','core.fsmonitor=false','log','--no-show-signature',...args,'--'],options,
          (error,text)=>resolve(error?'':text.trim()));
      });
      check(signal);
      return result;
    };
    const commitId=await read(['--pretty=format:%h','-1']);
    if(!hash(commitId))fail('FSCP_GIT');
    // A server's previous revision may not exist in a shallow checkout.
    // Never guess the range or fetch objects; leave the remarks editable.
    if(previous&&!hash(previous))return {commitId,remarks:''};
    const same=!previous||previous.toLowerCase()===commitId.toLowerCase();
    const log=await read(['--pretty=format:%s',same?'-1':'-50',same?commitId:previous+'..'+commitId]);
    return {commitId,remarks:summary(log)};
  }catch{
    check(signal);
    fail('FSCP_GIT');
  }
}

module.exports={lastCommit,publish,gitChanges};
