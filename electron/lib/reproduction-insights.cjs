'use strict';
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const fs=require('node:fs');
const {StringDecoder}=require('node:string_decoder');
const {redactWorkspaceText}=require('./ai-workspace-redaction.cjs');
const {tr}=require('./localization.cjs');
const {MAX_TIMELINE_BYTES,BLOCK_BYTES,validBlock,digest}=require('./reproduction-receipt.cjs');
const {measuredFps,displayRefreshRate}=require('./performance-fps.mjs');

const rules=[
  ['crash',/\b(?:FATAL EXCEPTION:|Fatal signal \d+|FatalException)\b|FATAL EXCEPTION:/i],
  ['memory',/OutOfMemoryError|lowmemorykiller.*\bkill|lmkd.*\bkill/i],
  ['anr',/\bANR in\b|Input dispatching timed out|am_anr:/i],
  ['denied',/Permission Denial:|avc:\s+denied|SecurityException:/i],
  ['stall',/Skipped [1-9]\d* frames!|Slow dispatch took|Davey! duration=/i],
  ['storage',/ENOSPC|No space left on device|I\/O error/i],
  ['dns',/\bUnknownHostException\b|Unable to resolve host\b/i],
  ['timeout',/\b(?:SocketTimeoutException|ConnectException|ETIMEDOUT|NoConnectionError)\b/i],
  ['exception',/Caused by:\s*[\w.$]+|[\w.]+(?:Exception|Error):\s/],
];
function classify(line){
  let match;
  for(const [kind,pattern] of rules)if((match=pattern.exec(line)))return {kind,at:match.index};
  return null;
}
async function eachLine(file,record,input){
  let tail='',oversize=false,n=0;
  const stream=input||fs.createReadStream(file,{encoding:'utf8',highWaterMark:64*1024});
  for await(const chunk of stream){
    const lines=(tail+chunk).split('\n');tail=lines.pop();
    for(const line of lines){
      record(oversize?null:line,++n,true);
      oversize=false;
    }
    if(tail.length>128*1024){tail='';oversize=true;}
  }
  if(tail||oversize)record(oversize?null:tail,n+1,false);
}
const timeline='device-timeline.jsonl';
const timed=row=>row?.sourceTime==='host-receipt'&&Number.isFinite(row.offsetMs)&&row.offsetMs>=0;
// Validate a complete indexed block before exposing any of its timestamps.
// A damaged or missing block loses timing, never the rest of the raw log.
async function* indexedText(file,spans,warnings){
  const decoder=new StringDecoder('utf8');
  let carry,index=0,length=0,broken=false;
  for await(const chunk of fs.createReadStream(file,{highWaterMark:BLOCK_BYTES})){
    let data=carry?Buffer.concat([carry,chunk]):chunk;
    carry=null;
    while(data.length){
      const span=spans[index];
      if(!broken&&span&&data.length<span.byteLength){carry=data;break;}
      if(broken||!span||digest(data.subarray(0,span.byteLength))!==span.sha256){
        broken=true;warnings.add(timeline);
        yield decoder.write(data);
        break;
      }
      const text=decoder.write(data.subarray(0,span.byteLength));
      span.end=length+=text.length;
      data=data.subarray(span.byteLength);
      index++;
      yield text;
    }
  }
  if(carry||index!==spans.length)warnings.add(timeline);
  yield decoder.end(carry||undefined);
}
// Match the exact prefix, including empty lines and CRLF. A missing receipt
// must never shift later timestamps onto unrelated device.log lines.
async function receiptCursor(file,logFile,warnings){
  const parts=[],spans=[];
  let bytes=0,length=0,indexed;
  try{
    await eachLine(file,(raw,_line,terminated)=>{
      if(raw===null)throw Error();
      bytes+=Buffer.byteLength(raw)+Number(terminated);
      if(bytes>MAX_TIMELINE_BYTES)throw Error();
      const row=JSON.parse(raw);
      if(!timed(row)||typeof row.text!=='string'||(row.seq!==undefined&&row.seq!==spans.length)||
        row.offsetMs<spans.at(-1)?.offsetMs)throw Error();
      indexed??=row.byteStart!==undefined;
      if(indexed){
        if(!validBlock(row,length,spans.length))throw Error();
        length+=row.byteLength;
        spans.push({byteLength:row.byteLength,sha256:row.sha256,offsetMs:row.offsetMs});
        return;
      }
      if(row.byteStart!==undefined)throw Error();
      parts.push(row.text);
      spans.push({end:length+=row.text.length,offsetMs:row.offsetMs});
    });
  }catch{warnings.add(timeline);}
  const text=parts.join('');
  let position=0,index=0,broken=false;
  return {
    input:indexed?indexedText(logFile,spans,warnings):null,
    take(line,terminated){
      if(broken)return null;
      const end=position+(line?.length??0);
      if(line===null||(!indexed&&(!text.startsWith(line,position)||(terminated?text[end]!=='\n':end!==text.length)))){
        broken=true;warnings.add(timeline);return null;
      }
      // The newline before a reconnect marker may have arrived much later.
      const last=end-Number(line.endsWith('\r'));
      position=end+Number(terminated);
      while(index<spans.length&&spans[index].end<last)index++;
      if(indexed&&spans[index]?.end===undefined)return null;
      return spans[index]?.offsetMs??null;
    },
    finish(){if(!indexed&&position!==text.length)warnings.add(timeline);}
  };
}
const safe=text=>redactWorkspaceText(text.slice(0,1500)).slice(0,440);
// Follow only the PID that emitted the fatal record. A nearby exception
// from another process must not be presented as the cause of this crash.
function createCrashGroups(){
  const pending=new Map(),groups=new Map();
  let clipped=false;
  const pid=line=>line.match(/(?:^|\s)(\d+)\s+\d+\s+[VDIWEFA]\s+/)?.[1]||'';
  function finish(key){
    const row=pending.get(key);pending.delete(key);
    if(!row)return;
    const fingerprint=[row.process,row.cause,row.frame].join('|');
    const prev=groups.get(fingerprint);
    if(prev){prev.count++;return;}
    if(groups.size>=100){clipped=true;return;}
    groups.set(fingerprint,{...row,fingerprint,count:1});
  }
  function feed(raw,line,ms){
    const key=pid(raw);
    if(/FATAL EXCEPTION:/i.test(raw)){
      finish(key);
      if(pending.size>=64)finish(pending.keys().next().value);
      pending.set(key,{line,ms,process:'',cause:'',frame:'',chain:[]});
      return;
    }
    const row=pending.get(key);
    if(!row)return;
    if(line-row.line>120){finish(key);return;}
    if(key&&!/AndroidRuntime|FATAL|System.err/.test(raw))return;
    const proc=raw.match(/\bProcess:\s*([a-zA-Z0-9._:-]+),\s*PID:\s*(\d+)/);
    if(proc&&(!key||key===proc[2]))row.process=proc[1].slice(0,220);
    const cause=raw.match(/(Caused by:\s*)?([a-zA-Z_$][\w.$]*(?:Exception|Error|Throwable))\b/);
    if(cause&&(cause[1]||!row.cause)){
      row.cause=cause[2].slice(0,220);row.frame='';
      if(row.chain.length===5)row.chain.shift();
      row.chain.push({line,text:safe(raw.slice(cause.index))});
    }
    const frame=raw.match(/\bat\s+([\w.$<>]+\([\w.$-]+\.(?:kt|java):\d+\))/);
    if(frame&&(!row.frame||/^(java\.|android\.|kotlin\.|dalvik\.)/.test(row.frame))){
      row.frame=frame[1].slice(0,260);row.frameLine=line;
    }
  }
  return {feed,reset(){for(const key of pending.keys())finish(key);},result(){
    for(const key of pending.keys())finish(key);
    return {clipped,groups:[...groups.values()].sort((a,b)=>b.count-a.count)};
  }};
}
async function inspect(paths){
  const crashes=createCrashGroups();
  const groups=new Map(),metrics={},warnings=new Set();
  let lines=0,samples=0,stack=null,context=[];
  const receipts=paths[timeline]&&paths['device.log']?await receiptCursor(paths[timeline],paths['device.log'],warnings):null;
  async function read(name,process,skip){
    if(!paths[name])return;
    try{await eachLine(paths[name],(line,index,terminated)=>{
      if(line===null){warnings.add(name);skip?.(index);return;}
      try{process(line,index,terminated);}catch{warnings.add(name);skip?.(index);}
    },name==='device.log'?receipts?.input:null);}catch{warnings.add(name);}
  }
  function resetContext(){stack=null;context=[];crashes.reset();}
  function log(raw,number,offset){
    if(raw==='--- DEVICE CONNECTION GAP ---'){resetContext();return;}
    if(!raw.trim())return;
    const line=raw.slice(0,4096);
    crashes.feed(line,number,offset);
    const info=classify(line);
    if(stack&&number-stack.line<=10&&/\bat [\w.$]+\(.+:\d+\)|Process:\s*\S+|Caused by:/.test(line)&&stack.context.length<6){
      stack.context.push({line:number,text:safe(line)});
    }
    if(info){
      const {kind,at}=info;
      // Threadtime tags identify the logger, not necessarily the foreground app.
      const match=/\b(\d{1,9})\s+\d+\s+[VDIWEFA]\s+([\w.$-]{1,64})\s*:/.exec(line.slice(0,160));
      const tag=match?safe(match[2]):'';
      const key=kind+':'+tag+':'+line.slice(at,at+100).replace(/\b\d+\b/g,'#');
      let group=groups.get(key);
      if(!group){
        if(groups.size>=400){warnings.add('groups');return;}
        group={kind,line:number,offsetMs:offset,example:safe(line),count:0,
          ...(tag?{tag,pid:Number(match[1])}:{}),
          context:context.slice(-2).map(item=>({line:item.line,text:safe(item.text)}))};
        groups.set(key,group);
      }
      group.count++;
      if(['crash','exception','anr'].includes(kind)&&group.line===number)stack=group;
    }
    if(context.length===2)context.shift();
    context.push({line:number,text:line});
  }
  const file=paths['device.log']?'device.log':timeline;
  await read(file,(raw,line,terminated)=>{
    lines=line;
    if(file==='device.log')log(raw.trimEnd(),line,receipts?.take(raw,terminated)??null);
    else{
      const item=JSON.parse(raw);
      if(typeof item.text!=='string')throw Error();
      if(!timed(item))warnings.add(timeline);
      log(item.text,line,timed(item)?item.offsetMs:null);
    }
  },line=>{
    lines=line;resetContext();receipts?.take(null);
  });
  receipts?.finish();
  await read('performance.jsonl',(raw,line)=>{
    const {snapshot:s,offsetMs}=JSON.parse(raw);
    const values={cpu:s.cpu?.usage,memory:s.memory?.usage,temperature:s.battery?.present===false?null:s.battery?.temperature,
      thermal:s.thermal?.hottest,fps:measuredFps(s.fps?.foreground),refreshRate:displayRefreshRate(s.fps?.surfaceFlinger)};
    samples++;
    for(const [name,value] of Object.entries(values)){
      const temp=name==='temperature'||name==='thermal';
      if(!Number.isFinite(value)||(!temp&&value<0))continue;
      const metric=metrics[name]??={sum:0,n:0};
      metric.n++;metric.sum+=value;
      if(metric.n===1||(name==='fps'?value<metric.peak:value>metric.peak)){
        Object.assign(metric,{peak:value,line,offsetMs});
        if(name==='refreshRate')metric.unit='Hz';
        if(temp)Object.assign(metric,{unit:'°C',source:name==='thermal'?'thermal':'battery'});
        if(name==='thermal'){
          const zone=s.thermal.sensors?.find(item=>item?.value===value)?.name;
          metric.sensor=typeof zone==='string'?safe(zone).slice(0,64):'';
        }
      }
    }
  });
  for(const metric of Object.values(metrics)){
    metric.mean=Number((metric.sum/metric.n).toFixed(1));delete metric.sum;
  }
  const priority=rules.map(row=>row[0]);
  const findings=[...groups.values()].sort((a,b)=>priority.indexOf(a.kind)-priority.indexOf(b.kind)||b.count-a.count||a.line-b.line);
  const counts={};
  for(const row of findings)counts[row.kind]=(counts[row.kind]||0)+row.count;
  const fatal=crashes.result();
  if(fatal.clipped)warnings.add('crashes');
  return {file,lines,samples,metrics,counts,crashes:fatal.groups,findings:findings.slice(0,24),groups:findings.length,incomplete:[...warnings]};
}
const active=new Map();
const workers=new Set();
function background(paths){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(__filename.replace('app.asar\\','app.asar.unpacked\\'),{workerData:{reproductionInsights:true,paths},resourceLimits:{maxOldGenerationSizeMb:128}});
    workers.add(worker);
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',()=>{workers.delete(worker);reject(Error('INTERRUPTED'));});
  });
}
async function shutdown(){
  await Promise.allSettled([...workers].map(w=>w.terminate()));
}
function summarize(store,session){
  if(session.unsaved||!['completed','partial','interrupted'].includes(session.status))throw Error(tr('请先结束采集，再准备分析预览。'));
  if(active.has(session.id))return active.get(session.id);
  const result=require('./workbench-resources.cjs').schedule('report',async()=>{
    const paths={};
    for(const f of session.files){
      if(['device.log','device-timeline.jsonl','performance.jsonl'].includes(f.name))
        paths[f.name]=await store.filePath(session.id,f.name,true);
    }
    const value=await background(paths);
    return {...value,id:session.id,title:session.title,startedAt:session.startedAt,
      elapsedMs:session.endedAt-session.startedAt,partial:session.status!=='completed'||session.files.some(f=>f.truncated)||value.incomplete.length>0};
  },{key:'reproduction-insights',source:'replay'}).finally(()=>active.delete(session.id));
  active.set(session.id,result);return result;
}
function compatible(left,right){
  return !!right&&left.deviceId===right.deviceId&&left.durationLimitMs===right.durationLimitMs
    &&['video','logs','performance','serial','ssh'].every(key=>JSON.stringify(left.selection[key])===JSON.stringify(right.selection[key]));
}
function conditionsForDisplay(session){
  const fields=session.conditions || {};
  const value=key=>typeof fields[key]==='string'?fields[key].slice(0,240):'';
  return {firmware:value('firmware'),packageName:value('packageName'),appVersion:value('appVersion'),
    foregroundPackage:value('foregroundPackage'),foregroundMismatch:value('foregroundMismatch'),
    foregroundUnverified:fields.foregroundUnverified===true};
}
function compareConditions(baseline,session){
  const {identityRelation}=require('./reproduction-target.cjs');
  const identity=identityRelation(baseline.conditions,session.conditions);
  const before=conditionsForDisplay(baseline),after=conditionsForDisplay(session);
  // A saved target is not evidence of which app was in front during sampling.
  // Missing versions and normal upgrades do not invalidate verified foreground matches.
  const verified=row=>row.foregroundPackage===row.packageName&&!row.foregroundMismatch&&!row.foregroundUnverified;
  const comparable=identity==='same'&&!!before.packageName&&before.packageName===after.packageName&&verified(before)&&verified(after);
  return {identity,before,after,comparable};
}
async function review(service,id){
  const current=await service.load(id);
  const now=await summarize(service.store,current);
  const before=current.retestOf&&await service.load(current.retestOf).catch(()=>null);
  const previous=before&&compatible(current,before)&&before.startedAt<=current.startedAt
    ?await summarize(service.store,before).catch(()=>null):null;
  const comparison=previous?compareConditions(before,current):null;
  if(previous)previous.comparable=comparison.comparable;
  return {ok:true,now,previous,comparison};
}
if(!isMainThread&&workerData?.reproductionInsights)inspect(workerData.paths).then(value=>parentPort.postMessage(value));
module.exports={inspect,summarize,compatible,compareConditions,review,shutdown};
