'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const {tr}=require('./localization.cjs');
const digest=value=>typeof value==='string' && /^[a-f\d]{64}$/i.test(value);
const text=value=>typeof value==='string' && value===value.trim() && /^[^\x00-\x1f\x7f]{1,250}$/.test(value);
const invalid=()=>Error(tr('构建清单或搜索记录无效，请检查构建关系并重新加载。'));
const known=value=>text(value) && !['unknown','null','undefined'].includes(value.toLowerCase());

function normalize(input) {
  if(!input || !['rk','mtk'].includes(input.platform) || !known(input.product) || !known(input.hardware) ||
      !Array.isArray(input.builds) || input.builds.length<2 || input.builds.length>500) throw invalid();
  const builds=input.builds.map(row=>{
    const {order,build,parent,branch,source,available,sha256}=row || {};
    if(!Number.isSafeInteger(order) || order<=0 || !Number.isSafeInteger(parent) || parent<0 || parent>=order ||
        !known(build) || !text(branch) || !text(source) || typeof available!=='boolean' || !digest(sha256)) throw invalid();
    return {order,build,parent,branch,source,available,sha256:sha256.toLowerCase()};
  }).sort((a,b)=>a.order-b.order);
  if(builds.at(-1).order-builds[0].order>5000 ||
     ['order','build','sha256'].some(field=>new Set(builds.map(row=>row[field])).size!==builds.length)) throw invalid();
  return {platform:input.platform,product:input.product,hardware:input.hardware,builds};
}

function plan(manifest,active) {
  const {builds}=normalize(manifest);
  const observed=new Map(),reasons=new Set();
  if(builds.some((b,i)=>b.branch!==builds[0].branch || (i && b.parent!==b.order-1))) reasons.add('branch');
  for(const mark of active){
    if(!builds.some(b=>b.order===mark.order)) throw invalid();
    if(!['pass','fail'].includes(mark.verdict)) reasons.add(mark.verdict==='intermittent'?'intermittent':'unknown');
    const prior=observed.get(mark.order);
    if(prior && prior!==mark.verdict) reasons.add('intermittent');
    observed.set(mark.order,mark.verdict);
  }
  const segments=[];
  let lower=null,upper=null,lastPass=null;
  for(const {order} of builds){
    const verdict=observed.get(order);
    if(verdict==='pass'){
      if(upper!==null) reasons.add('mixed');
      lastPass=order;
      lower=order;
    }
    if(verdict==='fail'){
      if(lastPass!==null) segments.push([lastPass,order]);
      lastPass=null;
      upper ??=order;
    }
  }
  const remaining=builds.filter(b=>!observed.has(b.order) && b.available).map(b=>b.order);
  const result={lower,upper,segments,remaining,missing:[],next:null,reasons:[...reasons]};
  if(reasons.size) return {...result,kind:'hold',lower:null,upper:null};
  if(lower===null || upper===null) return {...result,kind:'boundaries'};
  for(let i=lower+1;i<upper;i++) if(!remaining.includes(i)) result.missing.push(i);
  const middle=(lower+upper)/2;
  const choices=remaining.filter(n=>n>lower && n<upper).sort((a,b)=>Math.abs(a-middle)-Math.abs(b-middle)||a-b);
  return {...result,kind:choices.length?'recommend':'interval',next:choices[0]??null};
}

// Check the last recorded write on this station. Never skip an intervening
// incomplete/replaced write to make an older matching receipt look valid.
function linkTrials(input,trials,receipts) {
  const manifest=normalize(input),eligible=[],excluded=[];
  const anchor=trials[0];
  for(const trial of trials) {
    const item=manifest.builds.find(b=>b.build===trial.build);
    if(!item) continue;
    // A later read-only check is not a new flash and cannot change earlier tests.
    const applicable=receipts.filter(r=>r.stationId===trial.stationId && r.writtenAt<=trial.endedAt &&
      (!r.recheckOf || r.startedAt<=trial.startedAt));
    const replaced=new Set(applicable.filter(r=>r.recheckOf).map(r=>JSON.stringify([r.jobId,r.writtenAt,r.recheckOf])));
    const list=applicable.filter(r=>!replaced.has(JSON.stringify([r.jobId,r.writtenAt,r.runId])))
      .sort((a,b)=>b.writtenAt-a.writtenAt);
    const row=list[0];
    let reason='';
    if(!digest(anchor.conditions) || anchor.conditions!==trial.conditions || anchor.stationId!==trial.stationId ||
       anchor.serial!==trial.serial || anchor.asset!==trial.asset || !trial.stationId || trial.hardware && trial.hardware!==manifest.hardware ||
       trial.product && trial.product!==manifest.product) reason='target';
    else if(!row || !Number.isFinite(trial.startedAt) || !(trial.endedAt>=trial.startedAt) ||
       row.schemaVersion!==1 || row.source!=='real' || row.phase!=='done' || row.write!=='written' ||
       row.boot!=='pass' || row.functional!=='pass' || row.proof?.source!=='usb-station-product' ||
       !(row.writtenAt<=row.bootAt && row.bootAt<=trial.startedAt) || row.writtenAt===list[1]?.writtenAt) reason='receipt';
    else if(row.platform!==manifest.platform || row.product!==manifest.product || row.proof.hardware!==manifest.hardware ||
       row.revision!==trial.revision || row.checks?.build?.status!=='pass' || row.checks.build.actual!==item.build ||
       !digest(row.sha256) || row.sha256.toLowerCase()!==item.sha256) reason='build';
    else if(!digest(row.serialHash) || !digest(trial.asset) && !digest(trial.serial) ||
       trial.serial && trial.serial!==row.serialHash || trial.asset && trial.asset!==row.boardHash) reason='target';
    if(reason) {excluded.push({order:item.order,taskId:trial.taskId,reason});continue;}
    if(eligible.length && eligible[0].serial!==row.serialHash) {
      excluded.push({order:item.order,taskId:trial.taskId,reason:'target'});continue;
    }
    eligible.push({order:item.order,taskId:trial.taskId,runId:row.runId,verdict:trial.verdict,jobId:row.jobId,serial:row.serialHash});
  }
  return {eligible:eligible.map(({serial:_serial,...item})=>item),excluded};
}

async function read(file,limit) {
  const stat=await fs.lstat(file);
  if(!stat.isFile() || stat.nlink!==1 || stat.size>limit) throw invalid();
  return JSON.parse(await fs.readFile(file,'utf8'));
}
async function loadReceipts(directory) {
  const root=path.join(directory,'post-flash-acceptance');
  const files=await fs.readdir(root).catch(error=>{if(error.code==='ENOENT') return [];throw error;});
  if (!files.length) return [];
  if(await fs.realpath(root)!==root) throw invalid();
  const results=[];
  for(const file of files.filter(name=>/^[a-f\d-]{36}\.json$/i.test(name))) {
    const row=await read(path.join(root,file),128*1024);
    if(row.runId+'.json'!==file) throw invalid();
    results.push(row);
  }
  return results;
}

function createBisectStore(directory) {
  const root=path.join(directory,'firmware-bisect');
  let busy=false;
  async function apply({action,manifest,revision,taskId},trials) {
    if(busy || !digest(trials?.[0]?.conditions) || !['create','resume','mark','match','undo','extend'].includes(action)) throw invalid();
    busy=true;
    try {
      const key=trials[0].conditions;
      const file=path.join(root,key+'.json');
      await fs.mkdir(root,{recursive:true});
      if(await fs.realpath(root)!==root) throw invalid();
      let state=await read(file,2*1024*1024).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(!state && action==='resume') return null;
      if(action==='create'){
        if(state || typeof manifest!=='string' || manifest.length>512000) throw invalid();
        state={version:1,conditions:key,revision:1,manifest:normalize(JSON.parse(manifest)),events:[]};
      }
      if(!state || state.version!==1 || state.conditions!==key || !Array.isArray(state.events) ||
         state.revision!==state.events.length+1 || action!=='create' && action!=='resume' && revision!==state.revision) throw invalid();
      if(action==='extend'){
        if(typeof manifest!=='string' || manifest.length>512000) throw invalid();
        const extended=normalize(JSON.parse(manifest)),old=state.manifest;
        if(['product','platform','hardware'].some(field=>extended[field]!==old[field]) || old.builds.some(row=>
          !extended.builds.some(next=>JSON.stringify({...next,available:row.available})===JSON.stringify(row)))) throw invalid();
        state.manifest=extended;
      }
      const links=linkTrials(state.manifest,trials,await loadReceipts(directory));
      const active=[];
      for(const event of state.events) {
        if(event.action==='mark') active.push(event);
        else if(event.action==='extend') continue;
        else if(event.action==='undo' && active.at(-1)?.taskId===event.taskId) active.pop();
        else throw invalid();
      }
      let change=action==='extend' ? {action,orders:state.manifest.builds.map(b=>b.order)} : null;
      if(action==='match'){
        for(const row of links.eligible){
          if(active.some(event=>event.taskId===row.taskId))continue;
          const mark={action:'mark',...row,at:Date.now()};
          state.events.push(mark);
          active.push(mark);
          state.revision++;
        }
      }
      if(action==='mark'){
        const mark=links.eligible.find(row=>row.taskId===taskId);
        if(!mark || active.some(event=>event.taskId===taskId)) throw invalid();
        change={action,...mark};
        active.push(change);
      } else if(action==='undo') {
        const old=active.pop();
        if(!old) throw invalid();
        change={action,taskId:old.taskId,order:old.order};
      }
      const verified=active.map(mark=>links.eligible.some(row=>row.taskId===mark.taskId && row.order===mark.order &&
        row.runId===mark.runId && row.verdict===mark.verdict) ? mark : {...mark,verdict:'unknown'});
      const result=plan(state.manifest,verified);
      if(change){
        state.revision++;
        state.events.push({...change,at:Date.now(),lower:result.lower,upper:result.upper,next:result.next,kind:result.kind});
      }
      if(change || action==='create' || action==='match'){
        const body=JSON.stringify(state)+'\n';
        if(Buffer.byteLength(body)>2*1024*1024) throw invalid();
        await atomicWriteAsync(file,body);
      }
      return {...state,...links,active:verified,plan:result};
    } catch {throw invalid();}
    finally {busy=false;}
  }
  return {apply};
}

module.exports={plan,linkTrials,createBisectStore,normalize,loadReceipts};
