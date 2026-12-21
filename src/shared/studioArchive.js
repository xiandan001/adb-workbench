import { directory, entryData } from './studioApk.js';

const MiB=1024*1024;
const types={apk:'application/vnd.android.package-archive',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
const kind=entry=>entry.name.split('.').at(-1).toLowerCase();
function limit(entry){return (kind(entry)==='apk'?96:12)*MiB;}

export function classifyEntry(entry) {
  if(!Object.hasOwn(types,kind(entry)) || !entry.name.includes('.'))return 'other';
  if(entry.flags&1 || ![0,8].includes(entry.method))return 'unsupported';
  if(/(^|[/\\])\.\.([/\\]|$)|^[/\\]|[:\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(entry.name) ||
      !entry.packed || !entry.size || entry.size>limit(entry) || entry.packed>limit(entry) || entry.size/entry.packed>100)return 'blocked';
  return kind(entry)==='apk'?'apk':'vision';
}

// Parse only image headers before Chromium sees the bytes. A tiny compressed
// PNG can otherwise expand to hundreds of megapixels during decode.
function imageAllowed(data,extension){
  const tag=(at,count)=>String.fromCharCode(...new Uint8Array(data.buffer,data.byteOffset+at,count));
  const size=(w,h)=>w>0 && h>0 && w<=16384 && h<=16384 && w*h<=32000000;
  if(extension==='png'){
    return data.getUint32(0)===0x89504e47 && data.getUint32(4)===0x0d0a1a0a && tag(12,4)==='IHDR' &&
      size(data.getUint32(16),data.getUint32(20));
  }
  if(extension==='webp'){
    if(tag(0,4)!=='RIFF'||tag(8,4)!=='WEBP')return false;
    const type=tag(12,4);
    if(type==='VP8 ')return size(data.getUint16(26,true)&16383,data.getUint16(28,true)&16383);
    if(type==='VP8L'){
      const dims=data.getUint32(21,true);
      return size((dims&16383)+1,((dims>>>14)&16383)+1);
    }
    if(type==='VP8X'){
      const width=data.getUint32(24,true)&0xffffff;
      const height=data.getUint32(26,true)>>>8;
      return !(data.getUint8(20)&2)&&size(width+1,height+1);
    }
    return false;
  }
  if(data.getUint16(0)!==0xffd8)return false;
  let pos=2;
  while(pos+9<data.byteLength && pos<MiB){
    if(data.getUint8(pos++)!==255)return false;
    const mark=data.getUint8(pos++),length=data.getUint16(pos);
    if([0xc0,0xc1,0xc2].includes(mark))return size(data.getUint16(pos+5),data.getUint16(pos+3));
    if(length<2||mark===0xda)return false;
    pos+=length;
  }
  return false;
}

export function previewPayload(name,category,data){
  const entry={name};
  if(data.byteLength>limit(entry))throw Error();
  if(category==='vision'&&!imageAllowed(data,kind(entry)))throw Error();
  if(category==='apk'&&data.getUint32(0)!==0x504b0304)throw Error();
  const payload=new File([data],name.split(/[/\\]/).at(-1),{type:types[kind(entry)]});
  return {category,payload};
}
export function archiveIndex(items){
  return {
    search(query='',start=0){
      const term=query.toLowerCase();
      const list=term?items.filter(item=>item.name.toLowerCase().includes(term)):items;
      return {start,matched:list.length,total:items.length,items:list.slice(start,start+50)};
    },
  };
}
export async function openArchive(file){
  if(/\.gz$/i.test(file.name||'')&&!/\.tar\.gz$/i.test(file.name)){
    const name=file.name.slice(0,-3),fileInfo={name,size:file.size,packed:file.size,method:8};
    const category=classifyEntry(fileInfo);
    return {...archiveIndex([{id:0,name,category}]),async read(id){
      if(id!==0||!['vision','apk'].includes(category))throw Error();
      const stream=file.stream().pipeThrough(new DecompressionStream('gzip'));
      const parts=[];
      let size=0;
      for await(const part of stream){
        size+=part.length;
        if(size>limit(fileInfo)||size>file.size*100)throw Error();
        parts.push(part);
      }
      return previewPayload(name,category,new DataView(await new Blob(parts).arrayBuffer()));
    }};
  }
  const {entries}=await directory(file);
  const items=entries.map((entry,id)=>({id,name:entry.name,size:entry.size,category:classifyEntry(entry)}));
  return {
    ...archiveIndex(items),
    async read(id){
      const entry=entries[id];
      if(!entry || !['apk','vision'].includes(items[id].category))throw Error();
      const data=await entryData(file,entry,limit(entry));
      return previewPayload(entry.name,items[id].category,data);
    },
  };
}
