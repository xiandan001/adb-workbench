'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {tr}=require('./localization.cjs');

const block=384*1024;
const maxFile=128*1024*1024;
const extensions=['apk','zip','json','txt','csv','xml','log','png','jpg','jpeg'];
const deny=()=>{throw Error('LAB_DENIED');};
const safeName=value=>typeof value==='string'&&value.length<=128&&
  /^[\p{L}\p{N}_-][\p{L}\p{N}._ -]*\.[A-Za-z]+$/u.test(value)&&
  !/^(con|prn|aux|nul|com\d|lpt\d)\s*\./i.test(value)&&
  extensions.includes(path.extname(value).slice(1).toLowerCase());
const meta=value=>safeName(value?.name)&&Number.isSafeInteger(value.size)&&value.size>0&&value.size<=maxFile&&
  typeof value.id==='string'&&/^[a-f0-9-]{36}$/.test(value.id)&&typeof value.sha==='string'&&/^[a-f0-9]{64}$/.test(value.sha);
const check=predicate=>{if(predicate()!==true)deny();};
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;

async function pick(directory=false,offer) {
  const parent=require('./app-context.cjs').getMainWindow();
  if (!parent||parent.isDestroyed())deny();
  const result=await require('electron').dialog.showOpenDialog(parent,directory?
    {title:tr('选择接收目录，不覆盖已有文件')+' · '+offer.name,properties:['openDirectory','createDirectory']}:
    {title:tr('选择发送给执行端的文件'),properties:['openFile'],filters:[{name:tr('测试文件'),extensions}]});
  if(result.canceled)return null;
  const item=result.filePaths[0];
  if(!item||!path.isAbsolute(item)||item.startsWith('\\\\')||parent.isDestroyed())deny();
  return item;
}

async function createOffer(file,current) {
  const name=path.basename(file);
  const stat=await fs.lstat(file);
  if (!safeName(name)||!stat.isFile()||!stat.size||stat.size>maxFile) deny();
  const sha=createHash('sha256');
  const source=await fs.open(file,'r');
  try{
    if (!same(await source.stat(),stat)) deny();
    for await(const part of source.createReadStream({autoClose:false,end:stat.size-1,highWaterMark:block})){
      check(current);sha.update(part);
    }
    if (!same(await source.stat(),stat)) deny();
  } finally {await source.close();}
  const descriptor={id:randomUUID(),name,size:stat.size,sha:sha.digest('hex')};
  let busy=false;
  return {descriptor,async read(index){
    if(busy||!Number.isSafeInteger(index)||index<0||index*block>=descriptor.size)deny();
    check(current);busy=true;
    let handle;
    try{
      handle=await fs.open(file,'r');
      if (!same(await handle.stat(),stat))deny();
      const bytes=Buffer.alloc(Math.min(block,stat.size-index*block));
      const result=await handle.read(bytes,0,bytes.length,index*block);
      if(result.bytesRead!==bytes.length)deny();
      check(current);
      return {data:bytes.toString('base64')};
    }finally{busy=false;await handle?.close();}
  }};
}

async function receiveFile(folder,descriptor,read,current,progress) {
  if(!meta(descriptor))deny();
  check(current);
  const canonical=await fs.realpath(folder);
  if(canonical.startsWith('\\\\')||!(await fs.lstat(canonical)).isDirectory())deny();
  const stage=await fs.mkdtemp(path.join(canonical,'.wb-receive-'));
  const partial=path.join(stage,'part');
  const target=path.join(canonical,descriptor.name);
  let handle;
  try {
    handle=await fs.open(partial,'wx',0o600);
    const hash=createHash('sha256');
    for(let index=0,offset=0;offset<descriptor.size;index++){
      check(current);
      const {data}=await read(index);
      if(typeof data!=='string'||data.length>block*4/3)deny();
      const bytes=Buffer.from(data,'base64');
      if(bytes.length!==Math.min(block,descriptor.size-offset))deny();
      check(current);
      await handle.writeFile(bytes);
      hash.update(bytes);offset+=bytes.length;
      progress(offset);
    }
    if(hash.digest('hex')!==descriptor.sha)deny();
    await handle.close();handle=null;
    if(await fs.realpath(folder)!==canonical)deny();
    check(current);
    // Never replace, open, execute, or install the received file.
    await fs.link(partial,target);
  }finally{
    await handle?.close().catch(()=>{});
    await fs.unlink(partial).catch(()=>{});
    await fs.rmdir(stage).catch(()=>{});
  }
}

function sender(room,choose=pick) {
  let file;
  function view(pair){
    const state=room.view(pair);
    if (state && state.id===file?.session && state.role!=='guest')return {...state,offer:file.descriptor};
    return state;
  }
  async function share(request){
    const id=request.id;
    const current=()=>room.view()?.id===id && room.view()?.approved===true;
    check(current);
    if(request.kind==='withdraw'){file=null;return;}
    if(request.kind!=='offer')deny();
    const chosen=await choose();
    if(!chosen)return;
    check(current);
    const next=await createOffer(chosen,current);
    check(current);file={session:id,...next};
  }
  async function read(pair,request){
    const state=view(pair);
    if(!file||state?.role!=='host'||state.id!==request.id||state.offer?.id!==request.fileId||!state.offer)deny();
    const held=file;
    const result=await held.read(request.index);
    if(held!==file||room.view(pair)?.id!==request.id)deny();
    return result;
  }
  return {view,share,read,clear:()=>{file=null;}};
}

function receiver(room,rpc,online,choose=pick) {
  let transfer;
  function state(){
    const session=room.read();
    return session?.offer && session.offer.id===transfer?.id ? {...transfer}:null;
  }
  async function act(request){
    const session=room.read();
    const offer=session?.offer;
    if(!online()||session?.role!=='host'||!session.approved||session.id!==request.id||!meta(offer)||offer.id!==request.fileId)deny();
    if(request.kind==='cancel'){transfer=null;return;}
    if(request.kind!=='receive'||state()?.phase==='running')deny();
    const folder=await choose(true,offer);
    if(!folder)return;
    const row=transfer={id:offer.id,phase:'running',bytes:0};
    const current=()=>Boolean(online()&&transfer===row&&room.read()?.id===session.id&&room.read()?.offer?.id===offer.id);
    void receiveFile(folder,offer,index=>rpc('roomChunk',{id:session.id,fileId:offer.id,index}),current,
      bytes=>{row.bytes=bytes;}).then(()=>{row.phase='saved';},()=>{row.phase='failed';});
  }
  return {act,state};
}
module.exports={sender,receiver,createOffer,receiveFile,meta};
