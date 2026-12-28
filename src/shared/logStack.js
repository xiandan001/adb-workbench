import {elfSymbols} from './logStackElf.js';

const framework=/^(?:java|javax|android|androidx|kotlin|kotlinx|dalvik|sun|com\.android|com\.google\.android)\./;
const java=/\bat\s+([\w.$]+)\.([\w$<>]+)\(([^():]*)(?::(\d{1,8}))?\)/;
const native=/#\d+\s+pc\s+(?:0x)?([\da-f]{1,16})\s+([^\s]+?\.so)\b/i;
const location=/([\p{L}\d_.$-]{1,140}\.(?:kt|kts|java|cc|cpp|c|hpp|h|rs|ts|tsx|js|ets|dart)):(\d{1,8})\b/iu;
const sourceFile=f=>typeof f==='string' && /^[\p{L}\d_.$-]{1,140}\.(?:kt|kts|java|cc|cpp|c|hpp|h|rs|ts|tsx|js|ets|dart)$/iu.test(f);
const formatError=()=>{throw Error('FORMAT');};
const inRange=(pc,address,size)=>Number.isSafeInteger(address)&&Number.isSafeInteger(size)&&pc>=address&&pc<address+size;

export function parseStack(text,pkg=''){
  const frames=[];
  let cause='',depth=0;
  for (const raw of text.slice(0,65536).split(/\r?\n/)){
    const line=raw.slice(0,2048);
    const nested=line.match(/\bCaused by:\s*(.+)/);
    if(nested){cause=nested[1];depth++;}
    const j=java.exec(line),n=!j&&native.exec(line),pos=!j&&!n&&location.exec(line);
    if(j)frames.push({type:'java',className:j[1],method:j[2],file:sourceFile(j[3])?j[3]:'',line:Number(j[4])||0,depth});
    else if(n && Number.isSafeInteger(parseInt(n[1],16)))frames.push({type:'native',lib:n[2].split('/').at(-1),
      pc:parseInt(n[1],16),build:line.match(/\bBuildId:\s*([a-f0-9]{8,128})\b/i)?.[1]?.toLowerCase(),depth});
    else if(pos)frames.push({type:'other',file:pos[1],line:Number(pos[2]),depth});
    if(frames.length===160)break;
  }
  return summarize({frames,cause,pkg});
}
function summarize(stack){
  const rank=row=>{
    const app=stack.pkg&&row.className?.startsWith(stack.pkg+'.');
    const system=framework.test(row.className||'')||/^lib(?:c|art|android|log)\.so$/.test(row.lib||'');
    return (app?10000:system?0:5000)+row.depth*10+(row.file&&row.line?2:0)+(row.original?1:0);
  };
  const primary=stack.frames.reduce((best,row)=>!best||rank(row)>rank(best)?row:best,null);
  return {...stack,primary};
}
export function frameLabel(row){
  const symbol=[row.className,row.method].filter(Boolean).join('.');
  return [symbol,row.file&&row.line?row.file+':'+row.line:row.lib?row.lib+' + 0x'+row.pc.toString(16):''].filter(Boolean).join(' · ');
}

async function* readLines(file) {
  let rest='';
  const reader=file.stream().pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done)break;
      const lines=(rest+value).split(/\r?\n/);
      rest=lines.pop();
      if(rest.length>65536)formatError();
      for(const line of lines){
        if(line.length>65536)formatError();
        yield line;
      }
    }
    if(rest)yield rest;
  }finally{await reader.cancel().catch(()=>{});}
}

async function retrace(file,frames) {
  const selected=new Map(),matches=new Map();
  for(const frame of frames.filter(row=>row.type==='java')){
    if(!selected.has(frame.className))selected.set(frame.className,[]);
    selected.get(frame.className).push(frame);
  }
  let original='',source='',scope;
  for await(const text of readLines(file)){
    if(text.startsWith('#')||text.trimStart().startsWith('#')){
      if(scope&&text.includes('sourceFile')){
        const fileName=text.match(/"fileName"\s*:\s*"([^"]+)"/)?.[1];
        if(sourceFile(fileName))source=fileName;
      }
      continue;
    }
    if(!/^\s/.test(text)){
      const row=text.match(/^([\w.$]+)\s+->\s+([\w.$]+):$/);
      original=row?.[1]||'';
      scope=selected.get(row?.[2]);
      source='';
      continue;
    }
    if(!scope)continue;
    const member=text.trim().match(/^(?:(\d+):(\d+):)?\S+\s+([\w.$<>]+)\([^)]*\)(?::(\d+)(?::(\d+))?)?\s+->\s+([\w$<>]+)$/);
    if(!member)continue;
    const [,low,high,qualified,start,end,target]=member;
    for(const frame of scope){
      if(frame.method!==target || low && frame.line && (frame.line<Number(low)||frame.line>Number(high)))continue;
      const list=matches.get(frame)||[];
      if(list.length>=12)continue;
      const dot=qualified.lastIndexOf('.');
      const className=dot<0?original:qualified.slice(0,dot),method=qualified.slice(dot+1);
      const base=className.split('.').at(-1).split('$')[0];
      const filename=(className===original&&source)||base.replace(/Kt$/,'')+(frame.file.endsWith('.kt')||base.endsWith('Kt')?'.kt':'.java');
      const offset=low && frame.line?frame.line-Number(low):0;
      const line=start?Math.min(Number(start)+offset,Number(end||start)):frame.line;
      list.push({...frame,original:frame,className,method,file:filename,line,inferred:!source||className!==original});
      matches.set(frame,list);
    }
  }
  if(!matches.size)throw Error('NO_MATCH');
  return frames.flatMap(row=>{
    const items=matches.get(row);
    return items?items.map(item=>({...item,ambiguous:items.length>1})):[row];
  });
}

function breakpadId(build){
  const bytes=build.padEnd(32,'0').slice(0,32).match(/../g);
  return [3,2,1,0,5,4,7,6,8,9,10,11,12,13,14,15].map(index=>bytes[index]).join('')+'0';
}
async function breakpad(file,frames){
  const names=new Map(),matches=new Map();
  let candidates,found=[];
  for await(const text of readLines(file)){
    if(!candidates){
      const module=text.match(/^MODULE\s+\S+\s+\S+\s+([a-f0-9]+)\s+(\S+)$/i);
      if(!module)formatError();
      candidates=frames.filter(row=>row.lib===module[2] && row.build && breakpadId(row.build)===module[1].toLowerCase());
      if(!candidates.length)throw Error('BUILD_ID');
    }else if(text.startsWith('FILE ')){
      if(names.size>=150000)formatError();
      const fileRow=text.match(/^FILE (\d+) (.+)$/);
      const name=fileRow?.[2].split(/[/\\]/).at(-1);
      if(sourceFile(name))names.set(fileRow[1],name);
    }else if(text.startsWith('FUNC ')){
      const fn=text.match(/^FUNC (?:m )?([\da-f]+) ([\da-f]+) [\da-f]+ (.+)$/i);
      found=fn?candidates.filter(row=>inRange(row.pc,parseInt(fn[1],16),parseInt(fn[2],16))):[];
      for(const row of found)matches.set(row,{...row,original:row,method:fn[3].slice(0,240)});
    }else if(found.length){
      const info=text.match(/^([\da-f]+) ([\da-f]+) (\d+) (\d+)$/i);
      if(info&&names.has(info[4]))for(const row of found) {
        if(inRange(row.pc,parseInt(info[1],16),parseInt(info[2],16)))
          Object.assign(matches.get(row),{file:names.get(info[4]),line:Number(info[3])});
      }
    }
  }
  if(!matches.size)throw Error('NO_MATCH');
  return frames.map(row=>matches.get(row)||row);
}

// Files are selected explicitly, processed locally in a dedicated worker and never persisted.
export async function restoreFrames(stack,file,name) {
  if(!file?.size||file.size>2*1024**3)formatError();
  const frames=/\.txt$/i.test(name)?await retrace(file,stack.frames)
    :/\.sym$/i.test(name)?await breakpad(file,stack.frames)
    :await elfSymbols(file,stack.frames);
  return summarize({...stack,frames:frames.slice(0,320)});
}
