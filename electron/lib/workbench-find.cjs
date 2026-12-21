'use strict';
const path=require('node:path');
const {runWorkspaceJob}=require('./ai-workspace-processor.cjs');
const {schedule}=require('./workbench-resources.cjs');

function register(ipcMain,ctx,root){
  const directory=path.join(root,'ai-workspace-reports','recent');
  const logs=signal=>require('./log-sessions.cjs').createSessionStore(path.join(root,'log-analysis-sessions'),{signal});
  const mainFrame=event=>{
    const main=ctx.getMainWindow();
    return main&&!main.isDestroyed()&&event.sender===main.webContents&&event.senderFrame===main.webContents.mainFrame;
  };
  let logJob;
  ipcMain.handle('desktop:find-logs',async(event,input)=>{
    if(!mainFrame(event))return [];
    logJob?.abort();
    if(typeof input!=='string'||input.length>144||input.trim().length<2)return [];
    const controller=logJob=new AbortController(),signal=controller.signal;
    const terms=input.trim().toLocaleLowerCase().split(/\s+/u);
    const scan=run=>schedule('index',current=>run(logs(current)),{signal,key:'search-logs',source:'search',interruptible:true});
    const rows=[];
    try{
      const {sessions}=await scan(store=>store.list());
      for(const session of sessions){
        if(!mainFrame(event)||signal.aborted)return [];
        try{
          const found=await scan(store=>store.read(session.id,false,{terms}));
          for(const item of found)rows.push({...item,id:session.id,title:session.name});
        }catch{if(signal.aborted)return [];}
        if(rows.length>=32)break;
      }
      return !signal.aborted&&mainFrame(event)?rows:[];
    }finally{if(logJob===controller)logJob=null;}
  });
  ipcMain.handle('desktop:read-log-match',async(event,data)=>{
    if(!mainFrame(event)||!Number.isSafeInteger(data?.line)||data.line<1||typeof data.id!=='string')return [];
    const rows=await schedule('interactive',signal=>logs(signal).read(data.id,false,{line:data.line}),{source:'search',interruptible:true});
    return mainFrame(event)?rows:[];
  });
  // The history popover has its own cancellation scope. Searching it must
  // not cancel a palette query or an in-flight analysis.
  let historyJob;
  ipcMain.handle('desktop:history-search',async(event,input)=>{
    if(!mainFrame(event))return null;
    historyJob?.abort();
    if(!input)return null;
    const {id,query,recent,start}=input;
    if(typeof id!=='string'||!require('./ai-workspace-history.cjs').UUID.test(id)||
       typeof query!=='string'||!query.trim()||query.length>200||typeof recent!=='boolean'||
       !Number.isSafeInteger(start)||start<0)return null;
    const controller=historyJob=new AbortController();
    try{
      const page=await schedule('index',signal=>runWorkspaceJob('history:searchMessages',{
        directory:recent?directory:path.dirname(directory),recent,id,query,start,
      },{signal}),{signal:controller.signal,key:'history-search',source:'search',interruptible:true});
      return mainFrame(event)&&!controller.signal.aborted?page:null;
    }catch{return null;}
    finally{if(historyJob===controller)historyJob=null;}
  });
  let pending;
  ipcMain.handle('desktop:find-turns',async(event,query)=>{
    const main=ctx.getMainWindow();
    const owned=()=>main&&!main.isDestroyed()&&event.sender===main.webContents&&event.senderFrame===main.webContents.mainFrame;
    if(!owned())return [];
    pending?.abort();
    if(typeof query!=='string'||query.length>144||query.trim().length<2)return [];
    const terms=query.trim().toLocaleLowerCase().split(/\s+/u);
    const controller=pending=new AbortController(),signal=controller.signal;
    const call=(method,args)=>schedule('index',current=>runWorkspaceJob('history:'+method,{directory,recent:true,...args},{signal:current}),
      {signal,key:'desk-index',source:'search',interruptible:true});
    const result=[];
    try{
      const records=await call('list',{});
      for(const item of records){
        if(!owned()||signal.aborted)return [];
        try{result.push(...await call('searchTurns',{id:item.id,terms,limit:24-result.length}));}
        catch{if(signal.aborted)return [];}
        if(result.length>=24)break;
      }
      return signal.aborted||!owned()?[]:result;
    }catch{return [];}
    finally{if(pending===controller)pending=null;}
  });
}
module.exports={register};
