'use strict';
const { Worker }=require('node:worker_threads');
const path=require('node:path');
const { createMediaAccess }=require('./log-sources-media.cjs');
const { ownedArchiveDirectory }=require('./log-archive.cjs');

function registerLogSources(ipcMain,{ctx,logOwner,archiveRoot,session}) {
  let current=null, active=null;
  const isCurrent=owner=>current?.owner===owner && !owner.isDestroyed() && owner.mainFrame===current.frame;
  const media=createMediaAccess({current:(owner,source)=>isCurrent(owner)&&current.sources.includes(source),main:ctx.getMainWindow,session});
  function cancel() {
    active?.end({ok:false,cancelled:true});
  }
  function clear() {
    cancel();media.clear();
    if(current) {
      current.owner.removeListener?.('destroyed',clear);
      current.owner.removeListener?.('did-start-navigation',current.navigation);
    }
    current=null;
  }
  function replace(requestId,sources,owner) {
    clear();
    if (!owner) return;
    const navigation=(_event,_url,inPage,mainFrame)=>{ if(mainFrame&&!inPage)clear(); };
    current={requestId,sources,owner,frame:owner.mainFrame,navigation};
    owner.once?.('destroyed',clear);owner.on?.('did-start-navigation',navigation);
  }
  const authorize=event=>{
    const owner=logOwner(event);
    if(ctx.getLogAnalyzerWindow()?.webContents!==owner)throw Error('LOG_SOURCE_OWNER');
    return owner;
  };
  ipcMain.handle('logSources:media',async(event,input)=>{
    try {
      const owner=authorize(event);
      if(!isCurrent(owner)||input?.requestId!==current.requestId)return {ok:false};
      const source=current.sources.find(item=>item.id===input.id);
      return await media.open(owner,source,input.offsetMs);
    } catch { return {ok:false}; }
  });
  ipcMain.handle('logSources:cancel',event=>{
    try {
      if(authorize(event)===active?.owner)cancel();
      return {ok:true};
    } catch{return {ok:false};}
  });
  ipcMain.handle('logSources:query',async(event,input)=>{
    try {
      const owner=authorize(event),frame=event.senderFrame;
      const archives=input?.archives===true;
      if(!archives&&(!isCurrent(owner)||input?.requestId!==current.requestId))return {ok:false};
      const query={};
      for(const key of ['needle','pkg','tag','from','to','fileId']) {
        const value=input?.[key]??'';
        if(typeof value!=='string'||value.length>256) return {ok:false};
        query[key]=value.trim();
      }
      for(const key of ['line','page','radius']){
        const n=input?.[key]??0;
        if(!Number.isSafeInteger(n)||n<0)return {ok:false};
        query[key]=n;
      }
      cancel();
      return await new Promise(resolve=>{
        let worker;
        const lost=()=>end({ok:false,cancelled:true});
        const navigation=(_e,_url,inPage,main)=>{if(main&&!inPage)lost();};
        const end=result=>{
          if(active?.end!==end)return;
          owner.removeListener('destroyed',lost);owner.removeListener('did-start-navigation',navigation);
          active=null;resolve(result);void worker?.terminate().catch(()=>{});
        };
        active={owner,end};
        owner.once('destroyed',lost);owner.on('did-start-navigation',navigation);
        async function launch(){
          const root=archives?await ownedArchiveDirectory(archiveRoot()):null;
          if(active?.end!==end||owner.isDestroyed()||owner.mainFrame!==frame)return lost();
          const entry=path.join(__dirname,'log-sources-worker.cjs').replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2');
          worker=new Worker(entry,{workerData:{query,root,sources:archives?[]:current.sources,requestId:archives?'archive':current.requestId}});
          worker.on('message',msg=>{
            if(active?.end!==end)return;
            if(owner.isDestroyed()||owner.mainFrame!==frame)return lost();
            if(msg.progress)owner.send('logSources:status',msg.progress);
            else end(msg);
          });
          worker.once('exit',()=>end({ok:false})); worker.once('error',()=>end({ok:false}));
        }
        launch().catch(()=>end({ok:false}));
      });
    }catch{return {ok:false};}
  });
  return { clear, replace, paths:()=>current?.sources.map(source=>source.file)||[] };
}
module.exports={registerLogSources};
