'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const limit=100;
const text=value=>typeof value==='string'?value.replace(/[\x00-\x1f]/g,'').slice(0,180):'';
const time=value=>Number.isSafeInteger(value)&&value>0&&value<8640000000000000?value:null;
const grade=value=>['pass','fail'].includes(value)?value:'unknown';
function assessment(run){
  return {phase:text(run.phase),boot:grade(run.boot),adb:grade(run.adb),functional:grade(run.functional),
    build:text(run.checks?.build?.actual??run.build),android:text(run.checks?.android?.actual??run.android),
    reason:text(run.reason),endedAt:time(run.endedAt)};
}
function entry(item){
  if(!item||!['rk','mtk'].includes(item.platform)||!text(item.id)||!time(item.startedAt))return;
  return {id:text(item.id),platform:item.platform,mode:text(item.mode),phase:text(item.phase),code:text(item.code),
    startedAt:item.startedAt,endedAt:time(item.endedAt),fileName:text(path.win32.basename(item.fileName||'')),
    board:text(item.board),chip:text(item.chip),sha256:/^[a-f0-9]{64}$/i.test(item.sha256)?item.sha256:'',
    ...Number.isInteger(item.batchIndex)&&Number.isInteger(item.batchSize)&&{batchIndex:item.batchIndex,batchSize:item.batchSize},
    ...item.acceptance&&{acceptance:assessment(item.acceptance)}};
}

// Record events only. No polling, USB handles, file paths, or authority to start a job.
function createJournal(directory){
  const file=path.join(directory,'firmware-history.v1.json');
  let rows,tail=Promise.resolve(),readOnly=false,dirty=false;
  async function load(){
    if(rows)return;
    rows=[];
    try{
      const stat=await fs.lstat(file);
      if(!stat.isFile()||stat.size>512*1024)throw Error('invalid');
      const saved=JSON.parse(await fs.readFile(file,'utf8'));
      if(saved.version!==1||!Array.isArray(saved.items))throw Error('invalid');
      for(const raw of saved.items.slice(0,limit)){
        const item=entry(raw);
        if(!item)continue;
        if(!item.endedAt)item.phase='interrupted';
        if(item.acceptance&&!item.acceptance.endedAt)item.acceptance.phase='interrupted';
        rows.push(item);
      }
    }catch(e){if(e.code!=='ENOENT')readOnly=true;}
  }
  function enqueue(change){
    tail=tail.then(async()=>{
      await load();
      if(change&&change()!==false&&!readOnly){
        dirty=true;
        await atomicWriteAsync(file,JSON.stringify({version:1,items:rows}));
        dirty=false;
      }
    }).catch(()=>{dirty=true;});
    return tail;
  }
  return {
    record(event){
      const data={...event};
      return enqueue(()=>{
        const previous=rows.find(row=>row.id===data.id);
        if(previous?.endedAt&&!data.endedAt)return false;
        const next=entry({...previous,...data});
        if(!next)return false;
        rows=[next,...rows.filter(row=>row.id!==data.id)].sort((a,b)=>b.startedAt-a.startedAt).slice(0,limit);
      });
    },
    acceptance(run){
      const result=assessment(run);
      return enqueue(()=>{
        const item=rows.find(row=>row.id===run.jobId);
        if(!item)return false;
        item.acceptance=result;
        return true;
      });
    },
    async list(){
      await enqueue();
      return {ok:true,items:structuredClone(rows),warning:readOnly||dirty};
    },
    flush:()=>tail,
  };
}
function registerJournal(ipc,app,getMainWindow){
  const journal=createJournal(app.getPath('userData'));
  ipc.handle('firmware:history',async event=>{
    const win=getMainWindow();
    const valid=()=>win&&!win.isDestroyed()&&win.webContents===event.sender&&event.senderFrame&&event.senderFrame===win.webContents.mainFrame;
    if(!valid())return {ok:false};
    const result=await journal.list();
    return valid()?result:{ok:false};
  });
  return journal;
}
module.exports={createJournal,registerJournal};
