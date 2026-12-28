'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

function classify(name,directory=false){
  if(directory)return 'transfer';
  if(/\.(?:apk|hap|hsp)$/i.test(name))return 'apk';
  if(/\.img$/i.test(name))return 'rk';
  if(/^flash\.xml$/i.test(name))return 'mtk';
  if(/\.(?:pftrace|perfetto-trace|perfetto|trace)(?:\.gz)?$/i.test(name))return 'trace';
  if(/\.(?:log|txt)$/i.test(name))return 'log';
  if(/\.(?:py|sh|json|ya?ml)$/i.test(name))return 'script';
  if(/\.(?:png|jpe?g|webp|bmp)$/i.test(name))return 'vision';
  if(/\.(?:zip|gz|7z|rar|tgz|tar|tar\.xz|tar\.bz2)$/i.test(name))return 'archive';
  return 'transfer';
}
const pending=new Map();
function grantLogTrace(owner,file) {
  if(!owner || owner.isDestroyed() || classify(path.basename(file))!=='trace')throw Error('invalid');
  while(pending.size>=64)pending.delete(pending.keys().next().value);
  const token=randomUUID();
  pending.set(token,{frame:owner.mainFrame,owner,kind:'trace',file,expires:Date.now()+120000});
  return token;
}
function consumeDrop(event,token,kind){
  const record=pending.get(token);
  if(!record||record.frame!==event.senderFrame||record.owner!==event.sender||kind!==record.kind||record.expires<Date.now()) throw Error('invalid');
  pending.delete(token);
  return record.file;
}
function register(ipcMain,ctx){
  ipcMain.handle('desktop:dropped',async(event,files)=>{
    const main=ctx.getMainWindow(),frame=event.senderFrame;
    const current=()=>main&&!main.isDestroyed()&&event.sender===main.webContents&&frame===event.sender.mainFrame;
    if(!current()||!Array.isArray(files)||!files.length||files.length>64)return [];
    try{
      const rows=[];
      for(const file of files){
        if(typeof file!=='string'||!path.isAbsolute(file)||file.startsWith('\\\\')||file.startsWith('//'))return [];
        const stat=await fs.lstat(file);
        if(!current()||(!stat.isFile()&&!stat.isDirectory())||stat.isSymbolicLink())return [];
        const name=path.basename(file);
        rows.push({name,kind:classify(name,stat.isDirectory()),size:stat.size,file});
      }
      for(const [id,value] of pending)if(value.expires<Date.now()||value.owner.isDestroyed())pending.delete(id);
      return rows.map(({name,kind,size,file})=>{
        if(['script','transfer','apk','vision','archive'].includes(kind))return {name,kind,size,file};
        while(pending.size>=64)pending.delete(pending.keys().next().value);
        const token=randomUUID();
        pending.set(token,{frame,owner:event.sender,kind,file,expires:Date.now()+120000});
        return {name,kind,size,token};
      });
    }catch{return [];}
  });
}
module.exports={register,classify,consumeDrop,grantLogTrace};
