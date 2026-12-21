'use strict';
// Bounded protobuf reader for Perfetto TracePacket. Unknown fields are skipped;
// never infer data from a truncated packet or align to the host wall clock.
const {createPacketReader}=require('./performance-trace-stream.cjs');
const {traceAnomaly,ioWindowMs}=require('./performance-trace-anomaly.mjs');
const WINDOW=32768;
const MAX_PENDING=8192;
const densePacket=Symbol('densePacket');
function integer(buffer,pos) {
  let n=0, scale=1;
  for (let i=0; i<10 && pos.at<buffer.length; i++) {
    const byte=buffer[pos.at++];
    n+=(byte&127)*scale;
    if (!(byte&128)) return n;
    scale*=128;
  }
  throw Error('invalid_trace');
}
function each(buffer,visit) {
  const pos={at:0};
  while (pos.at<buffer.length) {
    const offset=pos.at,tag=integer(buffer,pos), field=Math.floor(tag/8), wire=tag%8;
    if(!field||!Number.isSafeInteger(tag))throw Error('invalid_trace');
    if(wire===0)visit(field,integer(buffer,pos),offset);
    else if(wire===1||wire===5)pos.at+=wire===1?8:4;
    else if(wire===2){
      const length=integer(buffer,pos),start=pos.at;
      pos.at+=length;
      if(pos.at>buffer.length)throw Error('invalid_trace');
      visit(field,buffer.subarray(start,pos.at),offset);
    } else throw Error('invalid_trace');
    if(pos.at>buffer.length)throw Error('invalid_trace');
  }
}
function decode(buffer) {
  const row=Object.create(null);
  each(buffer,(key,value)=>{ if(key<=133)row[key]=value; });
  return row;
}
const text = bytes=>Buffer.isBuffer(bytes)?bytes.toString('utf8',0,160).replace(/[\u0000-\u001f]/gu,' '):'';
const ms = ns=>typeof ns==='number'&&Number.isFinite(ns)?ns/1e6:null;
const rounded = value=>Math.round(value*1000)/1000;
const scenarios={launch:['launch','main-wait','cpu-delay','io'],boot:['boot','launch','io'],ui:['frame','main-wait','cpu-delay','io'],
  frames:['drop','frame','cpu-delay'],memory:['memory'],anr:['main-wait','cpu-delay','io','frame']};
function markerKind(name){
  if (/launching|activitystart|bindapplication|startactivity|activitythreadmain|startproc/i.test(name))return 'launch';
  if (/boot|ActivityManagerReady|SystemServer|StartServices|SystemReady/i.test(name))return 'boot';
  if (/doFrame|DrawFrame|performTraversals/i.test(name))return 'frame';
  return 'slice';
}
function readPacket(bytes,pos) {
  if(bytes[pos.at++]!==10)throw Error('invalid_trace');
  const length=integer(bytes,pos),start=pos.at;
  pos.at+=length;
  if(pos.at>bytes.length)throw Error('invalid_trace');
  return bytes.subarray(start,pos.at);
}
// A legacy poll could skip a piece of the next packet by counting the extra
// CRs as device bytes. Require three contiguous, recognizable packet envelopes
// before resuming. Limit both the search distance and protobuf decoding work.
function findBoundary(bytes,from) {
  const end=Math.min(bytes.length,from+256*1024);
  let budget=4*1024*1024;
  for(let offset=from;offset<end;offset++){
    if(bytes[offset]!==10)continue;
    const pos={at:offset};
    try {
      for(let i=0;i<3;i++){
        const packet=readPacket(bytes,pos);
        budget-=packet.length;
        if(budget<0)return -1;
        const p=decode(packet);
        if(!Number.isSafeInteger(p[10])&&!(Number.isSafeInteger(p[8])&&
          [1,2,9,76].some(key=>Buffer.isBuffer(p[key]))))throw Error('invalid_trace');
      }
      return offset;
    } catch { /* Not a confirmed boundary. */ }
  }
  return -1;
}
function createTraceParser({scene='ui',focus,onAnomaly}={}) {
  if(!Object.hasOwn(scenarios,scene))throw Error('invalid_trace');
  const native=createPacketReader(createSummary(scene,focus,false,onAnomaly),false);
  let legacy,size=0,done=false;
  function write(input) {
    if(done)throw Error('invalid_trace');
    if(!input.byteLength)return;
    const bytes=Buffer.isBuffer(input)?input:Buffer.from(input.buffer,input.byteOffset,input.byteLength);
    if(!size&&bytes[0]===13)legacy=createPacketReader(createSummary(scene,focus,true,onAnomaly),true,findBoundary);
    if(legacy&&size<2&&size+bytes.length>=2&&bytes[1-size]!==10)legacy=null;
    size+=bytes.length;
    native.write(bytes);
    legacy?.write(bytes);
    // Abort invalid imports before decompressing or copying the rest. A
    // damaged tail after confirmed packets still yields a partial report.
    if(native.failed()&&(!legacy||legacy.failed()))throw Error('unreadable_trace');
  }
  function finish(){
    if(done||!size)throw Error('invalid_trace');
    done=true;
    try {return native.finish();}
    catch(error) {
      if(!legacy||error.message!=='unreadable_trace')throw error;
      return legacy.finish();
    }
  }
  return {write,finish};
}
function parseTrace(input,options) {
  const parser=createTraceParser(options);
  parser.write(input);
  return parser.finish();
}

// Sort overlapping windows rather than retaining every raw event. Keep pairing
// state across windows, and discard it only at a damaged or skipped packet.
function createSummary(scene,focus,recoveredLineEndings,onAnomaly) {
  const names=new Map(),timeline=[],memory=new Map(),stacks=new Map(),asyncSlices=new Map(),waiting=new Map(),frames=new Map(),io=new Map();
  const best=new Map(),top=[],stats=new Map(),anomalyCounts={};
  let clipped=false,limited=false,unknownClock=false,packets=0,min=Infinity,max=0;
  let eventCount=0,matched,openMarkers=0;
  function put(map,key,value) {
    if(!map.has(key)&&map.size>=MAX_PENDING){limited=true;map.clear();}
    map.set(key,value);
  }
  function push(time,item) {
    if(time==null)return;
    if(item.pid!=null&&!Number.isSafeInteger(item.pid))throw Error('invalid_trace');
    // A single malformed bundle must not grow the pending window without
    // bound. Drain only after the entire packet has passed validation.
    if(timeline.length>=WINDOW*2)throw densePacket;
    min=Math.min(min,time);max=Math.max(max,time);timeline.push({time,...item});
  }
  // Cookies already identify both halves of a frame. Match them before
  // sorting so repeated cookies in concatenated traces cannot overwrite an
  // earlier pair. An end packet may appear before its start in the file.
  function frameEdge(time,cookie,begin) {
    if(time==null||!Number.isSafeInteger(cookie))return;
    min=Math.min(min,time);max=Math.max(max,time);
    const other=frames.get(cookie);
    if(!other||Boolean(other.begin)===Boolean(begin)){
      put(frames,cookie,{time,begin});
      return;
    }
    const start=begin?time:other.time,end=begin?other.time:time;
    frames.delete(cookie);
    if(end<start||focus&&(end<focus.startMs-100||start>focus.endMs+100))return;
    const item=begin||other.begin;
    push(start,{type:'frame',pid:item.pid,drop:item.drop,late:item.late,jankType:item.jankType,offset:item.offset,end});
  }
  function ftrace(field,buffer,offset){
    if(field===5 && buffer!==0)unknownClock=true;
    if(field===3 && buffer===1)clipped=true;
    if(field===4)limited=true; // Compact scheduler records are not lost events.
    if(field!==2 || !Buffer.isBuffer(buffer))return;
    const ev=decode(buffer),time=ms(ev[1]),pid=ev[2];
    if(ev[3])push(time,{type:'marker',value:text(decode(ev[3])[2]),pid,offset});
    if(ev[4]){
      const v=decode(ev[4]);
      push(time,{type:'switch',out:v[2],state:v[4],pid:v[6],offset});
    }
    if(ev[20]||ev[17])push(time,{type:'wake',pid:decode(ev[20]||ev[17])[2],offset});
    if(ev[45])push(time,{type:'io',pid,offset});
  }
  function acceptPacket(packet,offset){
    const before=timeline.length,low=min,high=max;
    try { decodePacket(packet,offset); }
    catch(error){
      timeline.length=before;min=low;max=high;
      if(error===densePacket){gap(false);return;}
      throw error;
    }
    if(timeline.length>=WINDOW)drain(timeline.length-WINDOW/2);
    packets++;
  }
  function decodePacket(packet,offset){
    const p=decode(packet),time=ms(p[8]);
    if (p[58]!=null&&p[58]!==6)unknownClock=true;
    if(p[50]||p[133])limited=true; // Compressed packets are not parsed as cleartext.
    if(p[2])each(p[2],(key,row)=>{
      if(key!==1||names.size>=8192)return;
      const proc=decode(row);
      if(typeof proc[1]==='number')names.set(proc[1],text(proc[3]));
    });
    if(p[1])each(p[1],(field,value)=>ftrace(field,value,offset));
    if(p[9])each(p[9],(key,row)=>{
      if(key!==1)return;
      const proc=decode(row);
      if(typeof proc[3]==='number')push(time,{type:'rss',pid:proc[1],kb:proc[3],offset});
    });
    if(p[76]){
      const frame=decode(p[76]);
      if(frame[4]){
        const surface=decode(frame[4]);
        const jankType=Number.isInteger(surface[9])&&surface[9]>1&&surface[9]<=0x7fffffff?surface[9]:0;
        if(Number.isSafeInteger(surface[4]))frameEdge(time,surface[1],{
          pid:surface[4],drop:surface[6]===4||Boolean(jankType&1024),late:surface[6]===2,jankType,offset});
      }
      if(frame[5])frameEdge(time,decode(frame[5])[1]);
    }
  }
  // Rank abnormal events first, even when e.g. a normal RSS decrease is larger.
  const outranks=(anomaly,weight,other)=>!other||(anomaly===other.anomaly?weight>other.weight:anomaly);
  function add(kind,begin,end,meta={}) {
    if(!begin||end<begin.time||!Number.isSafeInteger(begin.pid)||begin.pid<=0)return;
    if(focus&&(end<focus.startMs-100||begin.time>focus.endMs+100))return;
    eventCount++;
    const durationMs=rounded(end-begin.time);
    const anomaly=Boolean(traceAnomaly(kind,durationMs,meta));
    if(anomaly)anomalyCounts[kind]=(anomalyCounts[kind]||0)+1;
    // Count before ranking. For I/O each event is a burst of candidate
    // requests; its span is not a measurement of individual request latency.
    let stat=stats.get(kind);
    if(!stat){
      stat={kind,count:0,offset:begin.offset};
      stats.set(kind,stat);
    }
    stat.count++;
    if(kind==='memory'){
      if(stat.count===1||Math.abs(meta.deltaKiB)>Math.abs(stat.peakDeltaKiB)){
        stat.peakDeltaKiB=meta.deltaKiB;
        stat.offset=begin.offset;
      }
    } else if(stat.count===1||durationMs>stat.peakMs){
      stat.peakMs=durationMs;
      stat.offset=begin.offset;
    }
    const weight=kind==='memory'?Math.abs(meta.deltaKiB):kind==='io'?meta.count:durationMs;
    const isBest=outranks(anomaly,weight,best.get(kind));
    const isFocus=focus&&begin.offset===focus.offset&&kind===focus.kind&&rounded(begin.time)===focus.startMs&&
      (focus.pid==null||focus.pid===begin.pid)&&(focus.endMs==null||focus.endMs===rounded(end));
    const eligible=top.length<80||outranks(anomaly,weight,top.at(-1));
    const indexed=anomaly&&onAnomaly;
    if(!isBest&&!isFocus&&!eligible&&!indexed)return;
    const value={kind,startMs:rounded(begin.time),endMs:rounded(end),durationMs,offset:begin.offset,
      pid:begin.pid,thread:names.get(begin.pid)||'',...meta};
    if(indexed)onAnomaly(value,recoveredLineEndings);
    if(!isBest&&!isFocus&&!eligible)return;
    const rank={value,anomaly,weight};
    if(isBest)best.set(kind,rank);
    if(isFocus&&!matched)matched=rank;
    if(eligible){
      let at=top.length;
      while(at>0&&outranks(anomaly,weight,top[at-1]))at--;
      top.splice(at,0,rank);
      if(top.length>80)top.pop();
    }
  }
  function finishIo(item){ if(item?.count>1)add('io',item,item.last,{count:item.count}); }
  function drain(count){
    timeline.sort((a,b)=>a.time-b.time);
    for (let i=0;i<count;i++) {
      const item=timeline[i];
      const {time,type,pid}=item;
      if(type==='marker'){
        let stack=stacks.get(pid);
        if(/^[SF]\|/.test(item.value)){
          const key=item.value.slice(1),label=item.value.split('|')[2]||'';
          if(item.value.startsWith('S'))put(asyncSlices,key,item);
          else {
            add(markerKind(label),asyncSlices.get(key),time,{label});
            asyncSlices.delete(key);
          }
        } else if(item.value.startsWith('B|')){
          if(openMarkers===MAX_PENDING){limited=true;stacks.clear();openMarkers=0;stack=null;}
          if(!stack)stacks.set(pid,stack=[]);
          openMarkers++;
          stack.push(item);
        } else if(item.value.startsWith('E')&&stack?.length){
          const begin=stack.pop(),label=begin.value.split('|').slice(2).join('|'),kind=markerKind(label);
          openMarkers--;
          if(!stack.length)stacks.delete(pid);
          if(kind!=='slice'||time-begin.time>=100)add(kind,begin,time,{label});
        }
      } else if(type==='frame'){
        const meta={source:'FrameTimeline'};
        if(item.late)meta.late=true;
        if(item.jankType)meta.jankType=item.jankType;
        add(item.drop?'drop':'frame',item,item.end,meta);
      } else if(type==='rss'){
        if(!memory.has(pid))put(memory,pid,{first:item,count:0});
        const stat=memory.get(pid);stat.last=item;stat.count++;
      } else if(type==='io'){
        let burst=io.get(pid);
        if(!burst||time-burst.time>ioWindowMs){finishIo(burst);put(io,pid,burst={...item,count:0});}
        burst.count++;burst.last=time;
      } else if(type==='switch'||type==='wake'){
        if(type==='switch'&&names.has(item.out))put(waiting,item.out,{...item,pid:item.out,ready:item.state===0});
        const begin=waiting.get(pid);
        if(!begin)continue;
        if(type==='wake'&&begin.ready)continue;
        if(time-begin.time>=1)add(begin.ready?'cpu-delay':'main-wait',begin,time);
        waiting.delete(pid);
        if(type==='wake')put(waiting,pid,{...item,ready:true});
      }
    }
    timeline.splice(0,count);
  }
  function flush() {
    drain(timeline.length);
    for (const burst of io.values())finishIo(burst);
    for (const stat of memory.values())if(stat.count>=2)add('memory',stat.first,stat.last.time,{
      firstKiB:stat.first.kb,lastKiB:stat.last.kb,deltaKiB:stat.last.kb-stat.first.kb,count:stat.count});
  }
  function gap(damaged) {
    if(damaged)clipped=true;
    else limited=true;
    flush();
    openMarkers=0;
    for(const state of [names,memory,stacks,asyncSlices,waiting,frames,io])state.clear();
  }
  function finish() {
    if(!packets||!Number.isFinite(min))throw Object.assign(Error('unreadable_trace'),{
      nativeCandidate:!!packets&&!clipped&&!recoveredLineEndings
    });
    flush();
    const priority=scenarios[scene];
    const byKind=[...best.values()].sort((a,b)=>b.weight-a.weight);
    // Reserve a representative for each kind and the original focus before capping.
    const selected=[...new Set([matched,...priority.map(kind=>best.get(kind)),...byKind,...top].filter(Boolean))].slice(0,80);
    if(focus)selected.sort((a,b)=>a.value.startMs-b.value.startMs);
    else selected.sort((a,b)=>b.anomaly-a.anomaly);
    return {schemaVersion:1,scene,clock:unknownClock?'unknown':'device-boot',unit:'ms',alignedToHost:false,packets,
      startMs:rounded(min),endMs:rounded(max),eventCount,clipped,limited:limited||eventCount>selected.length,
      ...(recoveredLineEndings&&{recoveredLineEndings:true}),
      unverified:priority.filter(kind=>!best.has(kind)),stats:[...stats.values()],anomalyCounts,events:selected.map(row=>row.value)};
  }
  return {packet:acceptPacket,gap,finish};
}
module.exports={parseTrace,createTraceParser,scenarios};
