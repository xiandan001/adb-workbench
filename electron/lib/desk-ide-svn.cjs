'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {svnTarget,serviceBase}=require('./desk-ide-shared.cjs');
const {detectSvn}=require('./desk-ide-svn-detect.cjs');
const {importFile}=require('./desk-ide-svn-cli.cjs');
const {validPackage}=require('./desk-ide-build-apk.cjs');

const fail=code=>{throw Object.assign(Error(code),{code});};
const token=()=>randomUUID();
const lifetime=30*60*1000;

function createSvn({detect=detectSvn,importFile:send=importFile,approve,resources,client}={}){
  let session,draft,expiry;
  function clearDraft(){
    clearTimeout(expiry);
    draft=null;
  }
  function check(request,row,file){
    if(!session||session.id!==row.id||session.stamp!==file.stamp||row.sha256!==session.sha256||
      Date.now()>session.expires||request.token!==session.token)fail('STALE');
  }

  async function workflow(request,context,row,file,verify){
    const {guard,signal,busy}=context;
    const {op}=request;
    guard();
    if(busy)fail('BUSY');
    if(op==='svnPrepare'){
      clearDraft();
      const name=path.basename(file.file);
      const defaults=await detect({root:row.root,apk:name,signal});
      guard();
      const uploaded=session?.id===row.id&&session.sha256===row.sha256&&session.expires>Date.now()
        ?session.uploaded:null;
      session={id:row.id,sha256:row.sha256,stamp:file.stamp,token:token(),expires:Date.now()+lifetime,
        name,executable:defaults.executable,uploaded,fscp:serviceBase(defaults.fscp),packageName:row.packageName};
      return {name,token:session.token,available:!!session.executable,
        repository:serviceBase(defaults.repository,true),parent:defaults.parent,subdir:defaults.subdir,
        fscpConfigured:!!session.fscp,packageName:row.packageName,uploaded};
    }

    check(request,row,file);
    const current=session;
    if(op==='svnUpload'){
      const url=svnTarget(request,current.name);
      if(!url)fail('SVN_TARGET');
      if(!current.executable)fail('SVN_CLIENT');
      const message=request.message??'import';
      if(typeof message!=='string'||!message.trim()||message.length>500||/\p{Cc}/u.test(message))fail('INVALID');
      if(!await approve({kind:'svn',name:current.name,url,message}))return {cancelled:true};
      guard();
      const folder=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'veylo-svn-'));
      let result;
      try{
        // Only a private copy whose bytes match the selected build may leave the host.
        const staged=path.join(folder,current.name);
        await fs.copyFile(file.file,staged,fs.constants.COPYFILE_EXCL);
        await verify(staged);
        guard();
        result=await send({file:staged,executable:current.executable,url,message,
          size:row.size,sha256:row.sha256,signal});
      }finally{
        await fs.rm(folder,{recursive:true,force:true,maxRetries:2}).catch(()=>{});
      }
      clearDraft();
      current.uploaded={url,revision:result.revision,existing:!!result.existing};
      current.token=token();
      current.expires=Date.now()+lifetime;
      return {...current.uploaded,token:current.token};
    }

    if(!current.uploaded)fail('STALE');
    const appPackage=current.packageName;
    if(!validPackage(appPackage))fail('PACKAGE_MISMATCH');
    const svnUrl=current.uploaded.url;
    const api=client||require('./desk-ide-fscp.cjs');
    if(op==='fscpPrepare'){
      clearDraft();
      const base=request.fscp===undefined?current.fscp:serviceBase(request.fscp);
      if(!base||(current.fscp&&base!==current.fscp))fail('FSCP_TARGET');
      if(!current.fscp&&!await approve({kind:'lookup',name:current.name,url:base,svnUrl}))return {cancelled:true};
      guard();
      await verify();
      guard();
      let previous='',lookupFailed=false;
      try{previous=await api.lastCommit({base,appPackage,svnUrl,signal});}
      catch{guard();lookupFailed=true;}
      const {commitId,remarks}=await api.gitChanges({root:row.root,previous,signal});
      guard();
      const pack=resources||require('./desk-ide-fscp-resources.cjs').prepareResources;
      const {name,archive}=await pack({root:row.root,packageName:appPackage,signal});
      guard();
      draft={token:token(),base,appPackage,svnUrl,commitId,name,archive};
      expiry=setTimeout(clearDraft,lifetime);
      expiry.unref();
      return {draft:draft.token,lookupFailed,commitId,remarks};
    }
    if(op!=='fscpPublish'||!draft||request.draft!==draft.token||draft.svnUrl!==svnUrl)fail('STALE');
    const {remarks}=request;
    if(typeof remarks!=='string'||!remarks.trim()||remarks.length>4000||remarks.includes('\0'))fail('INVALID');
    const prepared=draft;
    if(!await approve({kind:'publish',name:current.name,svnUrl,appPackage,
      commitId:prepared.commitId}))return {cancelled:true};
    guard();
    await verify();
    guard();
    if(prepared!==draft)fail('STALE');
    await api.publish({...prepared,remarks:remarks.trim(),signal});
    clearDraft();
    current.token=token();
    return {published:true,url:svnUrl};
  }
  workflow.discard=id=>{if(id&&draft?.token===id)clearDraft();};
  return workflow;
}
module.exports={createSvn};
