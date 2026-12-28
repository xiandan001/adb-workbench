'use strict';
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { verify } = require('./log-file-sources.cjs');

const scheme='veylo-log-media';
function registerMediaScheme({ protocol, app }) {
  if (!protocol?.registerSchemesAsPrivileged || app?.isReady?.()) return;
  protocol.registerSchemesAsPrivileged([{scheme,privileges:{standard:true,secure:true,stream:true}}]);
}
function createMediaAccess({ current, main, session }) {
  const grants=new Map();
  const streams=new Set();
  let serving=false;
  const clear=()=>{
    grants.clear();
    for(const stream of streams)stream.destroy();
    streams.clear();
  };
  async function serve(request) {
    try {
      const grant=grants.get(request.url);
      if(!grant || !['GET','HEAD'].includes(request.method))return new Response(null,{status:404});
      const {source,owner}=grant;
      await verify(source);
      if(!current(owner,source) || grants.get(request.url)!==grant)return new Response(null,{status:404});
      const bytes=source.bytes,range=request.headers.get('range');
      const pair=range && /^bytes=(\d*)-(\d*)$/.exec(range);
      const first=pair?.[1]?Number(pair[1]):pair?.[2]?Math.max(0,bytes-Number(pair[2])):0;
      const end=pair?.[1]&&pair[2]?Math.min(bytes-1,Number(pair[2])):bytes-1;
      if ((range&&!pair)|| first>end || !Number.isSafeInteger(first) || !Number.isSafeInteger(end))
        return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+bytes}});
      const type=path.extname(source.file).toLowerCase();
      const headers={ 'Content-Type':type==='.webm'?'video/webm':type==='.mov'?'video/quicktime':'video/mp4',
        'Content-Length':String(end-first+1),'Accept-Ranges':'bytes','Cache-Control':'no-store',
        ...(range?{'Content-Range':'bytes '+first+'-'+end+'/'+bytes}:{}) };
      const stream=request.method==='HEAD'?null:fs.createReadStream(source.file,{start:first,end});
      if(stream) { streams.add(stream);stream.once('close',()=>streams.delete(stream)); }
      return new Response(stream && Readable.toWeb(stream), {status:range?206:200,headers});
    }catch{return new Response(null,{status:404});}
  }
  async function open(owner,source,offsetMs) {
    if(!source || !['video','trace'].includes(source.kind) || !current(owner,source))return {ok:false};
    await verify(source);
    if(!current(owner,source))return {ok:false};
    if(source.kind==='trace') {
      const window=main();
      if (!Number.isFinite(offsetMs) || offsetMs<0 || offsetMs>7*86400000 || !window || window.isDestroyed())return {ok:false};
      const dropToken=require('./workbench-drop.cjs').grantLogTrace(window.webContents,source.file);
      window.webContents.send('logSources:trace',{dropToken,offsetMs});
      if(window.isMinimized?.())window.restore();
      window.show();window.focus();
      return {ok:true,positioned:true};
    }
    if(!serving) { session().protocol.handle(scheme,serve);serving=true; }
    for(const [url,grant] of grants)if(grant.source===source && grant.owner===owner)return {ok:true,url};
    const url=scheme+'://play/'+randomUUID();
    grants.set(url,{owner,source});
    return {ok:true,url};
  }
  return {open,clear};
}
module.exports={registerMediaScheme,createMediaAccess};
