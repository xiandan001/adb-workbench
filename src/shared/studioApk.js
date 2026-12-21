import { inflateSync } from 'fflate';
import { verifyApk } from './apkIntegrity.js';

const utf8 = new TextDecoder();
const utf16 = new TextDecoder('utf-16le');
function check(value) { if (!value) throw Error('format'); }
const u16 = (view,at) => view.getUint16(at,true);
const u32 = (view,at) => view.getUint32(at,true);
async function segment(file,start,length) {
  check(start>=0 && length>=0 && start+length<=file.size && length<=24*1024*1024);
  return new DataView(await file.slice(start,start+length).arrayBuffer());
}

// Read only the directory, signing block and manifest. Never inflate assets,
// native libraries or classes.dex and never materialize archive paths on disk.
export async function directory(file) {
  const end=await segment(file,Math.max(0,file.size-65557),Math.min(file.size,65557));
  let i=end.byteLength-22;
  while (i>=0 && (u32(end,i)!==0x06054b50 || i+22+u16(end,i+20)!==end.byteLength))i--;
  check(i>=0 && u32(end,i+4)===0 && u16(end,i+8)===u16(end,i+10) && u16(end,i+10)!==65535);
  const count=u16(end,i+10),offset=u32(end,i+16);
  const block=await segment(file,offset,u32(end,i+12));
  const entries=[];
  let pos=0, names=0;
  const index = new Set();
  for(let n=0;n<count;n++){
    check(u32(block,pos)===0x02014b50);
    const length=u16(block,pos+28);
    names+=length;
    check(length && names<8*1024*1024);
    const bytes=new Uint8Array(block.buffer,pos+46,length);
    const flags=u16(block,pos+8);
    const decoded=utf8.decode(bytes);
    const name=!(flags&2048)&&decoded.includes('\ufffd')?new TextDecoder('gbk').decode(bytes):decoded;
    check(!index.has(name) && !name.includes('\0'));
    index.add(name);
    if(!name.endsWith('/'))entries.push({name,size:u32(block,pos+24),packed:u32(block,pos+20),
      crc:u32(block,pos+16),method:u16(block,pos+10),offset:u32(block,pos+42),flags});
    pos+=46+length+u16(block,pos+30)+u16(block,pos+32);
    check(pos<=block.byteLength);
  }
  return {entries,offset,eocd:file.size-end.byteLength+i,size:u32(end,i+12)};
}
const checksums=Uint32Array.from({length:256},(_,index)=>{
  let value=index;
  for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);
  return value;
});
function crc32(bytes){
  let acc=-1;
  for(let i=0;i<bytes.length;i++)acc=(acc>>>8)^checksums[(acc^bytes[i])&255];
  return (acc^-1)>>>0;
}
async function boundedInflate(part,size) {
  // Stop the decoder at the declared length even if the ZIP metadata lies.
  const reader=part.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const bytes=new Uint8Array(size);
  let offset=0;
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      check(value.length<=size-offset);
      bytes.set(value,offset);
      offset+=value.length;
    }
    check(offset===size);
    return bytes;
  } finally { await reader.cancel(); }
}
export async function entryData(file,entry,limit=8*1024*1024) {
  check(entry && !(entry.flags&1) && entry.size<=limit && entry.packed<=limit && [0,8].includes(entry.method));
  const local=await segment(file,entry.offset,30);
  check(u32(local,0)===0x04034b50 && !(u16(local,6)&1) && u16(local,8)===entry.method);
  const start=entry.offset+30+u16(local,26)+u16(local,28);
  check(start+entry.packed<=file.size);
  const part=file.slice(start,start+entry.packed);
  let bytes;
  if(entry.method===0)bytes=new Uint8Array(await part.arrayBuffer());
  else if(entry.packed<=65536)bytes=inflateSync(new Uint8Array(await part.arrayBuffer()),{out:new Uint8Array(entry.size+1)});
  else bytes=await boundedInflate(part,entry.size);
  check(bytes.length===entry.size && crc32(bytes)===entry.crc);
  return new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
}
function strings(view,start,end) {
  const count=u32(view,start+8),is8=!!(u32(view,start+16)&256);
  const entries=start+u16(view,start+2),data=start+u32(view,start+20);
  check(count<=120000 && entries+4*count<=data && data<=end);
  const cache=new Map();
  let budget=8*1024*1024;
  return id=>{
    if(id===0xffffffff)return '';
    check(id<count);
    if(cache.has(id))return cache.get(id);
    let i=data+u32(view,entries+id*4);
    const len8=()=>{const b=view.getUint8(i++);return b&128?(b&127)*256+view.getUint8(i++):b;};
    let length;
    if(is8){len8();length=len8();}
    else{
      length=u16(view,i);i+=2;
      if(length&32768){length=(length&32767)*65536+u16(view,i);i+=2;}
      length*=2;
    }
    budget-=length;
    check(i+length<=end && budget>=0);
    const value=(is8?utf8:utf16).decode(new Uint8Array(view.buffer,view.byteOffset+i,length));
    cache.set(id,value);
    return value;
  };
}
export function parseManifest(view) {
  check(u16(view,0)===3 && u32(view,4)<=view.byteLength);
  const info={permissions:[],components:[]},lines=[],stack=[];
  let at=u16(view,2),str,budget=6*1024*1024;
  const push=line=>{budget-=line.length;check(budget>=0);lines.push(line);};
  while(at<u32(view,4)){
    const type=u16(view,at),size=u32(view,at+4);
    check(size>=8 && size<=view.byteLength-at && stack.length<=64);
    if(type===1)str=strings(view,at,at+size);
    if(type===0x0102){
      const tag=str(u32(view,at+20)),attrs=Object.create(null);
      const start=at+16+u16(view,at+24),width=u16(view,at+26),count=u16(view,at+28);
      check(width>=20 && count<=512 && start+count*width<=at+size && tag.length<=256);
      const display=[];
      for(let i=0;i<count;i++){
        const base=start+i*width;
        const key=str(u32(view,base+4)),raw=u32(view,base+8);
        const kind=view.getUint8(base+15),value=u32(view,base+16);
        attrs[key]=raw!==0xffffffff ? str(raw) : kind===3 ? str(value) : kind===18 ? String(!!value) :
          kind===1?'@0x'+value.toString(16):String(value);
        check(attrs[key].length<=65536 && key.length<512 && key.length+attrs[key].length<=budget);
        display.push((u32(view,base)===0xffffffff?'':'android:')+key+'='+JSON.stringify(attrs[key]));
      }
      push('  '.repeat(stack.length)+'<'+[tag,...display].join(' ')+'>');
      stack.push(tag);
      if(tag==='manifest')Object.assign(info,{packageName:attrs.package,versionName:attrs.versionName,versionCode:attrs.versionCode});
      if(tag==='uses-sdk')Object.assign(info,{min:attrs.minSdkVersion,target:attrs.targetSdkVersion});
      if(/^uses-permission(?:-sdk-\d+)?$/.test(tag)&&attrs.name)info.permissions.push(attrs.name);
      if(['activity','activity-alias','receiver','service','provider'].includes(tag)&&attrs.name)info.components.push({
        kind:tag,name:attrs.name,exported:attrs.exported,permission:attrs.permission,
      });
      if(tag==='application')Object.assign(info,{debuggable:attrs.debuggable,cleartext:attrs.usesCleartextTraffic,backup:attrs.allowBackup});
    }
    if(type===0x0103){
      check(stack.length && stack.at(-1)===str(u32(view,at+20)));
      const tag=stack.pop();
      push('  '.repeat(stack.length)+'</'+tag+'>');
    }
    at+=size;
  }
  check(info.packageName && !stack.length);
  return {...info,xml:lines.join('\n')};
}

export async function analyzeApk(file,onProgress) {
  const metadata=await directory(file);
  const {entries}=metadata;
  const manifest=parseManifest(await entryData(file,entries.find(item=>item.name==='AndroidManifest.xml')));
  const abis=new Set(),groups={dex:0,lib:0,res:0,assets:0,other:0};
  for(const item of entries){
    const abi=/^lib\/([\w-]+)\/.+\.so$/.exec(item.name)?.[1];
    if(abi)abis.add(abi);
    item.group=abi?'lib':/\.dex$/i.test(item.name)?'dex':item.name.startsWith('assets/')?'assets':
      /^(?:res\/|resources\.arsc)/.test(item.name)?'res':'other';
    groups[item.group]+=item.packed;
  }
  const v1=entries.some(item=>/^META-INF\/[^/]+\.(?:RSA|DSA|EC)$/i.test(item.name));
  const {signatures,...integrity}=await verifyApk(file,metadata,v1,onProgress);
  return {...manifest,signatures,integrity,v1,groups,abis:[...abis],size:file.size,entries:entries.sort((a,b)=>b.packed-a.packed)};
}
export function apkDiff(before,after) {
  const old=new Map(before.entries.map(entry=>[entry.name,entry]));
  const changes=[];
  for(const entry of after.entries){
    const prior=old.get(entry.name);
    old.delete(entry.name);
    if(!prior || prior.crc!==entry.crc || prior.size!==entry.size || prior.packed!==entry.packed)changes.push({
      ...entry,change:prior?'changed':'added',delta:entry.packed-(prior?.packed||0),
    });
  }
  for(const entry of old.values())changes.push({...entry,change:'removed',delta:-entry.packed});
  return changes.sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
}
