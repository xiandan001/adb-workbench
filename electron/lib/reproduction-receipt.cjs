'use strict';
const {createHash}=require('node:crypto');
const MAX_TIMELINE_BYTES=8*1024*1024;
const BLOCK_BYTES=64*1024;
const digest=data=>createHash('sha256').update(data).digest('hex');

// Keep the raw stream in device.log only. At most 3,001 playback slots plus
// 1,600 full blocks in a five-minute, 100 MiB capture fit the 8 MiB budget.
function preview(value){
  let text=logExcerpt(value,280);
  while(Buffer.byteLength(JSON.stringify(text))>512)text=text.slice(0,text.length>>1);
  return text.length===value.length?text:text.replace(/[\ud800-\udbff]$/,'')+'…';
}
// Preserve the first error/fatal row in a large threadtime block, even
// when its leading debug lines fill the entire visible preview.
function logExcerpt(text,limit){
  if(text.length<=limit)return text;
  const error=text.search(/(?:^|\n)\d\d-\d\d +[\d:.]+ +\d+ +\d+ +[EF] +/);
  if(error>0)return '…'+text.slice(error+1,error+limit);
  return text.slice(0,limit);
}
function validBlock(row,start,seq){
  return row.sourceTime==='host-receipt'&&Number.isFinite(row.offsetMs)&&row.offsetMs>=0&&
    row.seq===seq&&row.byteStart===start&&Number.isSafeInteger(row.byteLength)&&row.byteLength>0&&
    row.byteLength<=BLOCK_BYTES&&typeof row.sha256==='string'&&/^[a-f0-9]{64}$/.test(row.sha256);
}
// Neighborhoods seek to individual blocks; don't leave half a UTF-8
// character on either side of a clock or byte boundary.
function completePrefix(buffer,used){
  let i=used-1;
  while(i>=0&&used-i<4&&(buffer[i]&0xc0)===0x80)i--;
  if(i<0)return used;
  const lead=buffer[i];
  const width=lead<0xc2||lead>0xf4?1:lead<0xe0?2:lead<0xf0?3:4;
  return i+width>used?i:used;
}
function createReceipt({offset,now,appendJsonl}){
  let last={bytes:0},chain=Promise.resolve(),ended=false,truncated=false;
  let pending=[],size=0,total=0,seq=0,timer,at,offsetMs;
  const buffer=Buffer.allocUnsafe(BLOCK_BYTES);
  let used=0,byteStart=0;
  function flush(){
    clearTimeout(timer);timer=null;
    if(!size)return;
    const block=pending.join('');
    pending=[];size=0;
    chain=chain.then(async()=>{
      if(!last.truncated)last=await appendJsonl(block,MAX_TIMELINE_BYTES);
    }).catch(()=>{last={bytes:last.bytes,truncated:true};});
  }
  function seal(final=false){
    if(!used||truncated||last.truncated)return;
    const byteLength=final?used:completePrefix(buffer,used);
    if(!byteLength)return;
    const block=buffer.subarray(0,byteLength);
    const text=preview(block.toString('utf8'));
    const line=JSON.stringify({text,at,offsetMs,sourceTime:'host-receipt',seq:seq++,
      byteStart,byteLength,sha256:digest(block)})+'\n';
    byteStart+=byteLength;
    if(byteLength<used)buffer.copyWithin(0,byteLength,used);
    used-=byteLength;
    const bytes=Buffer.byteLength(line);
    if(total+bytes>MAX_TIMELINE_BYTES){truncated=true;return;}
    pending.push(line);size+=bytes;total+=bytes;
    if(size>=128*1024)flush();
    else if(!timer)timer=setTimeout(flush,1000);
  }
  return {
    write(data){
      if(ended||truncated||last.truncated||!data.length)return;
      const received=now(),stamp=offset();
      if(used&&Math.floor(stamp/100)!==Math.floor(offsetMs/100))seal();
      at=received;offsetMs=stamp;
      for(let i=0;i<data.length&&!truncated;){
        const length=Math.min(buffer.length-used,data.length-i);
        buffer.set(data.subarray(i,i+length),used);
        used+=length;i+=length;
        if(used===buffer.length)seal();
      }
    },
    async end(){
      ended=true;seal(true);flush();
      await chain;return {...last,truncated:truncated||!!last.truncated};
    }
  };
}
module.exports={createReceipt,MAX_TIMELINE_BYTES,validBlock,digest,BLOCK_BYTES,logExcerpt};
