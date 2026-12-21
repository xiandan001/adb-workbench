'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {crc32}=require('node:zlib');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const {exact,redactText,normalizeForm}=require('./feedback-policy.cjs');
const {tr}=require('./localization.cjs');
const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const invalid=()=>Error(tr('现场包未通过校验，已隔离，不会作为有效材料。'));
const unavailable=()=>Error(tr('现场材料不可用，请核对本机权限、原问题编号与空间。'));
const sources=['observation','serial','photo','log'];
const needs={boot:['observation','serial','photo'],black:['observation','photo','log'],wifi:['observation','log'],
  app:['observation','log'],serial:['observation','serial'],freeze:['observation','log']};
function gaps(scenario,events) {
  return needs[scenario].filter(source=>!events.some(e=>e.source===source && e.status==='ok' && e.text.trim()));
}
const safe=value=>redactText(value).replace(/(?:account|username|login|账号|帐号|用户名|密码|口令|密钥)["'\s]*[:=：][^\r\n]*/gi,'[***]')
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'');
const stamp=n=>Number.isSafeInteger(n) && n>0 && n<8640000000000000;

function image(text) {
  if(!text || text.length>3000000 || !/^[a-z\d+/]+=*$/i.test(text))throw invalid();
  const bytes=Buffer.from(text,'base64');
  if(bytes.length<45 || bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' ||
    bytes.readUInt32BE(16)>960 || bytes.readUInt32BE(20)>540) throw invalid();
  let data=false;
  for(let offset=8;offset+12<=bytes.length;){
    const size=bytes.readUInt32BE(offset),name=bytes.toString('ascii',offset+4,offset+8);
    const end=offset+8+size;
    if(end+4>bytes.length || !['IHDR','IDAT','IEND','sRGB','pHYs','gAMA','cHRM'].includes(name) ||
      crc32(bytes.subarray(offset+4,end))!==bytes.readUInt32BE(end)) throw invalid();
    if((offset===8)!==(name==='IHDR') || name==='IHDR' && size!==13)throw invalid();
    if(name==='IDAT')data=true;
    if(name==='IEND' && !size && data && end+4===bytes.length)return text;
    offset=end+4;
  }
  throw invalid();
}

function parsePackage(raw) {
  if(typeof raw!=='string' || Buffer.byteLength(raw)>4194304)throw invalid();
  const envelope=JSON.parse(raw),p=envelope?.payload;
  if(!exact(envelope,['payload','sha256']) || !exact(p,['version','id','caseId','kind','scenario','authorized','events','createdAt']) ||
    p.version!==1 || !uuid(p.id) || !uuid(p.caseId) || !stamp(p.createdAt) ||
    !['incident','supplement','baseline'].includes(p.kind) || typeof p.scenario!=='string' || !Object.hasOwn(needs,p.scenario) ||
    !Array.isArray(p.authorized) || p.authorized.length>3 || !p.authorized.every(key=>sources.slice(1).includes(key)) ||
    !Array.isArray(p.events) || p.events.length>4 || !p.events.length || hash(JSON.stringify(p))!==envelope.sha256) throw invalid();
  const events=p.events.map(e=>{
    if(!exact(e,['source','status','text','at']) || !stamp(e.at) || !sources.includes(e.source) ||
       e.source!=='observation' && !p.authorized.includes(e.source) || typeof e.text!=='string' ||
       !['ok','denied','unavailable','cancelled','space'].includes(e.status) ||
       !['ok','cancelled'].includes(e.status) && e.text || e.source!=='photo' && e.text.length>65536)throw invalid();
    return {...e,text:e.source==='photo' && e.text ? image(e.text) : safe(e.text)};
  });
  if(new Set(events.map(e=>e.source)).size!==events.length || !events.some(e=>e.text.trim()))throw invalid();
  return {...p,events,sha256:envelope.sha256,missing:gaps(p.scenario,events)};
}

async function readFile(file,max=4194304) {
  const stat=await fs.lstat(file);
  if(!stat.isFile() || stat.nlink!==1 || stat.size>max)throw invalid();
  const handle=await fs.open(file,'r');
  try{
    const current=await handle.stat();
    if(current.ino!==stat.ino || current.dev!==stat.dev || current.size!==stat.size) throw invalid();
    const bytes=await handle.readFile();
    if(bytes.length!==stat.size) throw invalid();
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }finally{await handle.close();}
}

function createInbox({directory,readTask}) {
  const root=path.resolve(directory);
  async function ensure(sub='') {
    const dir=path.join(root,sub);
    await fs.mkdir(dir,{recursive:true});
    if(await fs.realpath(dir)!==dir) throw unavailable();
    return dir;
  }
  async function index(id) {
    if(!uuid(id)) throw unavailable();
    const file=path.join(await ensure(),id+'.json');
    try{
      const item=JSON.parse(await readFile(file,512*1024));
      if(item.caseId!==id || !Array.isArray(item.parts) || item.parts.length>16 ||
          !item.parts.every(p=>uuid(p.id) && /^[\da-f]{64}$/.test(p.sha256))) throw unavailable();
      return item;
    }catch(e){if(e.code==='ENOENT')return null;throw unavailable();}
  }
  async function save(item) {
    const body=JSON.stringify(item);
    if(Buffer.byteLength(body)>512*1024)throw unavailable();
    await atomicWriteAsync(path.join(await ensure(),item.caseId+'.json'),body);
  }
  async function quarantine() {
    await atomicWriteAsync(path.join(await ensure('quarantine'),randomUUID()+'.json'),JSON.stringify({status:'rejected',at:Date.now()}));
    throw invalid();
  }
  async function receive(file) {
    let pack;
    try {pack=parsePackage(await readFile(file));}
    catch(error){
      if(['ENOENT','EACCES','EPERM'].includes(error.code))throw unavailable();
      return quarantine();
    }
    const {id,caseId,sha256,scenario,kind,createdAt}=pack;
    let item=await index(caseId);
    const duplicate=item?.parts.find(row=>row.id===id);
    if(duplicate?.sha256===sha256)return {caseId,duplicate:true};
    if(duplicate || item && (kind!=='supplement' || scenario!==item.scenario || item.kind==='baseline'))return quarantine();
    if(!item && kind==='supplement')throw unavailable();
    item ||= {caseId,scenario,kind,createdAt,parts:[],retests:[],draft:null};
    if(item.parts.length>=16)throw unavailable();
    const body=JSON.stringify(pack),stored=hash(body);
    const dest=path.join(await ensure('packages'),stored+'.json');
    await atomicWriteAsync(dest,body);
    item.parts.push({id,sha256,stored});
    await save(item);
    return {caseId,duplicate:false};
  }
  async function open(caseId) {
    const item=await index(caseId);
    if(!item)throw unavailable();
    const events=[];
    let bytes=0;
    for(const {id,stored} of item.parts){
      if(!/^[a-f\d]{64}$/.test(stored))throw unavailable();
      const raw=await readFile(path.join(await ensure('packages'),stored+'.json'),5*1024*1024);
      bytes+=Buffer.byteLength(raw);
      if(hash(raw)!==stored || bytes>32*1024*1024) throw unavailable();
      const data=JSON.parse(raw);
      if(data.id!==id || data.caseId!==caseId || data.scenario!==item.scenario)throw unavailable();
      for(const e of data.events)events.push({...e,partId:id});
    }
    return {...item,events:events.sort((a,b)=>a.at-b.at),missing:gaps(item.scenario,events)};
  }
  async function list(){
    const names=await fs.readdir(await ensure()),items=[];
    for(const name of names) {
      if(!name.endsWith('.json') || !uuid(name.slice(0,-5)))continue;
      try{
        const {caseId,kind,scenario,createdAt,parts}=await index(name.slice(0,-5));
        items.push({caseId,kind,scenario,createdAt,count:parts.length});
      }catch{ /* Damaged local metadata is not a valid inbox item. */ }
    }
    return items.sort((a,b)=>b.createdAt-a.createdAt);
  }
  async function draft(id,edit) {
    const {events,...item}=await open(id);
    if(item.kind==='baseline') throw unavailable();
    if(item.draft && !edit)return item.draft;
    const observation=events.filter(e=>e.source==='observation').map(e=>e.text).join('\n');
    const form=normalizeForm({title:edit?.title ?? tr('现场问题 {0}',{0:id.slice(0,8)}),description:edit?.description ??
      (observation.slice(0,3600) || tr('现场问题 {0}',{0:id})),category:item.scenario==='serial'?'serial':'devices',
      steps:'',expected:'',includeLogs:false,includeEnvironment:false});
    item.draft={...form,id:item.draft?.id || randomUUID(),updatedAt:Date.now()};
    await save(item);return item.draft;
  }
  async function retest(id,taskId,authorized){
    if(authorized!==true || typeof taskId!=='string' || !/^task-\d+-[a-f\d]{1,32}$/i.test(taskId))throw unavailable();
    const item=await index(id),run=await readTask(taskId);
    if(!item || item.kind==='baseline' || run?.id!==taskId || !['success','failed','cancelled'].includes(run.status))throw unavailable();
    const old=item.retests.find(ref=>ref.id===taskId);
    if(old)return old;
    const ref={id:taskId,status:run.status,scriptName:safe(String(run.scriptName || '').slice(0,180)),at:Date.now()};
    item.retests.push(ref);await save(item);return ref;
  }
  async function compare(id,baselineId){
    const sample=await open(id),normal=await open(baselineId);
    if(normal.kind!=='baseline' || sample.kind==='baseline' || normal.scenario!==sample.scenario)throw unavailable();
    const changes=[];
    for(const source of sources){
      const latest=record=>record.events.filter(e=>e.source===source && e.text).at(-1)?.text || '';
      const a=latest(normal),b=latest(sample);
      if(!a && !b)continue;
      changes.push({source,status:!a||!b?'missing':a===b?'same':'different',normal:a,observed:b});
    }
    return {changes};
  }
  return {receive,open,list,draft,retest,compare};
}

function registerField(ipcMain,{directory,getMainWindow,dialog,readTask,createAI}) {
  let inbox,busy=false;
  ipcMain.handle('artifacts:field',async(event,args)=>{
    const owner=getMainWindow();
    const owns=()=>owner && owner===getMainWindow() && !owner.isDestroyed() && event?.sender===owner.webContents &&
      !!event.senderFrame && event.senderFrame===owner.webContents.mainFrame;
    if(!owns() || busy || !args || typeof args.action!=='string')return {ok:false};
    busy=true;
    try{
      const box=inbox ||= createInbox({directory:typeof directory==='function'?directory():directory,readTask});
      const {action,caseId}=args;
      let value;
      if(action==='helper'){
        const picked=await dialog.showSaveDialog(owner,{title:tr('保存离线现场助手'),defaultPath:'Veylo-Field.html',filters:[{name:'HTML',extensions:['html']}],properties:['showOverwriteConfirmation']});
        if(picked.canceled || !picked.filePath || !owns())return {ok:true,cancelled:true};
        if(path.extname(picked.filePath).toLowerCase()!=='.html')throw unavailable();
        await atomicWriteAsync(picked.filePath,await fs.readFile(path.join(__dirname,'../assets/field-assistant.html'),'utf8'));
        value={saved:true};
      }else if(action==='receive'){
        const picked=await dialog.showOpenDialog(owner,{title:tr('接收现场包'),properties:['openFile'],filters:[{name:'Veylo',extensions:['awbfield']}]});
        if(picked.canceled || !picked.filePaths?.[0] || !owns())return {ok:true,cancelled:true};
        value=await box.receive(picked.filePaths[0]);
      }else if(action==='list')value=await box.list();
      else if(action==='open')value=await box.open(caseId);
      else if(action==='draft')value=await box.draft(caseId,args.edit);
      else if(action==='compare')value=await box.compare(caseId,args.baselineId);
      else if(action==='retest')value=await box.retest(caseId,args.taskId,args.authorized);
      else if(action==='ai' && args.authorized===true){
        const record=await box.open(caseId);
        const text=record.events.filter(e=>e.source!=='photo' && e.text).map(e=>e.source+' '+new Date(e.at).toISOString()+'\n'+e.text).join('\n\n');
        if(!text || !owns())throw unavailable();
        await createAI({origin:'artifact',title:tr('现场问题 {0}',{0:caseId.slice(0,8)}),deviceId:'',
          question:tr('请仅依据现场材料分析现象，明确证据不足之处。'),text:text.slice(0,65536),truncated:text.length>65536});
        value={prepared:true};
      }else return {ok:false};
      return owns()?{ok:true,value}:{ok:false};
    }catch(error){return {ok:false,error:error.message===invalid().message?error.message:unavailable().message};}
    finally{busy=false;}
  });
}
module.exports={registerField,createInbox,parsePackage};
