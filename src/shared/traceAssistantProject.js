const packagePattern=/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/;
const source=/\b[\w$.-]{1,120}\.(?:kt|kts|java|c|cpp|h|cc|rs|js|ts):[1-9]\d{0,7}\b/i;

export function traceLabels(analysis,selection,evidence){
  const labels=new Set(),processes=new Set();
  function add(row){
    if(!row||labels.size>=96)return;
    if(selection?.pid!=null&&row.pid!=null&&selection.pid!==row.pid)return;
    if(selection?.tid!=null&&row.tid!=null&&selection.tid!==row.tid)return;
    if(Number.isFinite(selection?.startMs)&&Number.isFinite(row.startMs)&&
      (row.startMs>=selection.endMs||(row.endMs??row.startMs+(row.durationMs||0))<selection.startMs))return;
    for(const name of [row.label,row.thread,row.frame,row.symbol,row.method,row.serverProcess,row.serverThread,
      row.ownerMethod,row.blockedMethod,row.ownerSource,row.interface,row.service]){
      if(typeof name==='string'&&name.trim())labels.add(name.slice(0,300).replace(/\p{Cc}/gu,' '));
    }
    if(typeof row.process==='string'&&row.process.length<=200)processes.add(row.process);
  }
  add(selection);
  for(const group of evidence?.groups||[])for(const row of group.rows)add({...row.numeric,...row.local});
  for(const finding of (analysis?.findings||[]).slice(0,60)){
    add(finding);
    for(const row of (finding.evidence||[]).slice(0,6))add(row);
  }
  for(const section of (analysis?.sections||[]).slice(0,30))for(const row of (section.rows||[]).slice(0,32))add(row);
  return {labels:[...labels],processes:[...processes]};
}

export function tracePackage(report,analysis,context){
  const processes=[...new Set(context.processes.map(name=>name.split(':')[0]).filter(name=>packagePattern.test(name)))];
  return [analysis?.target?.packageName,report.packageName,report.foregroundPackage,processes.length===1&&processes[0]]
    .find(name=>typeof name==='string'&&name.length<=200&&packagePattern.test(name))||'';
}

export function projectMatch(projects,packageName){
  const found=projects.filter(item=>!item.unavailable&&packageName&&item.packages?.includes(packageName));
  return found.length===1?found[0]:null;
}

export function sourceHints(labels){
  const frames=labels.filter(label=>source.test(label)).slice(0,12);
  const classes=new Set();
  for(const label of labels){
    if(classes.size>=8||source.test(label))continue;
    const match=/(?:^|[\s(/])((?:[a-z]\w*\.){1,8})([A-Z][a-zA-Z0-9_]{1,90})(?:[$.#:]|\b)/.exec(label);
    if(match)classes.add(match[1].replaceAll('.','/')+match[2]);
  }
  // A class hint finds candidates only; line 1 is a scanner anchor, not a
  // source-level attribution. Return exact stack frames whenever available.
  const text=frames.length?frames:[...classes].flatMap(name=>[name+'.kt:1',name+'.java:1']);
  return {text:text.join('\n').slice(0,8192),exact:frames.length>0};
}
