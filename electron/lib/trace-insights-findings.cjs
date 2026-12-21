'use strict';

const numeric=Number.isFinite;
const severity={high:3,medium:2,info:1};
const fields=['source','id','type','startMs','endMs','durationMs','pid','tid','process','thread','label'];
function evidence(row) {
  return Object.fromEntries(fields.filter(key=>row[key]!=null).map(key=>[key,row[key]]));
}

function problems(sections,target) {
  const candidates=[];
  const add=(kind,row,code,impact,level,confidence='observed')=>{
    candidates.push({kind,row,code,impact,level,confidence});
  };
  const budget=target.refreshHz?1000/target.refreshHz:null;
  for(const row of sections.frames.rows){
    if(row.problem)add('frames',row,row.problem+':'+row.label,Math.max(1,row.overrunMs||row.durationMs),
      row.problem==='drop'?'high':'medium',row.problem==='overBudget'?'correlated':'observed');
  }
  for(const row of sections.scheduling.rows){
    if(row.type==='delay'&&row.durationMs>=(budget||50))
      add('scheduling',row,row.state+':'+row.label,row.durationMs,row.durationMs>=100?'high':'medium');
  }
  for(const row of sections.binder.rows){
    if(row.synchronous&&row.durationMs>=(row.isMain?budget||20:100))
      add('binder',row,row.serverProcess+':'+row.label,row.durationMs,row.isMain&&row.durationMs>=100?'high':'medium');
  }
  for(const row of sections.locks.rows){
    if(row.durationMs>=(row.isMain?budget||20:100))
      add('locks',row,row.ownerMethod+':'+row.label,row.durationMs,row.isMain&&row.durationMs>=100?'high':'medium');
  }
  for(const row of sections.startup.rows){
    if(row.durationMs>=1000)add('startup',row,row.type+':'+row.label,row.durationMs,'medium');
  }
  for(const row of sections.anr.rows)add('anr',row,row.type,row.timeoutMs||1,'high');
  for(const row of sections.gc.rows){
    if(row.durationMs>=(row.type==='pause'?budget||20:100))
      add('gc',row,row.label,row.durationMs,row.type==='pause'?'medium':'info');
  }
  for(const row of sections.input.rows){
    const delay=row.endToEndMs??row.durationMs;
    if(delay>=100)add('input',row,row.label,delay,'medium',row.speculative?'correlated':'observed');
  }
  for(const row of sections.memory.rows){
    if(row.growthBytes>=32*1024*1024)add('memory',row,row.label,row.growthBytes/1048576,'info');
  }
  for(const row of sections.graphics.rows){
    if(row.durationMs>=100)add('graphics',row,row.type,row.durationMs,'medium');
  }
  for(const row of sections.stability.rows){
    if(row.type==='cooling'&&row.maximum>0)add('stability',row,row.label,1,'info');
  }
  return candidates;
}

// Follow explicit contention edges. Temporal overlap is weaker evidence;
// only compare the same process incarnation and constrain the time window.
function contextFor(kind,focus,sections) {
  const result=[],seen=new Set([focus]);
  function link(row,relation){
    if(!row||seen.has(row)||result.length===6)return;
    seen.add(row);
    result.push({...evidence(row),relation});
  }
  if(kind==='binder'&&numeric(focus.serverStartMs)&&focus.serverMs>=0){
    link({id:focus.replyId,source:'slice',pid:focus.serverPid,tid:focus.serverTid,process:focus.serverProcess,
      thread:focus.serverThread,startMs:focus.serverStartMs,endMs:focus.serverStartMs+focus.serverMs,
      durationMs:focus.serverMs,label:focus.label},'server');
  }
  const locks=sections.locks.rows;
  function owners(start){
    let row=start;
    for(let depth=0;depth<5&&row;depth++){
      if(row.ownerTid!=null)link({...row,tid:row.ownerTid,thread:row.ownerThread,
        label:row.ownerMethod||row.ownerThread},'owner');
      const next=locks.find(r=>r.id===row.parentId||r.id===row.childId&&r.tid===row.ownerTid);
      if(!next||seen.has(next))break;
      link(next,'chain');
      row=next;
    }
  }
  if(kind==='locks')owners(focus);
  if(kind==='anr'||kind==='frames'||kind==='input'||kind==='startup'){
    const begin=kind==='anr'?focus.startMs-(focus.timeoutMs||focus.defaultTimeoutMs||5000):focus.startMs;
    const end=kind==='input'&&focus.endToEndMs>0?(focus.readMs??focus.startMs)+focus.endToEndMs:focus.endMs;
    const nearby=['binder','locks','scheduling','gc','graphics'].flatMap(id=>sections[id].rows)
      .filter(r=>r.upid!=null&&r.upid===focus.upid&&r.type!=='state'&&r.startMs<end&&r.endMs>begin
        &&(r.synchronous==null||r.synchronous))
      .sort((a,b)=>(Number(b.isMain)||0)-(Number(a.isMain)||0)||b.durationMs-a.durationMs);
    for(const row of nearby.slice(0,4)){
      link(row,'overlap');
      if(row.ownerTid!=null)owners(row);
      if(row.replyId!=null)link(locks.find(r=>r.replyId===row.replyId),'chain');
    }
  }
  return result;
}

function rankFindings(sections,target) {
  const groups=new Map();
  for(const item of problems(sections,target)){
    const {kind,row,code}=item;
    const key=JSON.stringify([kind,row.upid??row.pid,row.tid,code]);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  const ranked=[];
  const emphasis={
    launch:['startup','binder','locks','gc'],frames:['frames','graphics','input'],
    ui:['frames','input','graphics','locks'],memory:['memory','gc'],boot:['boot','startup','stability'],
  };
  const launches=sections.startup.rows.filter(row=>row.source==='android_startups');
  for(const group of groups.values()){
    group.sort((a,b)=>severity[b.level]-severity[a.level]||b.impact-a.impact);
    const {kind,row,level,confidence,impact}=group[0];
    const count=group.length;
    // Prefer confirmed targets over unrelated background work in whole-device imports.
    const inLaunch=target.scene==='launch'&&launches.some(r=>Number.isInteger(r.upid)&&r.upid===row.upid&&
      row.startMs<r.endMs&&row.endMs>r.startMs);
    const relevance=(inLaunch?125:0)+(emphasis[target.scene]?.includes(kind)?40:0);
    const score=severity[level]*100+(kind==='anr'?400:0)+relevance+Math.log2(1+impact)*3+Math.log2(count)*7;
    const metrics={};
    for(const key of ['durationMs','overrunMs','budgetMs','serverMs','queueMs','growthBytes','handlingMs','endToEndMs'])
      if(numeric(row[key]))metrics[key]=row[key];
    if(group.every(i=>numeric(i.row.durationMs)))metrics.totalMs=group.reduce((sum,i)=>sum+i.row.durationMs,0);
    ranked.push({kind,row,level,confidence,score,count,metrics,repeats:group.slice(1,3).map(i=>evidence(i.row))});
  }
  return ranked.sort((a,b)=>b.score-a.score||a.row.startMs-b.row.startMs).slice(0,60).map(item=>{
    const {kind,row,level,confidence,score,count,metrics,repeats}=item;
    return {...evidence(row),id:kind+':'+row.id,kind,severity:level,confidence,count,score,metrics,
      evidence:[evidence(row),...contextFor(kind,row,sections),...repeats],advice:[kind]};
  });
}

module.exports={rankFindings};
