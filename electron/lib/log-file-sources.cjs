'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createBoundedLines } = require('./log-bounded-lines.cjs');
const { zipMembers, unzipStream } = require('./log-file-zip.cjs');

async function stamp(file) {
  const stat = await fs.promises.lstat(file, { bigint:true });
  if(!stat.isFile() || stat.isSymbolicLink()) throw Error('LOG_FILE_NOT_REGULAR');
  return { bytes:Number(stat.size), identity:[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':') };
}
async function verify(source) {
  if(source.parts){for(const item of source.parts)await verify(item);return;}
  if ((await stamp(source.file)).identity !== source.identity) throw Error('LOG_FILE_CHANGED');
  if ((await fs.promises.realpath(source.file)) !== source.canonical) throw Error('LOG_FILE_CHANGED');
}
function kind(file) {
  return /\.(?:pftrace|perfetto-trace|perfetto|trace)(?:\.gz)?$/i.test(file) ? 'trace' :
    /\.(?:mp4|webm|m4v|mov)$/i.test(file) ? 'video' : 'log';
}
async function planFiles(paths) {
  const sources=[];
  for (const file of paths) {
    const {bytes,identity}=await stamp(file);
    const canonical=await fs.promises.realpath(file);
    const info={file,name:path.basename(file),canonical,bytes,identity,kind:kind(file)};
    if (/\.zip$/i.test(file)) {
      for(const member of await zipMembers(file,bytes)) sources.push({...info,name:info.name+' › '+member.name,member,bytes:member.size});
    } else sources.push(info);
    if (sources.length>256) throw Error('LOG_SOURCE_LIMIT');
  }
  return sources.map((source,i)=>({...source,id:'s'+i}));
}
function encodingOf(bytes) {
  if (bytes[0]===255 && bytes[1]===254)return 'utf-16le';
  if (bytes[0]===254 && bytes[1]===255)return 'utf-16be';
  const sample=bytes.subarray(0,32768);
  if(sample.indexOf(0)!==-1) {
    let even=0,odd=0;
    for(let i=0;i<sample.length;i++) if(sample[i]===0) {if (i%2) odd++; else even++;}
    if (odd>sample.length/8 && even*3<odd)return 'utf-16le';
    if (even>sample.length/8 && odd*3<even)return 'utf-16be';
  }
  try { new TextDecoder('utf8',{fatal:true}).decode(sample,{stream:true}); return 'utf-8'; }
  catch { return 'gb18030'; }
}
async function* archiveData(parts,signal) {
  for(const item of parts)yield* fs.createReadStream(item.file,{highWaterMark:64*1024,signal});
}
async function scan(source, {signal,maxLineBytes,visit,progress,start=0,lineBase=0}) {
  await verify(source);
  const stream=source.parts ? archiveData(source.parts,signal) : source.member ? unzipStream(source.file,source.member,signal) :
    fs.createReadStream(source.file,{highWaterMark:64*1024,signal,start});
  let readBytes=0, decoder;
  const parser=createBoundedLines((raw,n,offset)=>visit(raw,n+lineBase,offset+start),maxLineBytes);
  for await(const chunk of stream) {
    if (signal?.aborted) throw Object.assign(Error('LOG_IMPORT_CANCELLED'),{name:'AbortError'});
    if (!readBytes) {
      source.encoding ||= encodingOf(chunk);
      if (source.encoding!=='utf-8')decoder=new TextDecoder(source.encoding);
    }
    readBytes+=chunk.length;
    parser.push(decoder ? decoder.decode(chunk,{stream:true}) : chunk);
    progress?.(readBytes,parser.stats());
  }
  if (decoder)parser.push(decoder.decode());
  parser.end();
  await verify(source);
  if (readBytes!==source.bytes-start) throw Error('LOG_FILE_CHANGED');
  return parser.stats();
}
const allowed=/(?:\.(?:log(?:\.\d+)?|txt|jsonl|trace|trace\.gz|pftrace|perfetto(?:-trace)?(?:\.gz)?|zip|mp4|webm|m4v|mov|dmesg)|^(?:kernel|kmsg|dmesg|logcat|uart|tombstone_\d+|anr_[\w.-]+))$/i;
async function collectFiles(roots) {
  if(!Array.isArray(roots) || !roots.length || roots.length>64)throw Error('LOG_SOURCE_LIMIT');
  const files=new Set();
  let seen=0;
  async function visit(input,level) {
    if (++seen>12000 || level>8) throw Error('LOG_SOURCE_LIMIT');
    if(typeof input!=='string' || !path.isAbsolute(input) || /^[\\/]{2}|[\x00-\x1f]/.test(input) ||
        /:/.test(input.slice(2)) || input===path.parse(input).root) throw Error('LOG_FILE_NOT_REGULAR');
    const stat=await fs.promises.lstat(input);
    if (stat.isSymbolicLink() || path.relative(path.resolve(input),await fs.promises.realpath(input))) {
      if (level) return;
      throw Error('LOG_FILE_NOT_REGULAR');
    }
    if (stat.isDirectory()) {
      const items=await fs.promises.readdir(input,{withFileTypes:true});
      for (const item of items) {
        if (item.name.startsWith('.') || item.isSymbolicLink() || !item.isDirectory() && !allowed.test(item.name)) continue;
        await visit(path.join(input,item.name),level+1);
      }
    } else if (stat.isFile() && (allowed.test(path.basename(input)) || !level && /\.json$/i.test(input))) {
      files.add(input);
      if(files.size>128)throw Error('LOG_SOURCE_LIMIT');
    } else if (!level) throw Error('LOG_FILE_NOT_REGULAR');
  }
  for(const input of roots)await visit(input,0);
  if(!files.size)throw Error('LOG_FILE_NOT_REGULAR');
  return [...files];
}
module.exports={stamp,verify,planFiles,kind,scan,collectFiles};
