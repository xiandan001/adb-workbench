const finite=Number.isFinite;
const section=(analysis,id)=>analysis?.sections?.find(item=>item.id===id);
const data=(analysis,id)=>section(analysis,id)?.rows||[];
const peak=(rows,key)=>rows.reduce((max,row)=>finite(row[key])&&(max==null||row[key]>max)?row[key]:max,null);
const target=item=>item.scene==='boot'?'':item.packageName||item.foregroundPackage||'';
const span=analysis=>(analysis.range.endMs-analysis.range.startMs)/1000;
const invalid=['dataLoss','parseError','targetMissing','empty'];

export function sameTrial(a,b){
  if(!a.deviceId||!b.deviceId||a.source==='import'||b.source==='import'||!a.capture||!b.capture||
    !a.firmware||!b.firmware||!a.scene||!b.scene||!a.seconds||!b.seconds||
    !a.refreshHz||!b.refreshHz||!a.resolution||!b.resolution||
    (a.scene!=='boot'&&(!target(a)||!target(b)||!a.appVersion||!b.appVersion)))return 'unknown';
  if(a.deviceId!==b.deviceId||a.scene!==b.scene||a.seconds!==b.seconds||
    a.resolution!==b.resolution||a.sdk!==b.sdk||Math.abs(a.refreshHz-b.refreshHz)>.5||
    a.scene!=='boot'&&target(a)!==target(b)||
    a.firmware!==b.firmware&&a.appVersion!==b.appVersion||
    ['heap','stacks','joint','trigger','rolling'].some(k=>!!a.capture[k]!==!!b.capture[k]))return 'conditions';
  if(a.digest===b.digest||a.triggerLoss||b.triggerLoss||
    [a,b].some(entry=>entry.status!=='completed'||entry.summary?.clipped))return 'quality';
  return null;
}

// Values come from complete SQL aggregates where available. A truncated
// detail list can illustrate a delta but must not drive an automatic verdict.
export function traceMetrics(analysis){
  const frames=section(analysis,'frames'),cpu=section(analysis,'scheduling');
  const stats=frames?.metrics||{},seconds=span(analysis);
  const input=section(analysis,'input'),timing=input?.metrics;
  const inputs=data(analysis,'input').filter(r=>!r.speculative);
  const launches=data(analysis,'startup').filter(r=>r.source==='android_startups');
  const quality=analysis.quality?.issues||[];
  const values={};
  function put(key,value,unit,minimum,eligible){
    if(finite(value))values[key]={value,unit,minimum,eligible:!!eligible};
  }
  if(stats.frameCount)put('frames',100*stats.affected/stats.frameCount,'%',2,
    !frames.failed&&!frames.estimated&&stats.frameCount>=30&&stats.knownBudgets===stats.frameCount);
  if(seconds>0)put('scheduling',cpu?.metrics?.runnableMs/seconds,'ms/s',5,
    cpu?.status==='ok'&&!quality.includes('missingWakeups'));
  for(const key of ['binder','locks']){
    const rows=data(analysis,key).filter(r=>r.isMain&&(key!=='binder'||r.synchronous));
    put(key,peak(rows,'durationMs'),'ms',20,section(analysis,key)?.status==='ok');
  }
  put('startup',peak(launches,'ttidMs'),'ms',100,
    launches.length===1&&!!launches[0].type&&section(analysis,'startup')?.status==='ok');
  // The SQL percentile covers all events even if only the top 240 details
  // were returned. Never substitute an ACK latency for display timing.
  put('inputAck',timing?.ackP95Ms,'ms',1,
    !input?.failed&&(input?.status==='ok'||input?.status==='partial'&&input?.truncated)&&
    Number.isSafeInteger(timing?.ackCount)&&timing.ackCount>=30&&timing.count===timing.ackCount);
  put('input',peak(inputs,'endToEndMs'),'ms',16,input?.status==='ok');
  const growth=section(analysis,'memory')?.metrics?.growthBytes;
  if(finite(growth))put('memory',growth/1048576,'MiB',8,section(analysis,'memory').status==='ok');
  return {values,seconds,startType:launches[0]?.type,invalid:quality.some(key=>invalid.includes(key))};
}

export function compareTraces(base,current,previous,now){
  let reason=sameTrial(base,current);
  if(!reason&&(previous.invalid||now.invalid||!(now.seconds>0&&previous.seconds>0)||
    Math.abs(now.seconds/previous.seconds-1)>.1))reason='quality';
  const rows=[];
  for(const [key,b] of Object.entries(now.values)){
    const a=previous.values[key];
    if(!a)continue;
    const delta=b.value-a.value;
    const valid=!reason&&a.eligible&&b.eligible&&(key!=='startup'||previous.startType===now.startType);
    // Signed RSS differences include reclaim and GC. Keep that raw delta
    // visible, but never score a release as additional growth on the other side.
    const reclaim=key==='memory'&&(a.value<0||b.value<0);
    const change=reclaim?Math.max(0,b.value)-Math.max(0,a.value):delta;
    const limit=Math.max(a.minimum,(reclaim?Math.max(a.value,0):Math.abs(a.value))*.2);
    const result=!valid?'reference':change>=limit?'worse':change<=-limit?'better':reclaim?'reference':'stable';
    rows.push({key,base:a.value,value:b.value,unit:b.unit,delta,limit,result});
  }
  const status=reason||(!rows.some(r=>r.result!=='reference')?'incomplete':
    rows.some(r=>r.result==='worse')?'regression':'stable');
  return {rows,status};
}

export function compareHistory(history,report) {
  const seen=new Set([report.digest]);
  return history.filter(item=>{
    if(!item.digest||seen.has(item.digest)||item.id===report.id||!item.bytes)return false;
    seen.add(item.digest);
    return true;
  });
}

const timed=row=>finite(row.startMs)&&finite(row.endMs)&&row.endMs>=row.startMs;
export function compareAnchors(analysis){
  const anchors={start:analysis.range.startMs};
  for(const key of ['startup','input','frames']){
    const scope=section(analysis,key);
    if(!scope||scope.truncated)continue;
    const events=scope.rows.filter(r=>timed(r)&&(key!=='startup'||r.source==='android_startups'));
    if(events.length)anchors[key]=Math.min(...events.map(r=>r.startMs));
  }
  return anchors;
}

export function compareLanes(analysis,anchor,window){
  const start=anchor+window.left,end=anchor+window.right;
  return ['frames','scheduling','methods'].map(id=>{
    const rows=data(analysis,id).filter(r=>timed(r)&&r.startMs<=end&&r.endMs>=start&&
      (id!=='scheduling'||r.type==='delay'));
    return {id,rows:rows.slice(0,96).map(event=>({event,
      left:100*(Math.max(start,event.startMs)-start)/(end-start),
      width:100*(Math.min(end,event.endMs)-Math.max(start,event.startMs))/(end-start)}))};
  });
}
