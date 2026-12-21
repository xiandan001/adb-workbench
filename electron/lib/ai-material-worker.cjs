'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const {lineFilter,eventTime}=require('./ai-workspace-selection.cjs');
const {sanitize,stripControls}=require('./ai-workspace-evidence.cjs');
const {createTextSpool}=require('./ai-material-spool.cjs');
const {withLocale}=require('./localization.cjs');

const {dir,selection,kind,flag,locale}=workerData;
const check=()=>{if(Atomics.load(flag,0))throw Error('cancelled');};
const file=createTextSpool(dir,check);
const filter=lineFilter(selection);
let line=0,through=0,matched=0,redactions=0,key=false,hasContent=false;
const context=[],tail=[];

// The source is split only at actual line breaks, never at worker messages.
// Even excluded lines affect private-key state and context distance.
function write(row) {
  const safe=row.secret?'[REDACTED]':sanitize(row.text);
  if(safe!==row.text)redactions++;
  if(safe.trim())hasContent=true;
  file.add(safe,row.line);
}
function select(row) {
  matched++;
  if(!selection.maxLines)return write(row);
  tail.push(row);
  if(tail.length>selection.maxLines)tail.shift();
}
function accept(raw) {
  if(!(++line%512))check();
  const text=stripControls(raw);
  const begin=/-----BEGIN [^-\n]*PRIVATE KEY-----/.test(text);
  const end=/-----END [^-\n]*PRIVATE KEY-----/.test(text);
  if(end&&!key&&!begin)throw Error('incomplete key');
  const secret=key||begin||end;
  key=secret&&!end;
  const event=eventTime(text,kind);
  const inTime=filter.inTime(event);
  while(context.length&&context[0].line<line-filter.context)context.shift();
  if(inTime&&filter.matches(text)){
    for(const row of context)select(row);
    context.length=0;
    through=line+filter.context;
  }
  if(!inTime&&event)return;
  const row={line,text,secret};
  if(line<=through)select(row);
  else if(filter.context)context.push(row);
}

let skipLF=false;
const pieces=[];
function consume(chunk) {
  let offset=skipLF&&chunk[0]==='\n'?1:0;
  skipLF=chunk.endsWith('\r');
  const breaks=/\r\n?|\n/g;
  breaks.lastIndex=offset;
  for(let found;(found=breaks.exec(chunk));){
    const part=chunk.slice(offset,found.index);
    accept(pieces.length?pieces.join('')+part:part);
    pieces.length=0;
    offset=breaks.lastIndex;
  }
  if(offset<chunk.length)pieces.push(chunk.slice(offset));
}
parentPort.on('message',chunk=>withLocale(locale,()=>{
  try {
    check();
    if(chunk!==null){consume(chunk);parentPort.postMessage(true);return;}
    if(pieces.length)accept(pieces.join(''));
    for(const row of tail)write(row);
    if(!hasContent)file.abort();
    const manifest=hasContent?file.finish():null;
    parentPort.postMessage({manifest,original:line,matched,redactions,unknown:filter.unknown()});
  } catch(error) {
    file.abort();
    parentPort.postMessage({failed:error.code==='storage'?'storage':'invalid'});
  }
  parentPort.close();
}));
