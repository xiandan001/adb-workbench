'use strict';
const fs=require('node:fs/promises');

// /proc/uptime follows CLOCK_BOOTTIME on Android. Its first field has 10 ms
// precision. Include both the transport round trip and truncation in bounds.
async function sampleClock(read,now=Date.now,ticks=()=>performance.now()){
  const begin=now(),mono=ticks();
  const output=String(await read()).trim();
  const end=now(),elapsed=ticks()-mono;
  const match=/^(\d+(?:\.\d+)?)\s+[\d.]+\r?\n([0-9a-f-]{36})$/i.exec(output);
  if(!match||end<begin||end-begin>2500||Math.abs(elapsed-(end-begin))>100)return;
  const boot=Number(match[1])*1000;
  if(!Number.isFinite(boot)||boot<0)return;
  return {bootId:match[2],offset:Math.round((begin+end)/2-boot),uncertainty:Math.ceil((end-begin)/2)+10,boot};
}

function calibrate(first,last){
  if(!first||!last||first.bootId!==last.bootId||last.boot<=first.boot)return;
  const spread=Math.abs(last.offset-first.offset);
  if(spread>first.uncertainty+last.uncertainty+30)return;
  const offset=Math.round((first.offset+last.offset)/2);
  const uncertainty=Math.ceil(Math.max(first.uncertainty,last.uncertainty)+spread/2)+1;
  return {offset,uncertainty};
}

async function playbackChunk(store,session,name,start){
  const entry=session.files.find(file=>file.name===name);
  if(!entry || !name.endsWith('.jsonl') || !Number.isSafeInteger(start) || start<0 ||
    !['completed','interrupted','partial'].includes(session.status) || session.unsaved)throw Error();
  const path=await store.filePath(session.id,name,true);
  const handle=await fs.open(path,'r');
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size!==entry.bytes||start>=stat.size||stat.size>16*1024*1024)throw Error();
    const bytes=Buffer.alloc(Math.min(256*1024,stat.size-start));
    const result=await handle.read(bytes,0,bytes.length,start);
    if(result.bytesRead!==bytes.length)throw Error();
    return {ok:true,bytes};
  }finally{await handle.close();}
}

module.exports={sampleClock,calibrate,playbackChunk};
