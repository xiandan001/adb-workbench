'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const ttl = 10*60*1000;
const fail = code => {throw Object.assign(Error(code),{code});};

function configuration(editor,root,port,pid) {
  const name='Veylo '+pid;
  if (editor==='code') return JSON.stringify({folders:[{path:root}],launch:{version:'0.2.0',configurations:[
    {name,type:'java',request:'attach',hostName:'127.0.0.1',port},
  ]}},null,2)+'\n';
  if (editor!=='studio')fail('INVALID');
  return [
    '<component name="ProjectRunConfigurationManager">',
    '  <configuration default="false" name="'+name+'" type="Remote" factoryName="Remote JVM Debug">',
    '    <option name="USE_SOCKET_TRANSPORT" value="true" />',
    '    <option name="SERVER_MODE" value="false" />',
    '    <option name="HOST" value="127.0.0.1" />',
    '    <option name="PORT" value="'+port+'" />',
    '    <method v="2" />',
    '  </configuration>',
    '</component>','',
  ].join('\n');
}

// Never edit launch.json or an existing run configuration. Only the exact
// generated file may be removed; user edits or replacement links survive.
async function provision({editor,root,port,pid},directory) {
  const studio=editor==='studio';
  const folder=studio?path.join(root,'.run'):directory;
  let created=false;
  if(studio){
    try { await fs.mkdir(folder);created=true; } catch(error){if(error.code!=='EEXIST')throw error;}
  }
  if(await fs.realpath(folder)!==folder)fail('STALE');
  const file=path.join(folder,'Veylo-'+randomUUID()+(studio?'.run.xml':'.code-workspace'));
  const data=configuration(editor,root,port,pid);
  const handle=await fs.open(file,'wx',0o600);
  try {await handle.writeFile(data);}finally{await handle.close();}
  const original=await fs.lstat(file);
  async function release(){
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.ino!==original.ino||stat.size!==original.size||await fs.realpath(file)!==file)return;
    if(await fs.readFile(file,'utf8')!==data)return;
    await fs.unlink(file);
    if(created)await fs.rmdir(folder).catch(()=>{});
  }
  return {file,open:studio?root:file,release};
}

async function socketTable() {
  if(process.platform!=='win32')return '';
  const file=path.join(process.env.SystemRoot||'C:\\Windows','System32','netstat.exe');
  const result=await require('./device-exec.cjs').run(file,['-ano','-p','tcp'],{timeout:2000,maxBuffer:1024*1024});
  return result.error?'':result.stdout;
}

// Observe the server side only, never probe a single-client JDWP endpoint.
// TCP state cannot prove a JDWP handshake or identify the IDE.
function connectionState(table,port) {
  const endpoint='127.0.0.1:'+port;
  let listener;
  const clients=new Set();
  for(const line of table.split(/\r?\n/)){
    if(!line.includes(endpoint))continue;
    const [protocol,local,remote,state,pid]=line.trim().split(/\s+/);
    if(protocol!=='TCP'||local!==endpoint||!/^[1-9]\d*$/.test(pid))continue;
    if(state==='LISTENING')listener=pid;
    if(state==='ESTABLISHED'&&/^127\.0\.0\.1:\d+$/.test(remote))clients.add(pid);
  }
  if(!listener)return 'unknown';
  return clients.has(listener)?'connected':'waiting';
}

function createDebugSessions({resolve,adb,directory,approve,start,now=Date.now,interval=setInterval,readSockets=socketTable}) {
  let session,opening,closing,timer,disposed=false;
  const current = () => {
    if(!session?.ready)return null;
    const {pid,port,deviceId,packageName,editor,expiresAt,connection}=session;
    return {pid,port,deviceId,packageName,editor,expiresAt,connection};
  };
  function bound(item) {
    return resolve(item.deviceId,{deviceRef:item.ref,requireBinding:true});
  }
  async function invoke(item,args){
    bound(item);
    const result=await adb(['-s',item.deviceId,...args],{deviceRef:item.ref,queue:false,background:session===item,
      timeoutMs:2500,maxBuffer:1024*1024});
    if(!result.ok)fail('ATTACH');
    return result.stdout.trim();
  }
  async function sameProcess(item) {
    const id=await invoke(item,['shell','pidof',item.packageName]);
    return id===item.pid;
  }
  async function ownsPort(item) {
    const list=await invoke(item,['forward','--list']);
    return list.split(/\r?\n/).some(line=>{
      const [serial,local,remote]=line.trim().split(/\s+/);
      return serial===item.deviceId&&local==='tcp:'+item.port&&remote==='jdwp:'+item.pid;
    });
  }
  async function release(item) {
    let failed=false;
    try {
      if(item.port&&await ownsPort(item))await invoke(item,['forward','--remove','tcp:'+item.port]);
    }catch{failed=true;}
    if(item.files)await item.files.release().catch(()=>{});
    if(failed)fail('DETACH');
  }
  async function stop() {
    if(closing)return closing;
    const item=session;
    if(!item)return;
    clearInterval(timer);
    session=null;
    closing=release(item);
    try{await closing;}finally{closing=null;}
  }
  async function monitor() {
    const item=session;
    if(!item?.ready)return;
    if(now()>=item.expiresAt)return stop().catch(()=>{});
    if(item.checking)return;
    item.checking=true;
    try{
      const [alive,owned,table]=await Promise.all([sameProcess(item),ownsPort(item),readSockets().catch(()=>'')]);
      if(item!==session)return;
      bound(item);
      if(!alive||!owned||now()>=item.expiresAt)return await stop();
      const state=connectionState(table,item.port);
      if(state==='connected')item.wasConnected=true;
      item.connection=state==='waiting'&&item.wasConnected?'disconnected':state;
    }catch{if(item===session)await stop().catch(()=>{});}
    finally{item.checking=false;}
  }
  async function attach(input,valid) {
    const {deviceId,packageName,editor,root,executable,ref,check}=input;
    if(check?.installed!==true||!check.debuggable||!/^[1-9]\d{0,9}$/.test(check.pid))fail('NOT_DEBUGGABLE');
    const item={deviceId,packageName,editor,root,ref,pid:check.pid};
    function guard(){if(!valid()||disposed)fail('STALE');bound(item);}
    guard();
    if(!await approve({deviceId,packageName,pid:item.pid,editor,root}))return {cancelled:true};
    guard();
    if(!await sameProcess(item))fail('STALE');
    guard();
    const port=await invoke(item,['forward','tcp:0','jdwp:'+item.pid]);
    if(!/^\d{1,5}$/.test(port)||+port<=1023||+port>65535)fail('ATTACH');
    item.port=+port;
    try {
      guard();
      if(!await ownsPort(item)||!await sameProcess(item))fail('STALE');
      item.files=await provision(item,directory);
      guard();
      await input.verifyFiles();
      guard();
      await start(executable,[item.files.open]);
      guard();
      item.ready=true;
      item.connection='unknown';
      item.expiresAt=now()+ttl;
      session=item;
      timer=interval(monitor,5000);
      timer.unref?.();
      return {started:true,debug:current()};
    } catch(error){
      await release(item);
      throw error;
    }
  }
  return {
    current,stop,
    async attach(input,valid) {
      if(session||opening||closing||disposed)fail('BUSY');
      opening=attach(input,valid);
      try{return await opening;}finally{opening=null;}
    },
    async close(){
      disposed=true;
      if(opening)await opening.catch(()=>{});
      await stop();
    },
  };
}
module.exports={createDebugSessions};
