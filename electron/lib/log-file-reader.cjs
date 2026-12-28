const { createLogCaptureBuffer } = require('./log-capture-buffer.cjs');
const { MAX_LOG_LINE_BYTES } = require('./log-bounded-lines.cjs');
const { parseLogLine } = require('./log-line-parser.cjs');
const { planFiles, scan } = require('./log-file-sources.cjs');

const FILE_LIMITS = Object.freeze({ maxEntries: 200000, maxBytes: 100 * 1024 * 1024, maxLineBytes: MAX_LOG_LINE_BYTES });
const largeThreshold=256*1024*1024;

function publicSource({id,name,bytes,kind,lines,encoding,format,clockBasis,firstTs,lastTs}) {
  return { id,name,bytes,kind,lines,encoding,format,clockBasis,firstTs,lastTs };
}
function classify(row, source) {
  const format=row.logFormat || (row.pid!==undefined ? 'logcat' : 'text');
  if (!source.format || source.format==='text') source.format=format;
  if (!Number.isFinite(row.ts) || !row.clockBasis || row.clockBasis==='unknown') return;
  source.clockBasis ||= row.clockBasis;
  if (source.clockBasis!==row.clockBasis) source.clockBasis='mixed';
  source.firstTs ??= row.ts;
  source.lastTs = row.ts;
}
function entry(raw, line, source, requestId) {
  const id='file:'+requestId+':'+(source.id==='s0'?'':source.id+':')+line;
  const row=parseLogLine('file',line===1 ? raw.replace(/^\uFEFF/,'') : raw,{id});
  row.fileName=source.name;row.fileId=source.id;row.lineNumber=line;
  return row;
}

async function readLogFile(file, { requestId, signal, onProgress = () => {}, ...limits } = {}) {
  const options = { ...FILE_LIMITS, ...limits };
  const sources=await planFiles(Array.isArray(file)?file:[file]);
  const logs=sources.filter(item=>item.kind==='log');
  const totalBytes=logs.reduce((sum,item)=>sum+item.bytes,0);
  // Share both count and byte budgets between inputs. A noisy last file must
  // not displace every other source before the window reaches the renderer.
  const stores = [], multiple=logs.length>1;
  const perFile = multiple ? { maxEntries:Math.max(1,Math.floor(Math.min(options.maxEntries,50000)/logs.length)),
    maxBytes:Math.max(1,Math.floor(options.maxBytes/logs.length)) } : options;
  let readBytes=0,lastProgress=0;
  const counts = { lineCount:0,omittedLines:0,omittedBytes:0,maxPendingBytes:0,pendingBytes:0 };
  const state = () => ({ requestId, readBytes, totalBytes, ...counts,
    keptCount: stores.reduce((sum,s)=>sum+s.length,0), keptBytes: stores.reduce((sum,s)=>sum+s.bytes,0),
    truncated: stores.some(s=>s.truncated) || counts.omittedLines > 0 });
  onProgress(state());
  for(const source of logs) {
    const store = createLogCaptureBuffer(perFile); stores.push(store);
    const base={...counts}, fileBase=readBytes;
    const sparse=source.index=[];
    const update=(bytes,stats)=>{
      readBytes=fileBase+bytes;
      for(const key of ['lineCount','omittedLines','omittedBytes']) counts[key]=base[key]+stats[key];
      counts.maxPendingBytes=Math.max(base.maxPendingBytes,stats.maxPendingBytes);
      counts.pendingBytes=stats.pendingBytes;
      if(Date.now()-lastProgress>=125) {lastProgress=Date.now();onProgress(state());}
    };
    const stats=await scan(source,{signal,maxLineBytes:options.maxLineBytes,progress:update,visit(raw,line,offset) {
      const checkpoint=!sparse.length || offset-sparse.at(-1).offset>=1024*1024;
      const lazy = !source.member && source.encoding==='utf-8' && source.bytes>largeThreshold;
      if(lazy && offset<source.bytes-16*1024*1024 && !checkpoint && line>32)return;
      const row=entry(raw,line,source,requestId);
      classify(row,source);
      if(checkpoint && !source.member && source.encoding==='utf-8' && sparse.length<65536)
        sparse.push({offset,line,ts:row.ts});
      if(!lazy || offset>=source.bytes-16*1024*1024)store.push(row);
      else source.windowed=true;
    }});
    source.lines=stats.lineCount;
    update(source.bytes,stats);
  }
  const stats = { ...state(), files:sources.map(publicSource) };
  stats.truncated ||= logs.some(s=>s.windowed);
  const entries=stores.flatMap(store=>store.toArray());
  const basis=logs[0]?.clockBasis;
  const same = multiple && ['utc','device-with-zone'].includes(basis) &&
    entries.length>0 && entries.every(row=>row.clockBasis===basis && Number.isFinite(row.ts));
  stats.alignment = multiple ? same ? 'aligned' : 'unverified' : 'single';
  if(same)entries.sort((a,b)=>a.ts-b.ts);
  onProgress(stats);
  return { entries, stats, sources };
}
module.exports = { FILE_LIMITS, readLogFile, entry };
