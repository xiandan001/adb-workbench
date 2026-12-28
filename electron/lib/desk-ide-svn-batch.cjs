'use strict';
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {svnTarget,serviceBase}=require('./desk-ide-shared.cjs');
const {createSvn}=require('./desk-ide-svn.cjs');
const {parentName,detectSvn}=require('./desk-ide-svn-detect.cjs');
const {validPackage}=require('./desk-ide-build-apk.cjs');

const fail=code=>{throw Object.assign(Error(code),{code});};
const safeCodes=new Set(['APK_CHANGED','APK_MISSING','SVN_TARGET','SVN_CLIENT','SVN_AUTH','SVN_NETWORK',
  'SVN_FAILED','SVN_EXISTS','FSCP_TARGET','FSCP_NETWORK','FSCP_GIT','FSCP_REJECTED','FSCP_RESOURCES',
  'PACKAGE_MISMATCH','STALE','BUSY']);
const reason=error=>safeCodes.has(error?.code)?error.code:'FAILED';

function channelOf(row,name){
  if(row.channel&&row.channel!==row.variant)return row.channel;
  const flavor=row.variant.replace(/(?:Debug|Release)$/,'');
  if(flavor&&flavor!==row.variant)return flavor;
  const parts=name.slice(0,-4).split('_');
  return parts.length>2&&/^[\w.-]+$/.test(parts[1])?parts[1]:row.variant;
}

function summary(state){
  const {row,channel,name,target,code,receipt,published,executable,fscp}=state;
  return {id:row.id,name,channel,variant:row.variant,packageName:row.packageName,project:path.basename(row.root),
    ...target,available:!!executable,fscpConfigured:!!fscp,code,
    url:receipt?.url,revision:receipt?.revision,existing:!!receipt?.existing,uploaded:!!receipt,published:!!published};
}

function createBatch(svn={},resolve){
  let session;
  const describe=()=>({token:session.token,items:[...session.rows.values()].map(summary)});

  async function prepare(ids,catalog,context){
    if(!Array.isArray(ids)||ids.length<2||ids.length>1024||new Set(ids).size!==ids.length||
      ids.some(id=>typeof id!=='string'||!id))fail('INVALID');
    if(ids.some(id=>!catalog.has(id)))fail('STALE');
    const roots=new Map(),rows=new Map();
    for(const id of ids){
      context.guard();
      const row=catalog.get(id),name=path.basename(row.apk),channel=channelOf(row,name);
      let defaults=roots.get(row.root);
      if(!defaults){
        defaults=await (svn.detect||detectSvn)({root:row.root,apk:name,signal:context.signal});
        defaults={...defaults,firstName:name};
        roots.set(row.root,defaults);
      }
      const parent=defaults.firstName===name?defaults.parent:parentName(name);
      const target={repository:serviceBase(defaults.repository,true),parent,subdir:defaults.subdir};
      const state={row,name,channel,target,executable:defaults.executable,fscp:serviceBase(defaults.fscp)};
      try{
        const {file}=await resolve(row,context);
        state.stamp=file.stamp;
        const prior=session?.rows.get(id);
        if(prior?.receipt&&session.expires>Date.now()&&prior.stamp===file.stamp&&
           prior.row.sha256===row.sha256&&prior.row.root===row.root&&prior.row.apk===row.apk){
          rows.set(id,prior);
          continue;
        }
      }catch(error){state.code=reason(error);}
      rows.set(id,state);
    }
    context.guard();
    session={token:randomUUID(),rows,expires:Date.now()+1800000};
    return describe();
  }

  function plan(request){
    if(!session||request.token!==session.token||Date.now()>session.expires)fail('STALE');
    const {items,mode,remarks=''}=request;
    if(!['upload','publish'].includes(mode)||!Array.isArray(items)||!items.length||
      items.length>session.rows.size||typeof remarks!=='string'||remarks.length>4000||remarks.includes('\0'))fail('INVALID');
    const seen=new Set(),urls=new Set(),work=[];
    for(const item of items){
      const state=session.rows.get(item?.id);
      if(!state||seen.has(item.id))fail('INVALID');
      seen.add(item.id);
      if(state.published||mode==='upload'&&state.receipt)continue;
      const {repository,parent,subdir}=item;
      const target=state.receipt?state.target:{repository,parent,subdir};
      const url=svnTarget(target,state.name);
      if(!url)fail('SVN_TARGET');
      if(urls.has(url))fail('SVN_CONFLICT');
      urls.add(url);
      if(!state.receipt&&!state.executable)fail('SVN_CLIENT');
      const fscp=state.fscp||serviceBase(request.fscp);
      if(mode==='publish'&&!fscp)fail('FSCP_TARGET');
      work.push({state,target,url,fscp});
    }
    return work;
  }

  async function execute({state,target,url,fscp},request,context,report){
    const {row,channel,stamp}=state;
    const {file,verify}=await resolve(row,context);
    if(!stamp||file.stamp!==stamp)fail('APK_CHANGED');
    // Reuse single-APK safety checks. The approval is scoped to the reviewed
    // URLs, source identities and selected operation, not to a renderer path.
    if(!state.transfer){
      const pack=svn.resources||require('./desk-ide-fscp-resources.cjs').prepareResources;
      state.transfer=createSvn({...svn,
        detect:async()=>({...state.target,executable:state.executable,fscp:state.fscp}),
        resources:args=>pack({...args,channel,variant:row.variant}),
        approve:async event=>event.kind==='svn'?event.url===state.approvedUrl:
          state.approvedMode==='publish'&&(event.kind==='lookup'?event.url===state.approvedBase:event.svnUrl===state.approvedUrl)
      });
    }
    state.approvedUrl=url;
    state.approvedBase=fscp;
    state.approvedMode=request.mode;
    const send=async(op,params={})=>{
      context.guard();
      const result=await state.transfer({op,...params},context,row,file,verify);
      if(result.cancelled)fail('STALE');
      return result;
    };
    const prepared=await send('svnPrepare');
    let token=prepared.token;
    if(!state.receipt){
      report('upload');
      const receipt=await send('svnUpload',{...target,token,message:'import'});
      token=receipt.token;
      state.receipt=receipt;
      state.target=target;
    }else if(prepared.uploaded?.url!==url)fail('STALE');
    if(request.mode==='upload')return;
    report('prepare');
    const data=await send('fscpPrepare',{fscp,token});
    try{
      const remarks=request.remarks?.trim()||data.remarks;
      if(!remarks?.trim())fail('FSCP_NOTES');
      report('publish');
      await send('fscpPublish',{token,remarks,draft:data.draft});
      state.published=true;
    }finally{state.transfer.discard(data.draft);}
  }

  return async(request,context,catalog)=>{
    const {guard,signal}=context;
    guard();
    if(context.busy)fail('BUSY');
    if(request.op==='svnBatchPrepare')return prepare(request.ids,catalog,context);
    const work=plan(request);
    if(!work.length)return describe();
    const mode=request.mode;
    const items=work.map(({state,target,url,fscp})=>({id:state.row.id,name:state.name,
      channel:state.channel,packageName:state.row.packageName,url,subdir:target.subdir,
      uploaded:!!state.receipt,manualBase:mode==='publish'&&!state.fscp?fscp:undefined}));
    if(!await svn.approve({kind:'batch',mode,items,remarks:request.remarks||''}))return {cancelled:true};
    guard();
    const finished=[];
    let interrupted=false;
    for(const [index,item] of work.entries()){
      const {state}=item;
      const report=phase=>context.report?.({token:session.token,index,total:work.length,phase,id:state.row.id,finished});
      if(signal.aborted){interrupted=true;break;}
      try{
        guard();
        report('check');
        state.code='';
        const row=catalog.get(state.row.id);
        if(!row||row.root!==state.row.root||row.apk!==state.row.apk||row.sha256!==state.row.sha256)fail('STALE');
        if(mode==='publish'&&!validPackage(row.packageName))fail('PACKAGE_MISMATCH');
        await execute(item,request,context,report);
      }catch(error){
        state.code=error?.code==='FSCP_NOTES'?'FSCP_NOTES':reason(error);
        if(signal.aborted){interrupted=true;break;}
      }finally{
        finished.push({id:state.row.id,uploaded:!!state.receipt,published:!!state.published,
          url:state.receipt?.url,code:state.code});
      }
    }
    return {...describe(),interrupted};
  };
}

module.exports={createBatch};
