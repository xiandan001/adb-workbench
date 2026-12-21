'use strict';
const {qualitySql,lossesSql,framesSql,coresSql,threadSql}=require('./trace-insights-core.cjs');
const {binderSql,locksSql,startupSql,anrSql,gcSql,inputSql}=require('./trace-insights-android.cjs');
const {stagesSql,gpuSql,stabilitySql}=require('./trace-insights-scenes.cjs');
const {cpuSql,heapSql,methodsSql,memorySql,objectsSql}=require('./trace-insights-profile.cjs');
const {rankFindings}=require('./trace-insights-findings.cjs');

// The processor is shared by the worker. Keep queries serial and isolate a
// missing SQL module from the remaining analyses. Never swallow RPC failures.
const plan=[
  ['quality',qualitySql,'trace_bounds'],['quality',lossesSql,'stats'],
  ['frames',framesSql,'actual_frame_timeline_slice',400],
  ['scheduling',coresSql,'sched',512],['scheduling',threadSql,'thread_state'],
  ['binder',binderSql,'android_binder_txns',300],['locks',locksSql,'android_monitor_contention_chain',300],
  ['startup',startupSql,'android_startups',80],['anr',anrSql,'android_anrs',64],
  ['gc',gcSql,'android_garbage_collection_events',150],['input',inputSql,'android_input_events',240],
  ['scenes',stagesSql,'slice'],['graphics',gpuSql,'gpu_slice',100],
  ['memory',memorySql,'process_counter_track',240],['memory',objectsSql,'heap_graph_object',80],
  ['cpuSamples',cpuSql,'perf_sample',200],['heap',heapSql,'heap_profile_allocation',200],
  ['methods',methodsSql,'slice',120],['stability',stabilitySql,'counter',600]
];
const finite=Number.isFinite;
const clean=row=>Object.fromEntries(Object.entries(row).filter(([,v])=>v!=null&&
  (typeof v!=='number'||finite(v))).map(([k,v])=>[k,typeof v==='string'?v.slice(0,240):v]));
const metricsOf=(row,keys)=>Object.fromEntries(keys.filter(k=>finite(row?.[k])).map(k=>[k,row[k]]));
const peak=(rows,key)=>rows.reduce((max,row)=>finite(row[key])&&(max==null||row[key]>max)?row[key]:max,undefined);
const sum=(rows,key)=>rows.reduce((total,row)=>total+(row[key]||0),0);
const inputTotals=['count','ackCount','ackP50Ms','ackP95Ms','ackMaxMs','handlingMaxMs','displayCount','estimatedCount','displayMaxMs'];

function event(data,source,index) {
  const row=clean(data);
  if(source==='perf_sample'&&row.type==='cpu')source='cpu_profile_stack_sample';
  if(source==='perf_sample'||source==='heap_profile_allocation'){
    row.stack=typeof data.stack==='string'?data.stack.split('\x1f',64).map(s=>s.slice(0,120)):[];
    row.label=row.stack.at(-1)||'[unknown]';
  }
  if(source==='actual_frame_timeline_slice'){
    row.label=row.jankType&&row.jankType!=='None'?row.jankType:row.presentType||row.layer;
  }
  row.source=source;
  row.id??=index;
  row.label||=row.process||row.thread||source;
  if(finite(row.startMs))row.endMs??=row.startMs+Math.max(row.durationMs||0,0);
  return row;
}

function sectionFor(id,row) {
  if(row.source!=='slice'||id!=='scenes')return id;
  if(['app','render','hwc','surfaceFlinger'].includes(row.type))return 'graphics';
  if(row.type==='pause')return 'gc';
  if(row.type==='initialization')return 'startup';
  return id;
}

function summarize({id,rows}) {
  const head=rows[0],main=rows.filter(r=>r.isMain);
  switch(id){
    case 'frames':return metricsOf(head,['frameCount','affected','drops','knownBudgets','minHz','maxHz']);
    case 'scheduling':{
      const state=key=>sum(main.filter(r=>r.type==='state'&&r.state===key),'totalMs');
      return {cores:rows.filter(r=>r.type==='cpu').length,...(main.length&&{
        runningMs:state('Running'),runnableMs:state('R'),preemptedMs:state('R+'),
        blockedMs:state('D')+state('DK'),sleepMs:state('S')})};
    }
    case 'binder':return {...metricsOf(head,['count','mainCount','syncCount']),serverMs:head.totalServerMs,
      peakMs:peak(rows,'durationMs')};
    case 'locks':return {count:rows.length,mainCount:main.length,waiters:peak(rows,'waiters'),peakMs:peak(rows,'durationMs')};
    case 'startup':{
      const starts=rows.filter(row=>row.source==='android_startups');
      const byType=type=>starts.filter(r=>r.type===type).length;
      return {count:starts.length,cold:byType('cold'),warm:byType('warm'),hot:byType('hot'),
        ttidMs:peak(starts,'ttidMs'),ttfdMs:peak(starts,'ttfdMs')};
    }
    case 'input':{
      const metrics=metricsOf(head,inputTotals);
      for(const row of rows)for(const key of inputTotals)delete row[key];
      return metrics;
    }
    case 'gc':return {count:head.count??rows.length,reclaimedMb:head.totalReclaimedMb,peakMs:peak(rows,'durationMs')};
    case 'cpuSamples':return {samples:head.totalWeight};
    case 'heap':return {allocatedBytes:head.totalWeight,netBytes:head.totalNetBytes};
    case 'stability':{
      const cpu=rows.filter(r=>r.type==='frequency');
      return {minKhz:cpu.length?Math.min(...cpu.map(r=>r.minimum)):null,maxKhz:peak(cpu,'maximum'),
        maxCelsius:peak(rows,'maxCelsius')};
    }
    case 'memory':return {growthBytes:peak(rows.filter(r=>r.label==='mem.rss'),'growthBytes'),count:rows.length};
    default:return {count:rows.length,peakMs:peak(rows,'durationMs')};
  }
}

function qualityOf(info,sections,target) {
  const issues=[];
  if(info.lossCounters||info.lostEvents)issues.push('dataLoss');
  if(info.parseErrors)issues.push('parseError');
  if(!info.processes)issues.push('missingProcess');
  if(target.packageName&&!info.matches)issues.push('targetMissing');
  if(!info.switches)issues.push('missingSched');
  else if(!info.wakeups)issues.push('missingWakeups');
  if(!info.frequencyTracks)issues.push('missingFrequency');
  const frames=sections.frames.metrics;
  if(!frames.frameCount||!info.frames)issues.push('missingFrames');
  else if(frames.knownBudgets<frames.frameCount)issues.push('missingBudget');
  if(info.unclosed)issues.push('unclosed');
  if(Object.values(sections).some(s=>s.failed))issues.push('queryError');
  if(Object.values(sections).some(s=>s.truncated))issues.push('truncated');
  const empty=!info.switches&&!info.frames&&!info.slices&&!info.counters&&!info.perfSamples&&
    !info.allocations&&!Object.values(sections).some(s=>s.id!=='quality'&&s.rows.length);
  if(empty)issues.push('empty');
  return {status:empty?'empty':issues.length?'partial':'ok',lostEvents:info.lostEvents||0,issues};
}

function addContext(sections,target) {
  const {scenes,graphics,frames,startup,input}=sections;
  for(const row of startup.rows.filter(item=>item.source==='android_startups')){
    scenes.rows.push({...row,type:'launch'});
  }
  for(const row of input.rows.filter(item=>item.action==='SCROLL')){
    scenes.rows.push({...row,type:'scroll'});
  }
  // A doFrame slice only measures app work, not presentation. Keep this
  // explicitly partial, never turn it into a dropped frame.
  if(!frames.rows.length&&target.refreshHz){
    const slices=graphics.rows.filter(r=>r.type==='app'&&r.label.includes('doFrame'));
    const budgetMs=1000/target.refreshHz;
    const affected=slices.filter(r=>r.durationMs>budgetMs).length;
    frames.rows=slices.map(r=>({...r,budgetMs,budgetSource:'device',refreshHz:target.refreshHz,
      overrunMs:r.durationMs-budgetMs,problem:r.durationMs>budgetMs?'overBudget':null,
      frameCount:slices.length,knownBudgets:slices.length,affected}));
    if(slices.length)frames.estimated=true;
  }
}

async function analyzeTrace(query,{packageName='',scene='ui',refreshHz,signal,onProgress}={}) {
  if(typeof packageName!=='string'||!/^[-a-zA-Z0-9_.:]{0,255}$/.test(packageName))throw Error('invalid');
  const target={packageName,scene,refreshHz:finite(refreshHz)&&refreshHz>=1&&refreshHz<=1000?refreshHz:null};
  const sections=Object.fromEntries(plan.map(([id])=>[id,{id,status:'missing',metrics:{},rows:[]}]));
  let completed=0,info;
  for(const [id,sql,source,limit] of plan){
    signal?.throwIfAborted();
    onProgress?.({stage:id,completed,total:plan.length});
    const current=sections[id];
    try{
      const data=await query(typeof sql==='function'?sql(target):sql);
      signal?.throwIfAborted();
      if(source==='trace_bounds'){
        if(!data.length)throw Error('sql');
        info=clean(data[0]);
      }else{
        if(limit&&(id==='input'?data[0]?.count>data.length:data.length>=limit))current.truncated=true;
        for(const [index,item] of data.entries()){
          const row=event(item,source,index);
          const section=sections[sectionFor(id,row)];
          if(row.truncated||source==='slice'&&id==='scenes'&&row.count>50)section.truncated=true;
          section.rows.push(row);
        }
      }
    }catch(error){
      signal?.throwIfAborted();
      if(source==='trace_bounds'||['cancelled','unavailable','limit','rpc','timeout','engine'].includes(error.message))throw error;
      current.failed=true;
    }
    completed++;
  }
  onProgress?.({stage:'complete',completed,total:plan.length});
  addContext(sections,target);
  const {startMs,endMs,...metrics}=info;
  sections.quality.metrics=metrics;
  for(const section of Object.values(sections)){
    if(section.id==='quality')continue;
    if(section.rows.length){
      section.metrics=clean(summarize(section));
      section.status=section.failed||section.truncated||section.estimated?'partial':'ok';
    }else if(section.failed)section.status='error';
  }
  const quality=qualityOf(info,sections,target);
  sections.quality.status=quality.status==='empty'?'missing':quality.status;
  return {schemaVersion:1,range:{startMs,endMs},target,quality,
    sections:Object.values(sections),findings:rankFindings(sections,target)};
}

module.exports={analyzeTrace};
