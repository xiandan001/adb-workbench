'use strict';

// The worker owns the disposable index. No directory or file name supplied by
// the renderer becomes a read root. Only the requested page crosses IPC.
const { isMainThread, parentPort, Worker, workerData } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const keyOf = str => process.platform === 'win32' ? str.toLowerCase() : str;
const hash = str => createHash('sha256').update(str).digest('hex');
const cache = new Map();

async function readEntry(file, source, stats, refresh) {
  const key = keyOf(file);
  let stamp;
  try {
    const stat = isMainThread ? await fs.promises.lstat(file,{bigint:true}) : fs.lstatSync(file, {bigint:true});
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size>64n*1024n*1024n) return {issue:'invalid'};
    stamp = [stat.size,stat.ino,stat.mtimeNs,stat.ctimeNs].join(':');
    const cached=cache.get(key);
    if (cached?.stamp===stamp && !(refresh && cached.issue)) return cached;
    stats.reads++;
    const json = isMainThread ? await fs.promises.readFile(file,'utf8') : fs.readFileSync(file,'utf8');
    const data=JSON.parse(json.replace(/^\uFEFF/,''));
    const snap=data?.snapshot;
    if (!snap || typeof snap!=='object' || Array.isArray(snap)) throw new TypeError();
    const date = data.capturedAt || snap.capturedAt || '';
    const entry = {stamp, source, time:Date.parse(date)||0, path:file, token:hash(file),
      id:data.id || file, name:data.name || path.basename(file),
      deviceId:data.deviceId || snap.deviceId || '', capturedAt:date,
      platform:snap.platform==='harmony'?'harmony':'android',
      model:snap.device?.model || '', project:data.project || '', build:snap.device?.build || '',
      android:snap.device?.android || '', systemVersion:snap.device?.systemVersion || '', apiVersion:snap.device?.apiVersion ?? null,
      packageCount:Array.isArray(snap.packages) && !snap.packageError ? snap.packages.length : null,
      checks:snap.checks || null, performanceSkipped:snap.performanceSkipped === true };
    if (!entry.deviceId || ['name','project','deviceId','model','id','build','android','systemVersion','capturedAt'].some(k=>typeof entry[k]!=='string')) throw new TypeError();
    cache.set(key,entry);
    return entry;
  } catch (error) {
    const item={stamp,issue:error.code==='EACCES'||error.code==='EPERM'?'denied':error.code==='ENOENT'?'missing':'invalid'};
    if(stamp && item.issue==='invalid') cache.set(key,item);
    return item;
  }
}

async function scan({dirs, options, cancelled}) {
  const {deviceId,platform,project,query='',selectedPath,source,cursor} = options;
  const term = query.toLowerCase().trim();
  const limit=Math.min(100,Math.max(1,Math.floor(Number(options.limit)||20)));
  const key=hash(JSON.stringify([dirs,deviceId,platform,project,term,source]));
  const rows=[], sources=new Set(), projects=new Set(), seen=new Set(), ids=new Set(), issues=[];
  const stats={reads:0};
  let issueCount=0;
  const problem = (file,kind) => {
    issueCount++;
    if (issues.length<100) issues.push({path:file,kind});
  };
  for (const root of dirs) {
    let names;
    try {
      names=await fs.promises.readdir(root,{withFileTypes:true});
      sources.add(root);
    } catch(error) {
      if (error.code!=='ENOENT') problem(root,'denied');
      continue;
    }
    for (const name of names) {
      if (Atomics.load(cancelled,0)) return null;
      if (!name.isFile() || !name.name.endsWith('.json')) continue;
      const file=path.join(root,name.name);
      if (seen.has(keyOf(file))) continue;
      seen.add(keyOf(file));
      const item=await readEntry(file,root,stats,options.refresh);
      if (source && source!==root) continue;
      if (item.issue) {problem(file,item.issue);continue;}
      if (deviceId && deviceId!==item.deviceId || platform && item.platform!==platform) continue;
      if (item.project) projects.add(item.project);
      if (project && item.project!==project) continue;
      if (term && ![item.name,item.android,item.systemVersion,item.build,item.model].some(s=>s.toLowerCase().includes(term))) continue;
      const identity=JSON.stringify([item.id,item.deviceId,item.capturedAt]);
      if (!ids.has(identity)) {ids.add(identity);rows.push(item);}
    }
  }
  for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
  rows.sort((a,b)=>b.time-a.time || a.token.localeCompare(b.token));
  let start=0;
  if (cursor) {
    const idx=rows.findIndex(row=>key+':'+row.token===cursor);
    if(idx===-1) throw new Error('STALE_CURSOR');
    start=idx+1;
  }
  const baselines=rows.slice(start,start+limit);
  return {...stats,baselines,total:rows.length,issues,issueCount,sources:[...sources],projects:[...projects].sort(),
    selected:rows.find(row=>row.path===selectedPath)||null,
    nextCursor: start+baselines.length<rows.length ? key+':'+baselines.at(-1).token : null};
}

if (!isMainThread && workerData?.baselineIndex) {
  parentPort.on('message',async message=>{
    try { parentPort.postMessage({id:message.id,result:await scan(message)}); }
    catch(error){ parentPort.postMessage({id:message.id,error:error.message==='STALE_CURSOR'?'STALE_CURSOR':'index_error'}); }
  });
}

function createBaselineIndex(WorkerType = Worker) {
  let worker, serial=0;
  const pending=new Map();
  function settle(id,error,result) {
    const job=pending.get(id);
    if (!job) return;
    pending.delete(id);
    job.signal?.removeEventListener('abort',job.abort);
    if (!pending.size) worker?.unref();
    if(error) job.reject(error);
    else job.resolve(result);
  }
  function start() {
    const file=__filename.replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2');
    const instance=new WorkerType(file,{workerData:{baselineIndex:true}});
    instance.on('message',({id,error,result})=>settle(id,error?new Error(error):null,result));
    const fail=()=>{
      if (worker!==instance) return;
      worker=null;
      for(const job of pending.values())job.fallback();
    };
    instance.on('error',fail);
    instance.on('exit',fail);
    return instance;
  }
  function query(dirs, options={}, signal) {
    const id=++serial;
    const cancelled=new Int32Array(new SharedArrayBuffer(4));
    return new Promise((resolve,reject)=>{
      const abort=()=>{Atomics.store(cancelled,0,1);settle(id,new DOMException('Cancelled','AbortError'));};
      const fallback=()=>scan({dirs,options,cancelled}).then(page=>settle(id,null,page),err=>settle(id,err));
      pending.set(id,{resolve,reject,signal,abort,fallback});
      if(signal?.aborted) {abort();return;}
      signal?.addEventListener('abort',abort,{once:true});
      try {
        worker ||= start();
        worker.ref();
        worker.postMessage({dirs,options,id,cancelled});
      } catch {fallback();}
    });
  }
  async function close() {
    for(const job of pending.values()) job.abort();
    const prev=worker;
    worker=null;
    await prev?.terminate();
  }
  return {query,close};
}
module.exports={createBaselineIndex};
