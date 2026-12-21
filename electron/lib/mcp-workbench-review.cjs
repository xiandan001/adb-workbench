'use strict';
const { randomUUID } = require('node:crypto');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');

const text = {type:'string',minLength:1,maxLength:160};
const fields = {
  area:{type:'string',enum:['run','panel','evidence','logs','quality']},
  reportId:{type:'string',pattern:'^regression-[a-f0-9-]{36}$',maxLength:47},
  taskId:text,reviewRef:text,transactionRef:text,evidenceRef:text,round:{type:'integer',minimum:1},targetIndex:{type:'integer',minimum:0},
  medium:{type:'string',enum:['rs232','ip-control']},sourceRef:text,transactionId:{type:'integer',minimum:1},
  packageRef:text,eventRef:text,source:{type:'string',enum:['file','realtime','simulated']},query:text,logRef:text,
};
const tools = [{name:'workbench_review',annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  inputSchema:{type:'object',additionalProperties:false,properties:fields}}];
const byArea = {run:['taskId','reviewRef','transactionRef','evidenceRef','round','targetIndex'],panel:['medium','sourceRef','transactionId','source'],
  evidence:['packageRef','eventRef','round'],logs:['source','query','logRef'],quality:['reportId']};
const failure = code => ({ok:false,code,stop:true});
const invalid = () => failure('REVIEW_INVALID_ARGUMENT');
const clean = (text, max=320) => redactWorkspaceText(String(text || '').slice(0,2048))
  .replace(/(?:[a-z]:\\|\\\\|\/(?:home|Users|sdcard|storage|data)\/)[^\s]*/gi,'[path]')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g,'[address]')
  .replace(/(?:password|token|api[-_]?key|secret)\s*[=:]\s*\S+/gi,'[redacted]')
  .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,max);
function areaOf(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  for (const [key,value] of Object.entries(a)) {
    if (!Object.hasOwn(fields,key)) return null;
    const spec=fields[key];
    if (spec.enum ? !spec.enum.includes(value) : spec.type==='integer' ? !Number.isSafeInteger(value) || value<spec.minimum :
      typeof value!=='string' || !value.trim() || value.length>160) return null;
  }
  const area=a.area || (a.reportId?'quality':a.packageRef||a.eventRef?'evidence':a.medium||a.sourceRef||a.transactionId||a.source==='simulated'?'panel':
    a.source||a.logRef||a.query?'logs':'run');
  if (a.source && (area==='panel')!==(a.source==='simulated')) return null;
  return Object.keys(a).every(key=>key==='area'||byArea[area].includes(key)) ? area : null;
}
function budget(value) {
  if (!value.ok) return value;
  const above = () => Buffer.byteLength(JSON.stringify(value))>7500;
  if (!above()) return value;
  value.truncated=true;
  for (const key of ['logs','screenshots','excerpts','groups','transactions']) {
    const list=value[key];
    while(list?.length>(key==='transactions'?1:0) && above()) list.pop();
  }
  return above()?failure('MCP_RESULT_TOO_LARGE'):value;
}
const clarify = (area,candidates) => ({ok:true,area,outcome:'clarify',candidates:candidates.slice(0,5),next:'specify_target',stop:true});
const missing = (area,reason) => ({ok:true,area,outcome:'incomplete',missing:[reason],next:'check_retained_source',stop:true});
function protocol(area, rows, truncated=false) {
  const gaps=new Set(), seen=new Set(), transactions=[];
  for (const row of rows) {
    const unique=JSON.stringify([row.medium,row.targetIndex,row.stepId,row.round,row.caseIndex,row.commandId,row.role,row.status,row.tx,row.rx,row.ack,row.expected,row.actual]);
    if (seen.has(unique)) continue;
    seen.add(unique);
    if (transactions.length>=4) {truncated=true;break;}
    const entry={};
    for(const key of ['stepId','targetIndex','transactionId','medium','commandId','protocol','role','status','caseStatus','expected','actual',
      'tx','ack','rx','mismatchIndex','reasonCode','transactionRef','evidenceRef']) {
      const value=row[key];
      if(typeof value==='string'){
        if (value.length>512) truncated=true;
        entry[key]=['expected','actual'].includes(key) ? clean(value,512) : value.slice(0,512);
      } else if (value!=null || key==='rx') entry[key]=value ?? null;
    }
    if (!row.tx) gaps.add('tx');
    if (!row.rx) {gaps.add('final_rx');entry.rx=null;entry.actual=null;if(row.ack)entry.reasonCode='ACK_WITHOUT_FINAL_DATA';}
    if (row.expected==null) gaps.add('expectation');
    if (row.truncated) truncated=true;
    transactions.push(entry);
  }
  if (!transactions.length) gaps.add('transaction');
  return {ok:true,area,outcome:gaps.size?'incomplete':'reviewed',transactions,missing:[...gaps],
    ...(truncated && {truncated:true}),next:gaps.size?'inspect_missing_evidence':'inspect_referenced_frames'};
}

function createWorkbenchReview({runs,panel,evidence,candidates,logs,quality}) {
  const logRefs=new Map();
  async function run(a) {
    let taskId=a.taskId;
    if ((a.evidenceRef||a.transactionRef) && !a.reviewRef || a.evidenceRef&&a.transactionRef) return invalid();
    if (!taskId&&!a.reviewRef) {
      const selected=candidates();
      if (!a.area&&!a.round&&!selected.selectedId) return clarify('run',Object.keys(byArea));
      if (!selected.selectedId&&selected.items.length>1) return clarify('run',selected.items);
      taskId=selected.selectedId||selected.items[0]?.id;
      if (!taskId) return missing('run','saved_run');
    }
    const page=runs.call('test_run_review',{...(a.reviewRef&&{reviewRef:a.reviewRef}),...(taskId&&{taskId}),...(a.round&&{round:a.round}),limit:20});
    if (!page.ok) return page;
    const {runId,reviewRef}=page;
    const explicit=a.evidenceRef||a.transactionRef;
    if (!explicit && a.targetIndex==null && page.targets.length>1) return clarify('run',page.targets);
    const tx = ref=>runs.call('protocol_transaction_review',{reviewRef,transactionRef:ref});
    let items;
    if (explicit) {
      const data=a.transactionRef?tx(a.transactionRef):runs.call('evidence_context',{reviewRef,evidenceRef:a.evidenceRef});
      if (!data.ok) return data;
      if (a.round && a.round!==data.round || a.targetIndex!=null && a.targetIndex!==data.targetIndex) return failure('REVIEW_RUN_MISMATCH');
      items=[data];
    } else {
      const matches=row=>a.targetIndex==null||a.targetIndex===row.targetIndex;
      const failures=page.failures.filter(matches);
      const round=a.round??failures[0]?.round??page.transactions.find(matches)?.round;
      const refs=new Set(failures.filter(item=>item.round===round).flatMap(item=>item.transactionRefs));
      if(!refs.size)for(const entry of page.transactions) if(matches(entry)&&entry.round===round)refs.add(entry.transactionRef);
      items=[...refs].slice(0,5).map(tx);
      const expired=items.find(item=>!item.ok);
      if (expired) return expired;
    }
    const round=a.round??items[0]?.round??page.failures[0]?.round;
    const targetIndex=a.targetIndex??items[0]?.targetIndex??page.targets[0]?.targetIndex;
    const out=protocol('run',items,Boolean(page.truncated||page.nextOffset));
    let related;
    try { if (round!=null&&targetIndex!=null) related=await runs.support?.(reviewRef,round,targetIndex); }
    catch { out.missing.push('round_context'); }
    if (!runs.isCurrent(page)) return failure('REVIEW_REFERENCE_EXPIRED');
    const logRows=[...new Set((related?.logs||[]).map(line=>clean(line)).filter(Boolean))].slice(0,4);
    const screenshots=related?.screenshots?.slice(0,4)||[];
    if (!logRows.length) out.missing.push('step_logs');
    if (!screenshots.length) out.missing.push('screenshot');
    const step=page.failures.find(f=>f.round===round&&f.targetIndex===targetIndex);
    return {...out,runId,reviewRef,round,targetIndex,runStatus:page.status,interrupted:page.interrupted,
      ...(step?.label&&{step:step.label}),rounds:{total:page.summary.totalRounds,failed:page.summary.failedRounds,cancelled:page.summary.cancelledRounds},
      logs:logRows,screenshots,...(related?.truncated && {truncated:true})};
  }
  async function panelReview(a) {
    if (!a.medium) return clarify('panel',['rs232','ip-control']);
    const {area:_area,...request}=a;
    const value=await panel.call('protocol_panel_review',{...request,limit:1});
    if(!value.ok)return value;
    if (!value.transactions?.length) return missing('panel','panel_transaction');
    return {...protocol('panel',value.transactions),medium:a.medium,sourceRef:value.sourceRef,...(value.simulated&&{simulated:true})};
  }
  async function eventReview(a) {
    if (a.eventRef && !a.packageRef) return invalid();
    let eventRef=a.eventRef, packageRef=a.packageRef;
    if (!eventRef) {
      const timeline=await evidence.call('evidence_timeline',{...(packageRef&&{packageRef}),...(a.round&&{round:a.round}),limit:50});
      if(!timeline.ok)return timeline.code==='EVIDENCE_NO_OPEN_PACKAGE'?missing('evidence','package'):timeline;
      packageRef=timeline.packageRef;
      const events=a.round?timeline.events.filter(row=>row.round===a.round&&row.anomaly):[];
      const wire=events.filter(item=>item.protocol);
      // One failed step is represented by a round row, an action and a wire
      // transaction. Collapse only this proven relationship, never neighbors.
      const linked=wire.length===1&&wire[0].roundRef&&wire[0].stepRef&&events.every(row=>row.roundRef===wire[0].roundRef&&
        (row===wire[0]||row.flightKind==='round'||row.flightKind==='action'&&row.stepRef===wire[0].stepRef));
      if (events.length>1&&!linked) return {...clarify('evidence',events.map(({eventRef,kind})=>({eventRef,kind}))),packageRef};
      eventRef=a.round?(linked?wire[0]:events[0])?.eventRef:timeline.firstAnomalyRef;
      if (!eventRef) return {...missing('evidence','event'),packageRef,...(timeline.nextOffset&&{truncated:true,nextOffset:timeline.nextOffset})};
    }
    const row=await evidence.call('evidence_event_context',{packageRef,eventRef});
    if (!row.ok) return row;
    if (a.round && row.event.round!==a.round) return failure('REVIEW_RUN_MISMATCH');
    const excerpts=[],seen=new Set();
    for(const part of row.sources||[])for(const line of part.lines||[]) {
      if (seen.has(line.text)) continue;
      seen.add(line.text);
      excerpts.push({line:line.line,text:line.text});
    }
    const gaps=[];
    if(row.event.protocol&&!row.event.protocol.tx)gaps.push('tx');
    if(row.event.protocol&&!row.event.protocol.rx)gaps.push('final_rx');
    if(!excerpts.length)gaps.push('source_text');
    return {ok:true,area:'evidence',outcome:gaps.length?'incomplete':'reviewed',packageRef,event:row.event,
      before:row.before,after:row.after,excerpts,missing:gaps,
      truncated:Boolean(row.partial||row.sourcesTruncated||row.sources?.some(s=>s.truncated)),next:'inspect_event_context'};
  }
  async function logReview(a) {
    if (a.logRef && (a.query||a.source)) return invalid();
    const saved=logRefs.get(a.logRef);
    if(a.logRef&&!saved)return failure('REVIEW_REFERENCE_EXPIRED');
    const snapshots=logs().filter(row=>row.entries?.length);
    if(!a.source&&!saved&&snapshots.length>1)return clarify('logs',snapshots.map(row=>row.source));
    const snap=snapshots.find(row=>row.source===(saved?.source||a.source||snapshots[0]?.source));
    if(saved){
      const row=snap?.entries.find(entry=>entry.id===saved.id);
      return snap?.identity===saved.identity&&row ? {ok:true,area:'logs',outcome:'reviewed',logRef:a.logRef,source:saved.source,
        first:clean(row.raw,1024),truncated:row.raw.length>1024,next:'inspect_log_source'} : failure('REVIEW_REFERENCE_EXPIRED');
    }
    if(!snap)return missing('logs','source');
    if (new Set(snap.entries.map(row=>row.deviceId).filter(Boolean)).size>1) return missing('logs','multiple_devices');
    const {incidentSignature}=await import('./incident-clusters.mjs');
    const query=a.query?.toLowerCase(), counts=new Map();
    for(const row of snap.entries){
      if(query?!row.raw.toLowerCase().includes(query):!['E','F','A'].includes(row.level))continue;
      const key=incidentSignature(row,'error');
      if(!counts.has(key))counts.set(key,{count:0,row});
      counts.get(key).count++;
    }
    if (!counts.size)return {...missing('logs','matching_line'),truncated:snap.truncated===true};
    const groups=[...counts.values()].sort((a,b)=>b.count-a.count).slice(0,4).map(({row,count})=>{
      const logRef=randomUUID();
      if(logRefs.size>=512)logRefs.delete(logRefs.keys().next().value);
      logRefs.set(logRef,{source:snap.source,identity:snap.identity,id:row.id});
      const first=clean(row.raw).split(row.deviceId||'\0').join('[target]');
      return {logRef,count,first};
    });
    return {ok:true,area:'logs',outcome:'reviewed',source:snap.source,groups,
      truncated:Boolean(snap.truncated||counts.size>groups.length||[...counts.values()].some(item=>item.row.raw.length>320)),next:'inspect_log_reference'};
  }
  async function call(name,args={}) {
    if(name!=='workbench_review')return invalid();
    const area=areaOf(args);
    if(!area)return invalid();
    try {
      if (area==='quality') return await qualityReport(args);
      const result=await ({run,panel:panelReview,evidence:eventReview,logs:logReview})[area](args);
      return budget(result);
    } catch {return failure('REVIEW_DATA_UNAVAILABLE');}
  }
  async function qualityReport(args) {
    if (!args.reportId) return clarify('quality',['reportId']);
    return await quality(args.reportId) || failure('REVIEW_SOURCE_UNAVAILABLE');
  }
  return {tools,call,isCurrent:value=>value.reviewRef?runs.isCurrent(value):value.packageRef?evidence.isCurrent(value):true};
}
module.exports={createWorkbenchReview,tools};
