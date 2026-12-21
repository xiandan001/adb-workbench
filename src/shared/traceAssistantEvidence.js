// Questions only select fixed PerfettoSQL templates. Neither model output,
// trace labels nor user text is ever embedded in a query.
const templates=[
  ['binder',/binder|ipc|跨进程|跨程序|프로세스 간|バインダ/i,['binder transaction%','binder reply%','aidl::%','hidl::%']],
  ['lock',/锁|鎖|互斥|ロック|잠금|mutex|contention|deadlock|\block\b/i,['%lock contention%','%monitor contention%','%mutex%','%futex%']],
  ['memory',/内存|記憶體|メモリ|메모리|memory|heap|rss|oom|泄漏|洩漏/i],
  ['gc',/\bgc\b|回收|ガベージ|가비지/i,['% gc%','gc%','%heaptrim%','%garbage collect%']],
  ['input',/触摸|触控|觸控|点击|點擊|响应|input|touch|click|タッチ|入力|터치|입력/i,['deliverinputevent%','dispatchinputevent%','inputdispatch%','dispatchtouch%','ontouchevent%','inputreader%','deliverinput%']],
  ['startup',/启动|啟動|開機|开机|起動|시작|실행|start|launch|bindapplication/i,['%bindapplication%','%activitystart%','%launch%','%postfork%','%activitythread%','%performcreate%']],
  ['render',/渲染|合成|surfaceflinger|gpu|hwc|render|描画|렌더/i,['drawframe%','%#drawframe%','eglswapbuffers%','gpu completion%','hwcpresent%','presentdisplay%','composesurfaces%','fence wait%']],
  ['frames',/帧|幀|卡顿|卡頓|掉帧|滑动|滑動|frame|jank|stutter|scroll|フレーム|프레임|버벅/i],
  ['io',/\bi\/?o\b|磁盘|磁碟|读写|讀寫|disk|ディスク|디스크/i],
  ['states',/主线程|主執行緒|阻塞|等待|抢占|搶佔|调度|排程|応答|待機|スレッド|스레드|anr|block|wait|latency|sched|runnable|main thread/i],
  ['cpu',/\bcpu\b|处理器|處理器|热点|熱點|hotspot|プロセッサ|프로세서/i],
];
const limit=16;
const validTime=n=>Number.isFinite(n)&&n>=0&&n<9e12;
const validId=n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647;
const ns=ms=>BigInt(Math.round(ms*1000))*1000n;
const knownState=new Set(['Running','R','R+','S','D','DK','I','T','t','Z','X','P','W']);
const safeTime=n=>Math.round(n*1000)/1000;

export function evidenceScope(report,selection,question){
  const {startMs,endMs,pid,tid}=selection||{};
  const scope={};
  if(startMs!=null||endMs!=null){
    if(!validTime(startMs)||!validTime(endMs)||ns(startMs)>=ns(endMs))throw Error('RANGE');
    Object.assign(scope,{startMs,endMs});
  }
  for(const [id,value] of [['pid',pid],['tid',tid]]){
    if(value!=null&&!validId(value))throw Error('RANGE');
    const requested=Number(new RegExp('\\b'+id+'\\s*[:=#]?\\s*(\\d{1,10})\\b','i').exec(question)?.[1]);
    if(value!=null)scope[id]=value;
    else if(validId(requested))scope[id]=requested;
  }
  if(scope.pid==null&&scope.tid==null&&validId(report.targetPid)&&report.targetPid>0)scope.pid=report.targetPid;
  return scope;
}

const lifecycle={
  binder:{table:'android_binder_txns',ts:'client_ts',duration:'client_dur',pid:'client_pid',tid:'client_tid',
    fields:'x.binder_txn_id AS id, x.client_process AS process_name, x.client_thread AS thread_name, '+
      'coalesce(x.aidl_name,x.method_name,x.interface,x.server_process) AS label, x.server_pid, x.server_tid, '+
      'x.is_sync, x.server_dur / 1000000.0 AS server_ms'},
  input:{table:'android_input_events',ts:'dispatch_ts',duration:'total_latency_dur',pid:'pid',tid:'tid',
    fields:'coalesce(x.input_event_id,x.event_seq) AS id, x.process_name, x.thread_name, x.event_type AS label, '+
      'x.handling_latency_dur / 1000000.0 AS handling_ms, x.end_to_end_latency_dur / 1000000.0 AS end_to_end_ms, '+
      'x.is_speculative_frame AS speculative'},
};

function query(kind,scope,hint=false){
  const {startMs,endMs,pid,tid}=scope;
  const data=!hint&&lifecycle[kind];
  if(data){
    const ts='x.'+data.ts,dur='x.'+data.duration;
    const where=[ts+' IS NOT NULL',dur+'>0'];
    if(pid!=null)where.push('x.'+data.pid+'='+pid);
    if(tid!=null)where.push('x.'+data.tid+'='+tid);
    if(startMs!=null)where.push(ts+'<'+ns(endMs),ts+'+'+dur+'>'+ns(startMs));
    const order=startMs==null?dur:'min('+ts+'+'+dur+','+ns(endMs)+')-max('+ts+','+ns(startMs)+')';
    return 'SELECT '+data.fields+', x.'+data.pid+' AS pid, x.'+data.tid+' AS tid, '+ts+' / 1000000.0 AS start_ms, '+
      dur+' / 1000000.0 AS duration_ms FROM '+data.table+' x WHERE '+where.join(' AND ')+
      ' ORDER BY '+order+' DESC, id LIMIT '+(limit+1);
  }
  const memory=kind==='memory',frame=kind==='frames',perProcess=memory||frame;
  const states=kind==='states'||kind==='io',cpu=kind==='cpu';
  const fields=['x.id','x.ts / 1000000.0 AS start_ms','p.pid','substr(p.name,1,160) AS process_name'];
  const where=[];
  let source;
  if(memory){
    source='counter x JOIN process_counter_track c ON c.id=x.track_id';
    fields.push('x.value AS sample','c.name AS label');
    where.push("c.name IN ('mem.rss','mem.rss.anon','mem.rss.file','mem.swap','mem.rss.shmem')");
  }else{
    fields.push('x.dur / 1000000.0 AS duration_ms');
    where.push('x.dur>0');
    if(frame){
      source='actual_frame_timeline_slice x';
      fields.push('substr(x.jank_type,1,120) AS label');
    }else{
      fields.push('t.tid','substr(t.name,1,100) AS thread_name');
      if(states){
        source='thread_state x JOIN thread t ON t.utid=x.utid';
        fields.push('x.state AS label','x.io_wait AS io_wait','x.waker_utid AS waker_utid');
        if(kind==='io')where.push('x.io_wait=1');
        else if(tid==null)where.push('t.tid=p.pid');
      }else if(cpu){
        source='sched x JOIN thread t ON t.utid=x.utid';
        fields.push('x.cpu AS core');
        if(tid==null)where.push('t.tid>0');
      }else{
        source='slice x JOIN thread_track k ON k.id=x.track_id JOIN thread t ON t.utid=k.utid';
        fields.push('substr(x.name,1,260) AS label');
        const patterns=templates.find(row=>row[0]===kind)?.[2];
        if(patterns)where.push("lower(x.name) NOT LIKE 'jit compil%'",'('+patterns.map(term=>"lower(x.name) LIKE '"+term+"'").join(' OR ')+')');
      }
    }
  }
  source+=' JOIN process p ON p.upid='+(memory?'c':frame?'x':'t')+'.upid';
  if(pid!=null)where.push('p.pid='+pid);
  if(tid!=null)where.push(perProcess?'p.upid IN (SELECT upid FROM thread WHERE tid='+tid+')':'t.tid='+tid);
  if(startMs!=null){
    where.push('x.ts<'+ns(endMs),memory?'x.ts>='+ns(startMs):'x.ts+x.dur>'+ns(startMs));
  }
  const order=memory?'x.value DESC':startMs==null?'x.dur DESC':
    'min(x.ts+x.dur,'+ns(endMs)+')-max(x.ts,'+ns(startMs)+') DESC';
  return 'SELECT '+fields.join(', ')+' FROM '+source+' WHERE '+where.join(' AND ')+' ORDER BY '+order+', x.id LIMIT '+(limit+1);
}

export function traceQuestions(question,scope,previous=[]){
  let kinds=templates.filter(([,test])=>test.test(question)).map(([kind])=>kind);
  if(!kinds.length)kinds=previous.length?previous:['slices','states'];
  if(kinds.length===1&&!['states','cpu','memory'].includes(kinds[0]))kinds.push('states');
  return kinds.filter(kind=>kind==='slices'||templates.some(row=>row[0]===kind)).slice(0,2)
    .map(kind=>({kind,sql:query(kind,scope)}));
}

const label=value=>typeof value==='string'?value.slice(0,260).replace(/\p{Cc}/gu,' '):'';
const number=value=>typeof value==='number'||typeof value==='string'&&value.trim()?Number(value):NaN;
function evidence(kind,row,scope){
  const start=number(row?.start_ms),duration=number(row?.duration_ms);
  const id=number(row?.id),sample=number(row?.sample);
  if(!Number.isSafeInteger(id)||id<0||!validTime(start))return null;
  const numeric={id};
  for(const key of ['pid','tid','core','io_wait','waker_utid']){
    const n=number(row[key]);
    if(validId(n))numeric[key]=n;
  }
  for(const key of ['server_pid','server_tid','is_sync','speculative']){
    const n=number(row[key]);
    if(validId(n))numeric[key]=n;
  }
  // Lifecycle metrics describe the complete event, not its overlap with a selection.
  for(const key of ['server_ms','handling_ms','end_to_end_ms']){
    const n=number(row[key]);
    if(validTime(n))numeric['full_'+key]=safeTime(n);
  }
  if(scope.pid!=null&&numeric.pid!==scope.pid)return null;
  if(scope.tid!=null&&!['memory','frames'].includes(kind)&&numeric.tid!==scope.tid)return null;
  if(kind==='memory'){
    if(!Number.isFinite(sample)||start<(scope.startMs??0)||start>=(scope.endMs??Infinity))return null;
    Object.assign(numeric,{startMs:safeTime(start),sample});
    if(/^mem\.(?:rss(?:\.(?:anon|file|shmem))?|swap)$/.test(row.label))numeric.counter=row.label;
  }else{
    if(!validTime(duration)||duration<=0)return null;
    const startMs=Math.max(start,scope.startMs??0),endMs=Math.min(start+duration,scope.endMs??Infinity);
    if(endMs<=startMs)return null;
    Object.assign(numeric,{startMs:safeTime(startMs),endMs:safeTime(endMs),durationMs:safeTime(endMs-startMs)});
    if(['states','io'].includes(kind)&&knownState.has(row.label))numeric.state=row.label;
    if(kind==='frames'&&row.label&&row.label!=='Unknown')numeric.jank=row.label!=='None';
  }
  // Local labels are for navigation only. The outbound projection is built
  // separately and never contains process names, paths, app labels or SQL.
  return {numeric,local:{label:label(row.label),process:label(row.process_name),thread:label(row.thread_name)}};
}

export async function queryEvidence(api,{report,selection,question,previous,signal}){
  const scope=evidenceScope(report,selection,question);
  const groups=[];
  async function read(kind,sql){
    signal?.throwIfAborted();
    const response=await api.perfTrace({action:'query',id:report.id,sql});
    signal?.throwIfAborted();
    if(!response?.ok&&['changed','missing','cancelled'].includes(response?.code))throw Error('STALE');
    const data=response?.ok&&response.result;
    const available=Array.isArray(data?.rows);
    const rows=available?data.rows.slice(0,limit).map(row=>evidence(kind,row,scope)).filter(Boolean):[];
    const limited=available&&(!!data.limited||data.rows.length>limit);
    return {kind,sql,available,limited,rows,code:response?.code};
  }
  for(const {kind,sql} of traceQuestions(question,scope,previous)){
    const table=lifecycle[kind]?.table;
    let group=await read(kind,sql);
    if(table&&!group.rows.length&&(group.available||group.code==='sql')){
      const fallback=await read(kind,query(kind,scope,true));
      if(fallback.rows.length)group={...fallback,hintOnly:true};
    }
    if(table&&!group.hintOnly)group.table=table;
    if(!group.table&&templates.some(row=>row[0]===kind&&row[2]))group.hintOnly=true;
    groups.push(group);
  }
  return {scope,groups};
}

export function traceEvidenceText({groups,scope},analysis){
  const lost=analysis?.quality?.lostEvents;
  const data={source:'Perfetto SQL',scope,timeUnit:'ms',clock:'trace',
    lostEvents:Number.isSafeInteger(lost)&&lost>=0?lost:null,
    groups:groups.map(({kind,available,limited,rows,table,hintOnly})=>({kind,available,limited,table,
      ...(hintOnly&&{evidenceType:'slice-name hint only; not proof of a transaction, lifecycle, or causal latency'}),
      ...(table==='android_input_events'&&{timing:'durationMs covers dispatch-to-ack overlap, not display. speculative=1 means inferred frame association; display latency is an estimate.'}),
      order:kind==='memory'?'highest samples, not a time series':'longest overlaps, not total CPU time',
      rows:rows.map(row=>row.numeric)}))};
  return JSON.stringify(data,null,2);
}
