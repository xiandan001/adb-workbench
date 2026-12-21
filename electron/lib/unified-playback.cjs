const {createHash}=require('node:crypto');
const {redactWorkspaceText}=require('./ai-workspace-redaction.cjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sources={protocol:'serial',log:'logs',state:'connection',action:'task',round:'task',metric:'performance',screen:'screen',camera:'camera',capture:'capture',trace:'trace'};
const safeText=(value,length=512)=>typeof value==='string'?redactWorkspaceText(value.slice(0,length)):'';
const isTime=Number.isFinite;
const idFor=(clip,row,index)=>hash([clip.id,row.partId||'local',row.partId&&row.line?row.line:index].join(':')).slice(0,28);

function playback({clip,events,missing=0},filter=clip){
  const start=clip.mono-clip.beforeMs;
  let segment=0;
  const seen=new Set(),result=[];
  for(const [index,row] of events.entries()){
    if(!Object.hasOwn(sources,row.source))continue;
    if(row.runId && filter.runId && row.runId!==filter.runId ||
      row.round!=null && filter.round!=null && row.round!==filter.round ||
      row.targetIndex!=null && filter.targetIndex!=null && row.targetIndex!==filter.targetIndex)continue;
    if(row.kind==='reboot')segment++;
    const proofRef=idFor(clip,row,index);
    const aligned=isTime(row.mono) && isTime(start);
    seen.add(row.source);
    result.push({...row,proofRef,segment,offsetMs:aligned?Math.max(0,row.mono-start):null,
      clock:aligned?'host-monotonic':'unaligned',uncertaintyMs:row.uncertaintyMs??null});
  }
  return {clip,events:result,missing:[...['log','protocol','screen','metric'].filter(s=>!seen.has(s)),
    ...(missing?['part']:[]),...(clip.gaps||clip.interrupted||clip.dropped?['gap']:[])],damaged:missing};
}

function buildPackage(input){
  const view=playback(input);
  const files=new Map(),groups=new Map();
  const {id,round,owner,triggerVersion,kind}=view.clip;
  const index={schemaVersion:1,clip:{id,round,owner,triggerVersion,kind},clock:'host-monotonic',missing:view.missing,files:[]};
  for(const event of view.events){
    const {source,png,proofRef,segment,mono,at,sourceAt,offsetMs,uncertaintyMs,runId,round,stepId,transactionId,tx,kind,cpu,memory,temperature}=event;
    let image;
    if(['screen','camera','capture'].includes(source)&&typeof png==='string'){
      image=proofRef+'.png';files.set(image,Buffer.from(png,'base64'));
    }
    const text=safeText(event.text||event.label||event.error||kind||source,4096);
    const summary={source,proofRef,segment,mono,at,sourceAt,offsetMs,uncertaintyMs,runId,round,stepId,transactionId,targetIndex:event.targetIndex,
      ...(event.simulated===true||tx?.simulated===true?{simulated:true}:{}),
      kind,cpu,memory,temperature,status:event.status,text,image,tx:tx && Object.fromEntries(['medium','status','title','commandId','tx','ack','rx',
        'completion','expected','actual'].filter(key=>tx[key]!=null).map(key=>[key,safeText(String(tx[key]),2048)]))};
    const line=JSON.stringify(summary)+'\n';
    let current=groups.get(source);
    if(!current || current.size+Buffer.byteLength(line)>512*1024){
      if(current)files.set(current.name,Buffer.from(current.rows.join('')));
      const n=(current?.n||0)+1;
      current={name:source+(n===1?'':'-'+n)+'.jsonl',n,size:0,rows:[]};
      groups.set(source,current);
    }
    current.rows.push(line);current.size+=Buffer.byteLength(line);
  }
  for(const g of groups.values())files.set(g.name,Buffer.from(g.rows.join('')));
  for(const [name,bytes] of files)index.files.push({name,sha256:hash(bytes),bytes:bytes.length});
  files.set('index.json',Buffer.from(JSON.stringify(index)));
  return files;
}

function linkedEvent(row) {
  if(!['round','action','protocol'].includes(row.source)||typeof row.runId!=='string'||!Number.isSafeInteger(row.round)||
    !Number.isSafeInteger(row.targetIndex)||row.targetIndex<0)return {};
  const roundRef=hash(JSON.stringify([row.runId,row.targetIndex,row.round,row.segment])).slice(0,24);
  const stepRef=typeof row.stepId==='string'?hash(JSON.stringify([roundRef,row.stepId])).slice(0,24):null;
  const link={flightKind:row.source,roundRef,stepRef};
  const tx=row.tx;
  if(row.source!=='protocol'||!tx||typeof tx.commandId!=='string'||!/^(?:lango|tcl)-\d{3}$/.test(tx.commandId)||
      !['rs232','ip-control'].includes(tx.medium))return link;
  const frame=value=>typeof value==='string'&&/^(?:[0-9a-f]{2}){1,256}$/i.test(value)?value.toUpperCase():null;
  const ack=frame(tx.ack), rx=frame(tx.rx);
  return {...link,simulated:row.simulated===true,protocol:{medium:tx.medium,commandId:tx.commandId,tx:frame(tx.tx),ack,
    rx:rx===ack||['final-timeout','acknowledged','timeout'].includes(tx.status)?null:rx}};
}

async function readPackage(entries,read){
  const name='evidence/index.json';
  if(!entries.has(name)||entries.get(name).bytes>512*1024)throw Error('manifest');
  const index=JSON.parse(await read(name));
  if(index.schemaVersion!==1||!Array.isArray(index.files)||index.files.length>512)throw Error('schema');
  const events=[],rejected=new Set(),verified=new Set(),unaligned=[];
  let total=0,partial=!!index.missing?.length;
  for(const file of index.files){
    if(typeof file.name!=='string'||!/^([a-z]+(-\d+)?\.jsonl|[a-f0-9]{28}\.png)$/.test(file.name))throw Error('member');
    const key='evidence/'+file.name;
    if(verified.has(key)||rejected.has(key))throw Error('duplicate');
    const entry=entries.get(key);
    try{
      if(!entry||entry.bytes!==file.bytes||entry.bytes>4*1024**2||(total+=file.bytes)>96*1024**2)throw Error('size');
      const bytes=await read(key);
      if(hash(bytes)!==file.sha256)throw Error('hash');
      if(key.endsWith('.jsonl')){
        const lines=bytes.toString('utf8').split('\n');
        const checked=[];
        for(let i=0;i<lines.length;i++){
          if(!lines[i])continue;
          const row=JSON.parse(lines[i]);
          if(!Object.hasOwn(sources,row.source)||!/^[a-f0-9]{28}$/.test(row.proofRef))throw Error('row');
          const tx=row.tx;
          const detail=tx?['tx','ack','rx','expected','actual'].filter(k=>typeof tx[k]==='string').map(k=>k+': '+safeText(tx[k],200)).join(' · '):safeText(row.text);
          const timed=isTime(row.offsetMs)&&row.offsetMs>=0;
          const references=[{name:key,line:i+1}];
          checked.push({id:row.proofRef,proofRef:row.proofRef,...linkedEvent(row),kind:'event',source:tx?.medium==='ip-control'?'ip-control':sources[row.source],
            label:safeText(tx?.title||row.kind||row.source),status:safeText(row.status||tx?.status,32),
            detail,round:Number.isSafeInteger(row.round)?row.round:null,segment:Number.isSafeInteger(row.segment)?row.segment:null,
            anomaly:['failed','timeout','final-timeout','fail'].includes(row.status||tx?.status)||!!row.kind,
            offsetMs:timed?row.offsetMs:null,timing:timed?'host':'unknown',references,image:row.image});
        }
        events.push(...checked);
      }
      verified.add(key);
    }catch{partial=true;rejected.add(key);}
  }
  for(const key of entries.keys())if(key!==name&&!verified.has(key)){rejected.add(key);partial=true;}
  const unique=new Set();
  for(const e of events){
    if(e.image&&typeof e.image==='string'&&verified.has('evidence/'+e.image)&&e.image===e.proofRef+'.png')
      e.references.push({name:'evidence/'+e.image});
    delete e.image;
    if(unique.has(e.id))throw Error('duplicate-proof');
    unique.add(e.id);
    if(e.offsetMs===null)unaligned.push(e.references[0].name);
  }
  events.sort((a,b)=>(a.offsetMs??Infinity)-(b.offsetMs??Infinity));
  const hit=events.find(e=>e.anomaly);
  const visible=events.length>1000?events.filter(e=>e.anomaly||e.source!=='logs').slice(0,850):events;
  if(events.length>1000)visible.push(...events.filter(e=>e.source==='logs'&&!e.anomaly).slice(0,150));
  if(hit&&!visible.includes(hit))visible.push(hit);
  return {events:visible.sort((a,b)=>(a.offsetMs??Infinity)-(b.offsetMs??Infinity)),firstAnomalyId:hit?.id||null,
    partial:partial||events.length>1000,unaligned:[...new Set(unaligned)],rejected:[...rejected]};
}
async function exportFlight(store,id) {
  const {dialog,app}=require('electron');
  const fs=require('node:fs/promises'),path=require('node:path');
  const {tr}=require('./localization.cjs');
  const choice=await dialog.showSaveDialog(require('./app-context.cjs').getMainWindow(),{
    title:tr('导出复现证据包'),defaultPath:'flight-evidence.zip',filters:[{name:'ZIP',extensions:['zip']}]});
  if(choice.canceled||!choice.filePath)return {ok:true,cancelled:true};
  const {exportArtifact,isWithin}=require('./artifact-export.cjs');
  const destination=path.resolve(choice.filePath);
  const realTarget=path.join(await fs.realpath(path.dirname(destination)),path.basename(destination));
  if(isWithin(app.getPath('userData'),realTarget)||path.extname(destination).toLowerCase()!=='.zip')throw Error(tr('请选择普通文件作为导出目标。'));
  const files=buildPackage(await store.read(id));
  const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'awb-flight-'));
  try{
    for(const [name,data] of files)await fs.writeFile(path.join(root,name),data,{flag:'wx'});
    await exportArtifact({type:'flight',title:tr('长测黑匣子'),deviceId:'',rootPath:root,deletePath:root},realTarget);
    return {ok:true};
  }finally{
    if(path.basename(root).startsWith('awb-flight-')&&path.dirname(root)===path.resolve(require('node:os').tmpdir()))await fs.rm(root,{recursive:true,force:true});
  }
}
module.exports={playback,readPackage,buildPackage,exportFlight};
