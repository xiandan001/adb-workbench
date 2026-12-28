// Read section metadata and only the function names that cover requested PCs.
// Imported symbols remain data: no loader, command execution or project traversal.
const invalid=()=>{throw Error('FORMAT');};
async function read(file,offset,size){
  if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(size)||offset<0||size<0||offset+size>file.size||size>4*1024**2)invalid();
  return new DataView(await file.slice(offset,offset+size).arrayBuffer());
}
const u32=(v,at)=>v.getUint32(at,true);
const u64=(v,at)=>Number(v.getBigUint64(at,true));
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
async function moduleIdentity(file,sections){
  for(const row of sections.filter(row=>row.type===7&&row.size<=1024*1024).slice(0,32)){
    const notes=await read(file,row.offset,row.size);
    let base=0;
    while(base+12<=row.size){
      const nameSize=u32(notes,base),size=u32(notes,base+4),type=u32(notes,base+8);
      const data=base+12+Math.ceil(nameSize/4)*4;
      if(data+size>row.size)invalid();
      if(type===3&&nameSize===4&&u32(notes,base+12)===0x554e47&&size>=4&&size<=64){
        return hex(new Uint8Array(notes.buffer,data,size));
      }
      base=data+Math.ceil(size/4)*4;
    }
  }
  throw Error('BUILD_ID');
}
function lowerBound(items,value) {
  let left=0,right=items.length;
  while(left<right){
    const middle=Math.floor((left+right)/2);
    if(items[middle].pc<value)left=middle+1;
    else right=middle;
  }
  return left;
}
export async function elfSymbols(file,frames){
  const header=await read(file,0,64);
  if(header.getUint32(0)!==0x7f454c46||![1,2].includes(header.getUint8(4))||header.getUint8(5)!==1)invalid();
  const wide=header.getUint8(4)===2,word=wide?u64:u32;
  const count=header.getUint16(wide?60:48,true),width=header.getUint16(wide?58:46,true);
  if(!count||width!==(wide?64:40))invalid();
  const bytes=await read(file,word(header,wide?40:32),width*count);
  const sections=Array.from({length:count},(_,i)=>{
    const off=width*i;
    return {type:u32(bytes,off+4),offset:word(bytes,off+(wide?24:16)),size:word(bytes,off+(wide?32:20)),
      link:u32(bytes,off+(wide?40:24)),entry:word(bytes,off+(wide?56:36))};
  });
  const build=await moduleIdentity(file,sections);
  const candidates=frames.filter(row=>row.build===build).sort((a,b)=>a.pc-b.pc);
  if(!candidates.length)throw Error('BUILD_ID');
  const found=new Map();
  let reserved=0;
  for(const table of sections.filter(row=>row.type===2||row.type===11).sort((a,b)=>a.type-b.type)){
    const strings=sections[table.link];
    reserved+=table.size;
    if(!strings||strings.type!==3||strings.size+strings.offset>file.size||reserved>256*1024**2||
      table.entry!==(wide?24:16)||table.size%table.entry)invalid();
    const chunk=16384*table.entry;
    for(let i=0;i<table.size;i+=chunk){
      const data=await read(file,table.offset+i,Math.min(chunk,table.size-i));
      for(let at=0;at<data.byteLength;at+=table.entry){
        const type=data.getUint8(at+(wide?4:12))&15;
        if((type!==2&&type!==10)||!data.getUint16(at+(wide?6:14),true))continue;
        let start=word(data,at+(wide?8:4));
        if(header.getUint16(18,true)===40)start-=start%2; // ARM Thumb marker
        const size=word(data,at+(wide?16:8)),name=u32(data,at);
        if(!name||name>=strings.size||!Number.isSafeInteger(start+size))continue;
        for(let n=lowerBound(candidates,start);n<candidates.length&&candidates[n].pc<start+Math.max(1,size);n++){
          if(!found.has(candidates[n]))found.set(candidates[n],{start,strings,name});
        }
      }
    }
  }
  const resolved=new Map();
  for(const [frame,{start,strings,name}] of found){
    const data=await read(file,strings.offset+name,Math.min(1024,strings.size-name));
    const method=new TextDecoder().decode(data.buffer).split('\0')[0].replace(/\p{C}/gu,'').slice(0,220);
    if(method)resolved.set(frame,{...frame,original:frame,method:method+' + 0x'+(frame.pc-start).toString(16)});
  }
  if(!resolved.size)throw Error('NO_MATCH');
  return frames.map(frame=>resolved.get(frame)||frame);
}
