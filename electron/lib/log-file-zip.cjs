'use strict';
const fs = require('node:fs');
const zlib = require('node:zlib');
const { Readable } = require('node:stream');

const limit = 2 * 1024 ** 3;
const fault = () => Error('LOG_ZIP_INVALID');
async function block(file, offset, bytes) {
  if (offset < 0) throw fault();
  const data = Buffer.alloc(bytes);
  if ((await file.read(data,0,bytes,offset)).bytesRead !== bytes) throw fault();
  return data;
}
// Read just the bounded central directory. Never extract files, execute a
// bundled command, follow paths, or inflate attachments unrelated to logs.
async function zipMembers(filename, length) {
  const fd = await fs.promises.open(filename,'r');
  try {
    const count = Math.min(length,65557);
    const tail = await block(fd, length - count,count);
    const at = tail.lastIndexOf(Buffer.from([80,75,5,6]));
    if (at<0 || at+22>tail.length || tail.readUInt16LE(at+4) || tail.readUInt16LE(at+6) ||
        at+22+tail.readUInt16LE(at+20)!==tail.length) throw fault();
    const items=tail.readUInt16LE(at+10), bytes=tail.readUInt32LE(at+12), base=tail.readUInt32LE(at+16);
    if (!items || items>20000 || bytes>12*1024*1024 || bytes+base>length-count+at) throw fault();
    const toc = await block(fd,base,bytes);
    const out=[], names=new Set();
    let pos=0,total=0;
    for(let i=0;i<items;i++) {
      if(pos+46>toc.length || toc.readUInt32LE(pos)!==0x02014b50) throw fault();
      const flags=toc.readUInt16LE(pos+8), method=toc.readUInt16LE(pos+10);
      const crc=toc.readUInt32LE(pos+16), compressed=toc.readUInt32LE(pos+20), size=toc.readUInt32LE(pos+24);
      const nameLength=toc.readUInt16LE(pos+28), offset=toc.readUInt32LE(pos+42);
      const name=toc.toString('utf8',pos+46,pos+46+nameLength);
      pos += 46+nameLength+toc.readUInt16LE(pos+30)+toc.readUInt16LE(pos+32);
      if (pos > toc.length || !name || name.length>1024 || /^[\\/]|[\\:\x00-\x1f]|(?:^|\/)\.\.(?:\/|$)/.test(name)) throw fault();
      if (!size || !/(?:^|\/)(?:bugreport[^/]*\.txt|(?:logcat|dmesg|traces?|anr_|tombstone_|kernel|dumpstate)[^/]*|[^/]+\.log)$/i.test(name)
          || /\.(?:gz|zip|proto|protobuf|pb|bin|png|jpg|mp4|html)$/i.test(name)) continue;
      total+=size;
      if (total>limit || out.length>=256 || !compressed || size > compressed*500 || flags&1 ||
          ![0,8].includes(method) || names.has(name)) throw fault();
      names.add(name);
      const local=await block(fd,offset,30);
      const start=offset+30+local.readUInt16LE(26)+local.readUInt16LE(28);
      if(local.readUInt32LE(0)!==0x04034b50 || local.readUInt16LE(8)!==method || start+compressed>base ||
        local.readUInt16LE(26)!==nameLength || (await block(fd,offset+30,nameLength)).toString('utf8')!==name) throw fault();
      out.push({name, start, compressed, size, crc, method});
    }
    if(!out.length) throw fault();
    return out;
  } finally { await fd.close(); }
}
async function* unzipStream(filename,member,signal) {
  const stream=fs.createReadStream(filename,{start:member.start,end:member.start+member.compressed-1,signal});
  const input=member.method===0?stream:Readable.compose(stream,zlib.createInflateRaw());
  let length=0,crc=0;
  try {
    for await(const part of input) {
      length+=part.length;
      if (length>member.size) throw fault();
      crc=zlib.crc32(part,crc);
      yield part;
    }
    if(length!==member.size || crc!==member.crc)throw fault();
  } finally { stream.destroy(); }
}
module.exports={zipMembers,unzipStream};
