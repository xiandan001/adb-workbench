// Numeric, process-local diagnostics only. Never retain event targets or typed values.
const samples=[], timings=[];
let latestQueue,notify;
const maxSamples=1440;
let counter=0, connected=false, timer, watching=false, lastPage='', routeRevision=0;
const observers=[];
function push(list,value) { list.push(value); if(list.length>maxSamples)list.splice(0,list.length-maxSamples); }
function timing(kind,value,route=lastPage) {
  if(!Number.isFinite(value)||value<0)return;
  push(timings,{at:Date.now(),kind,route,ms:Math.round(value)});
}
export function summarize(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b)=>a-b);
  return {count:values.length,p95:sorted[Math.ceil(values.length*0.95)-1],peak:sorted.at(-1)};
}

// Poll intervals vary with visibility. Compare elapsed-time windows rather
// than counts, so opening the monitor cannot manufacture a growth warning.
function memoryTrend(rows) {
  const end=rows.at(-1)?.at;
  // Five 60 s background intervals also include several IPC round trips.
  const recent=rows.filter(row=>end-row.at<=310000&&Number.isFinite(row.workingMiB));
  const span=end-recent[0]?.at;
  if(recent.length<6||span<90000)return null;
  const windows=[[],[],[]];
  for(const row of recent){
    const index=Math.max(0,Math.min(2,Math.floor((row.at-recent[0].at)*3/span)));
    windows[index].push(row.workingMiB);
  }
  if(windows.some(values=>values.length<2))return null;
  const [first,middle,last]=windows.map(values=>{
    values.sort((a,b)=>a-b);
    return (values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;
  });
  const deltaMiB=Math.round(last-first);
  return {deltaMiB,growing:deltaMiB>=Math.max(128,first*.2)&&middle-first>=32&&last-middle>=32};
}

export function desktopHealth(rows,queue) {
  const tasks=queue?.tasks||[];
  const background=tasks.filter(task=>task.state!=='waiting'&&task.priority!=='interactive').length;
  const waitMs=Math.max(0,...tasks.filter(task=>task.state==='waiting').map(task=>task.waitMs));
  const last=rows.at(-1);
  const blocked=rows.some(row=>last.at-row.at<=60000&&row.mainLoop?.peakMs>=200);
  return {memory:memoryTrend(rows),background,waitMs,blocked};
}
export function desktopVitals() {
  const last=samples.at(-1);
  return { samples:[...samples],timings:[...timings],current:last&&{...last,queue:latestQueue}, watching,
    health:desktopHealth(samples,latestQueue),
    navigation:summarize(timings.filter(t=>t.kind==='nav').map(t=>t.ms)),
    input:summarize(timings.filter(t=>t.kind==='event').map(t=>t.ms)),
    blocks:summarize(timings.filter(t=>t.kind==='longtask').map(t=>t.ms)),
    startup:timings.find(t=>t.kind==='first')?.ms };
}
async function poll() {
  const ticket=++counter;
  clearTimeout(timer);
  try{
    const value=await window.electronAPI?.desktopVitals?.();
    if(ticket!==counter||!value?.ok)return;
    latestQueue=value.queue;
    const summary=latestQueue&&{active:latestQueue.active,waiting:latestQueue.waiting,cancelled:latestQueue.cancelled,
      completed:latestQueue.completed,failed:latestQueue.failed,mode:latestQueue.mode};
    push(samples,{at:Date.now(),route:lastPage,rows:value.rows,workingMiB:value.workingMiB,cpu:value.cpu,queue:summary,mainLoop:value.mainLoop});
    if(watching&&!document.hidden)notify?.(desktopVitals());
  } catch { /* A closing process may no longer have a main window. */ }
  finally {
    if(ticket===counter&&connected)timer=setTimeout(poll, watching&&!document.hidden?3000:60000);
  }
}
export function observeDesktop() {
  if(connected)return;
  connected=true;
  for(const type of ['longtask','event']) {
    if(!globalThis.PerformanceObserver?.supportedEntryTypes?.includes(type))continue;
    const observer=new PerformanceObserver(list=>{
      for(const entry of list.getEntries()) timing(type,entry.duration);
    });
    observer.observe({type,durationThreshold:16});observers.push(observer);
  }
  timer=setTimeout(poll,5000);
  const visible=()=>{if(watching&&!document.hidden)void poll();};
  document.addEventListener('visibilitychange',visible);
  return ()=>{
    document.removeEventListener('visibilitychange',visible);
    observers.splice(0).forEach(observer=>observer.disconnect());
    clearTimeout(timer);counter++;connected=false;
  };
}
export function watchVitals(active,listener) {
  watching=active;
  notify=listener;
  if(connected&&active)void poll();
}
export function noteRoute(page,from) {
  const first=!lastPage;
  if(page===lastPage)return;
  lastPage=page;
  const revision=++routeRevision;
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    if(revision===routeRevision&&!document.hidden)timing(first?'first':'nav',performance.now()-(first?0:from),page);
  }));
}
