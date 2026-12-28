'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {scan,stamp,verify}=require('./log-file-sources.cjs');
const {entry}=require('./log-file-reader.cjs');
const pageSize=50;
const lower=value=>String(value||'').toLowerCase();

async function archives(root) {
  const files=[];
  let partial=false;
  for(const dir of await fs.promises.readdir(root,{withFileTypes:true})) {
    if(!dir.isDirectory()||dir.isSymbolicLink()||!/^[a-f0-9-]{36}$/i.test(dir.name))continue;
    const base=path.join(root,dir.name);
    try {
      if(path.relative(await fs.promises.realpath(base),base))throw Error('archive');
      const meta=path.join(base,'manifest.json');
      if((await stamp(meta)).bytes>16384)throw Error('archive');
      const data=JSON.parse(await fs.promises.readFile(meta,'utf8'));
      if(data.archiveId!==dir.name || !Number.isSafeInteger(data.segments) || data.segments<1 || data.segments>20000)throw Error('archive');
      if(data.partial || data.status!=='stopped')partial=true;
      const parts=[];
      let bytes=0;
      for(let i=1;i<=data.segments;i++) {
        const file=path.join(base,'part-'+String(i).padStart(5,'0')+'.log');
        const info=await stamp(file);
        const canonical=await fs.promises.realpath(file);
        if(path.relative(canonical,file))throw Error('archive');
        parts.push({file,canonical,...info});bytes+=info.bytes;
      }
      if(bytes!==data.bytes)throw Error('archive');
      files.push({parts,bytes,id:dir.name,kind:'log',name:dir.name.slice(0,8)+' · '+String(data.completedAt||'').slice(0,19)});
    } catch {partial=true;}
  }
  return {files,partial};
}
function trimmed(row,detail) {
  const limit=detail?32768:1024;
  if(row.raw.length<=limit)return row;
  return {...row,raw:row.raw.slice(0,limit)+'…',message:row.message.slice(0,limit)+'…',limited:true};
}
async function search({query,root,sources,requestId},progress=()=>{}) {
  const {files,partial:missing}=root?await archives(root):{files:sources};
  const selected=files.filter(file=>file.kind==='log' && (!query.fileId || file.id===query.fileId));
  if(query.fileId&&!selected.length)throw Error('LOG_SOURCE_CHANGED');
  const needle=lower(query.needle),pkg=lower(query.pkg),tag=lower(query.tag);
  const from=query.from?Date.parse(query.from):-Infinity,to=query.to?Date.parse(query.to)+999:Infinity;
  if(!(to>=from))throw Error('LOG_RANGE');
  const rows=[],line=query.line||0,page=query.page||0,radius=Math.min(query.radius||0,20),focus=Boolean(radius && line);
  const totalBytes=selected.reduce((sum,file)=>sum+file.bytes,0);
  let partial=!!missing,total=0,read=0,last=0;
  for(const source of selected) {
    const wanted=Math.max(1,line-radius);
    // Jump to the nearest sparse byte boundary; the worker never needs to
    // expand a large file into a giant JS array to open one line.
    const anchor=line?source.index?.findLast(item=>item.line<=wanted):null;
    let oversized=false;
    const atTarget={};
    try{
      const stats=await scan(source,{
        start:anchor?.offset||0,lineBase:(anchor?.line||1)-1,
        visit(raw,n){
          if(line && n>line+radius)throw atTarget;
          if(line && n<wanted)return;
          if(!focus&&needle&&!raw.toLowerCase().includes(needle))return;
          if(!focus&&!pkg&&!tag&&!query.from&&!query.to && total>=pageSize*(page+1)){total++;return;}
          const row=entry(raw,n,source,requestId);
          if(!focus){
            if(pkg&&!lower(row.pkg||row.processName).includes(pkg) || tag&&!lower(row.tag).includes(tag))return;
            if(query.from || query.to) {
              if(!Number.isFinite(row.ts)){partial=true;return;}
              if (row.ts<from || row.ts>to)return;
            }
          }
          if(total>=page*pageSize && rows.length<pageSize) {
            const out=trimmed(row,focus);
            if(out.limited)oversized=true;
            rows.push(out);
          }
          total++;
        },
        progress(bytes,stats){
          if(stats.omittedLines)partial=true;
          const time=Date.now();
          if(time-last<160)return;
          last=time;
          progress({percent:Math.floor(100*(read+bytes)/Math.max(1,totalBytes))});
        }
      });
      if(stats.omittedLines)partial=true;
    }catch(error){
      if(error!==atTarget)throw error;
      await verify(source);
    }
    if(oversized)partial=true;
    read+=source.bytes;
  }
  return {ok:true,total,rows,partial,page,more:total>(page+1)*pageSize};
}
module.exports={search,archives};
