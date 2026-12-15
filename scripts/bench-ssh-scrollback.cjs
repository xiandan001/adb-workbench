'use strict';
// Isolated memory comparison. The entire renderer runs as shipped; only the
// bridge is synthetic. No network, no system clipboard, no SSH credentials.
if (!process.versions.electron) {
  const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
  const root=fs.realpathSync(require('node:os').tmpdir()), target=fs.realpathSync(path.resolve(process.argv[2]||'dist'));
  const runs=Number(process.argv[3]||3);
  const natural=process.argv.includes('--natural');
  assert.ok(Number.isInteger(runs) && runs>0 && runs<=9);
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(Path|PATHEXT|SystemRoot|WINDIR|SystemDrive|ComSpec|PROCESSOR_ARCHITECTURE|ProgramFiles(?:\(x86\))?|ProgramData|TEMP|TMP)$/i.test(key)));
  const samples=[];
  for(let n=0;n<runs;n++) {
    const profile=fs.mkdtempSync(path.join(root,'ssh-memory-qa-'));
    const result=cp.spawnSync(require('electron'),[__filename,target,profile,...(natural?['--natural']:[])],{windowsHide:true,env,timeout:70000,encoding:'utf8'});
    if (result.status!=null && path.dirname(profile)===root && path.basename(profile).startsWith('ssh-memory-qa-') && fs.realpathSync(profile)===profile) {
      try {fs.rmSync(profile,{recursive:true,force:true});} catch(error) {if (!['EPERM','EBUSY'].includes(error.code)) throw error;}
    }
    if(result.status!==0){console.error(result.stderr||result.stdout||result.error);process.exit(1);}
    const sample=JSON.parse(result.stdout.trim().split('\n').at(-1));
    samples.push(sample); console.log(JSON.stringify({n:n+1,...sample}));
  }
  const median=rows=>[...rows].sort((a,b)=>a-b)[Math.floor(rows.length/2)];
  const medians={};
  for(const point of ['empty','painted','full','postSearch','postCopy','returned']) {
    medians[point]={};
    for(const k of ['rss','private','heap']) {
      medians[point][k]=median(samples.map(row=>row[point][k]));
      medians[point][k+'Delta']=median(samples.map(row=>+(row[point][k]-row.empty[k]).toFixed(2)));
    }
  }
  console.log(JSON.stringify({target,runs,natural,medians,paintMs:median(samples.map(row=>row.paintMs)),searchMs:median(samples.map(row=>row.searchMs)),copyMs:median(samples.map(row=>row.copyMs)),scrollMs:median(samples.map(row=>row.scrollMs))}));
} else if(process.type==='renderer')mockPreload();
else run().catch(error=>{console.error(error.stack||error);require('electron').app.exit(1);});
function mockPreload() {
  const {contextBridge}=require('electron');

  const ok=async()=>({ok:true,success:true});
  const stats={reads:0,lists:0,bytes:0,wire:0,history:0,subscribe:0,snapshots:0,writes:0,saves:0,connects:0};
  const lines=Array.from({length:50000},(_,i)=>'['+String(i+1).padStart(5,'0')+'] '+(i%50===0?'WARN':'INFO')+'  IO service response '+String(i%300)+' ms\r\n').join('');
  const content=new TextEncoder().encode(lines);
  const ptys=new Set(); let enabled=false;
  const sessions=['开发主机','测试环境','构建机'].map((name,i)=>({id:'s'+i,name,profileId:'p'+i,host:'dev'+i+'.example.test',username:'qa',port:22,status:'connected',
    terminals:[0,1].map(k=>({id:'t'+i+k,title:'终端 '+(k+1),status:'ready',startOffset:0,endOffset:0,rxBytes:0,txBytes:0,queuedBytes:0,shellIntegration:{status:'disabled',phase:'unknown'}}))}));
  const profiles=sessions.map(s=>({id:s.profileId,name:s.name,host:s.host,port:s.port,username:s.username,hasSavedCredential:true}));
  const snapshot=()=>({success:true,revision:1,sessions,profiles,fileRevisions:{},historyRevisions:{},transfers:[
    {id:'transfer1',sessionId:'s0',direction:'download',source:'/workspace/logs',target:'D:/downloads',status:'running',total:33554432,bytes:16777216,speed:262144,totalFiles:8,completedFiles:4},
    {id:'transfer2',sessionId:'s1',direction:'upload',source:'fixture.conf',target:'/etc',status:'failed',error:'权限不足，请选择可写目录。',canClear:true}
  ]});
  localStorage.setItem('lastAppVersion','5.0.16');
  localStorage.setItem('autoUpdateEnabled','false');
  localStorage.setItem('currentTheme',process.argv.includes('--light')?'default':'graphite');
  localStorage.setItem('adb-workbench.ui-motion.v1',JSON.stringify({version:1,reducedMotion:true,startupAnimation:false}));
  contextBridge.exposeInMainWorld('qaSSH',{stats:()=>({...stats,expected:content.length,listeners:ptys.size}),feed(){enabled=true;sessions[0].terminals[0].endOffset=content.length;for(const callback of ptys)callback([{sessionId:'s0',terminalId:'t00'}]);}});
  contextBridge.exposeInMainWorld('electronAPI',{
    initialLanguage:'zh-CN',getVersion:async()=>'5.0.16',checkChangelog:async()=>({needsShow:false}),vipGetStatus:async()=>({activated:true,scope:'vip'}),
    getDevices:async()=>[],sshSnapshot:async()=>{stats.snapshots++;return snapshot();},sshSubscribe:async()=>{stats.subscribe++;return snapshot();},
    onSshChanged:()=>()=>{},onSshTerminalOutput:f=>{ptys.add(f);return()=>ptys.delete(f);},
    sshTerminalFocus:ok,sshTerminalResize:ok,sshSetDrafts:ok,sshCloseDocument:ok,sshHistoryList:async()=>{stats.history++;return {success:true,entries:[],persistent:true,paused:false};},
    sshTerminalRead:async({sessionId,terminalId,offset,binary})=>{
      const endOffset=enabled&&terminalId==='t00'?content.length:0;
      const nextOffset=Math.min(offset+65536,endOffset),bytes=content.slice(offset,nextOffset);
      stats.reads++;stats.bytes+=bytes.length;stats.wire+=binary?bytes.length:bytes.length*2;
      const payload=binary?{bytes}:{hex:Buffer.from(bytes).toString('hex')};
      return {success:true,sessionId,terminalId,startOffset:0,endOffset,nextOffset,...payload,shellMarkers:[],shellIntegration:{status:'disabled',phase:'unknown'}};
    },
    sshConnect:async()=>{stats.connects++;throw Error('Unexpected connect');},sshTerminalWrite:async()=>{stats.writes++;throw Error('Unexpected input');},
    sshList:async({sessionId,path})=>{stats.lists++;return {success:true,sessionId,path:path||'/workspace',
      entries:['build','cache','config','logs','scripts','src','README.md','application.conf','setup.sh','trace.log'].map((name,i)=>({name,type:i<6?'directory':'file',size:i<6?0:5248,mtime:1700000000}))};},
    sshOpenDocument:async({sessionId,path})=>({success:true,sessionId,path,documentId:'doc:'+path,kind:'text',revision:'r1',size:2000,text:Array.from({length:200},(_,i)=>'option_'+i+' = true').join('\n')}),
    sshSaveDocument:async()=>{stats.saves++;return {success:true,revision:'r2'};},
    loadConnectionHistory:async()=>({success:true,data:[]}),loadTerminalHistory:async()=>[],loadAllSettings:async()=>({success:true,data:{settings:{}}}),
    taskState:async()=>({ok:true,activeTasks:[],history:[]}),taskScriptsList:async()=>({ok:true,scripts:[]}),workbenchActivityList:async()=>({ok:true,items:[]}),
    deviceGuardState:async()=>({ok:true,activeGuards:[]}),recordingSessionsList:async()=>({success:true,sessions:[]}),aiWorkspaceSources:async()=>({ok:true,checks:[],sources:[],entitled:false}),
    aiWorkspaceHistoryList:async()=>({ok:true,items:[]}),aiWorkspaceCasebookList:async()=>({ok:true,items:[]}),aiHandoffList:async()=>({ok:true,basket:{revision:0,items:[]}}),
    ...Object.fromEntries(['saveCustomThemes','configureAutoUpdates','saveScreenshotPath','saveScreenRecordPath','saveInspectionPath','savePerformancePath','saveTaskCenterPath','saveQualityCenterPath','savePushRemotePathHistory'].map(n=>[n,ok]))
  });
}
async function run() {
  const {app,BrowserWindow}=require('electron'), path=require('node:path'), assert=require('node:assert/strict');
  const [target,profile]=process.argv.slice(2);
  app.setPath('userData',profile);
  const natural=process.argv.includes('--natural');
  if(!natural) app.commandLine.appendSwitch('js-flags','--expose-gc');
  app.commandLine.appendSwitch('enable-precise-memory-info');
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  await app.whenReady();
  const win=new BrowserWindow({show:false,width:1440,height:900,useContentSize:true,
    webPreferences:{preload:__filename,sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false,partition:'ssh-ui-only'}});
  const wc=win.webContents;
  let network=0;
  wc.session.webRequest.onBeforeRequest((d,done)=>{const local=['file:','about:','data:','blob:'].includes(new URL(d.url).protocol);if(!local)network++;done({cancel:!local});});
  wc.setWindowOpenHandler(()=>({action:'deny'}));wc.session.setPermissionRequestHandler((_wc,_p,done)=>done(false));
  await win.loadFile(path.join(target,target.endsWith('.asar')?'dist':'','index.html'));

  const runScenario=fn=>wc.executeJavaScript('('+fn+')()');
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const sample=async(force=true)=>{
    if(force && !natural) {
      await wc.executeJavaScript('if(typeof window.gc!=="function")throw Error("GC unavailable");window.gc()');
      await wait(70);
      await wc.executeJavaScript('window.gc()');
      await wait(140);
    }
    const heap=await wc.executeJavaScript('performance.memory.usedJSHeapSize');
    const memory=app.getAppMetrics().find(row=>row.pid===wc.getOSProcessId()).memory;
    return {rss:+(memory.workingSetSize/1024).toFixed(2),private:+(memory.privateBytes/1024).toFixed(2),heap:+(heap/1024/1024).toFixed(2)};
  };
  const start=await runScenario(setup);
  const result={start,empty:await sample()};
  Object.assign(result,await runScenario(fill));
  result.painted=await sample(false);
  await wait(1200);
  result.full=await sample();
  Object.assign(result,await runScenario(findRows));
  result.postSearch=await sample();
  Object.assign(result,await runScenario(copyRows));
  result.postCopy=await sample();
  Object.assign(result,await runScenario(switchBack));
  result.returned=await sample();
  result.network=network;
  assert.equal(network,0);assert.equal(result.stats.connects+result.stats.writes,0);
  assert.equal(result.stats.bytes,2081630);
  console.log(JSON.stringify(result));
  win.destroy();app.exit(0);
}
async function setup(){
  Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>true});
  if(document.hidden)Object.defineProperty(document,'hidden',{configurable:true,value:false});
  if(document.visibilityState==='hidden')Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
  window.sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  window.wait=async(fn,msg,ms=9000)=>{const until=Date.now()+ms;do{const x=fn();if(x)return x;await sleep(16);}while(Date.now()<until);throw Error(msg+' / '+JSON.stringify(qaSSH.stats())+' / '+document.body.innerText.slice(0,720));};
  window.q=sel=>[...document.querySelectorAll(sel)].find(e=>e.getClientRects().length);
  window.button=label=>[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&(b.innerText.trim()===label||b.getAttribute('aria-label')===label));
  window.key=(el,key,opt={})=>el.dispatchEvent(new KeyboardEvent('keydown',{key,...opt,cancelable:true,bubbles:true}));
  window.replaceInput=(el,value)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));};
  window.switchHost=async n=>{const tabs=[...document.querySelectorAll('[aria-label="SSH 会话标签"] [role="tab"]')];tabs[n].click();await sleep(190);};
  window.visibleRows=()=>q('.xterm-rows')?.textContent||'';
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{
    const rows=text.replaceAll('\r','').trimEnd().split('\n');
    const bad=rows.findIndex((row,i)=>row!=='['+String(i+1).padStart(5,'0')+'] '+(i%50===0?'WARN':'INFO')+'  IO service response '+String(i%300)+' ms');
    window.copied={count:rows.length,bad,bytes:text.length};
  }}});
  (await wait(()=>button('SSH 工作区'),'navigation')).click();
  await wait(()=>q('.xterm-screen')&&qaSSH.stats().listeners===1&&qaSSH.stats().reads>0,'no PTY');
  await sleep(700);
  return {width:innerWidth,height:innerHeight,terminalWidth:q('.xterm-screen').clientWidth,terminalHeight:q('.xterm-screen').clientHeight,expected:qaSSH.stats().expected};
}
async function fill(){
  const now=performance.now();
  qaSSH.feed();
  await wait(()=>visibleRows().includes('[50000]'),'output not painted',19000);
  const paintMs=Math.round(performance.now()-now);
  if(qaSSH.stats().bytes!==qaSSH.stats().expected) throw Error('bad wire length');
  return {paintMs};
}
async function findRows(){
  const began=performance.now();
  button('搜索 SSH 终端').click();
  const search=await wait(()=>q('input[aria-label="搜索 SSH 终端"]'),'missing search');
  replaceInput(search,'IO service response');
  const count=()=>q('[data-ssh-search-count]')?.textContent;
  await wait(()=>count()==='1/50000'&&visibleRows().includes('[00001]'),'first row or count: '+count(),12000);
  const searchMs=Math.round(performance.now()-began);
  key(search,'Enter',{shiftKey:true});
  await wait(()=>count()==='50000/50000'&&visibleRows().includes('[50000]'),'last row mismatch');
  key(search,'Enter');
  await wait(()=>count()==='1/50000'&&visibleRows().includes('[00001]'),'reverse row mismatch');
  key(search,'Escape');await wait(()=>!q('[data-ssh-search-count]'),'search did not close');
  const input=q('[data-ssh-terminal-input]');
  input.focus();
  await sleep(120);
  const start=performance.now();
  for(let n=0;n<12;n++){
    key(input,'PageDown',{keyCode:34,which:34,shiftKey:true});
    await new Promise(r=>requestAnimationFrame(r));
  }
  const scrollMs=Math.round(performance.now()-start);
  await sleep(160);
  const firstAfter=visibleRows().match(/\[(\d{5})\]/)?.[1];
  if(!(Number(firstAfter)>1))throw Error('paging did not advance: '+firstAfter);
  return {searchMs,scrollMs,firstAfter};
}
async function copyRows(){
  const input=q('[data-ssh-terminal-input]');
  input.focus();const before=performance.now(); key(input,'a',{ctrlKey:true});await sleep(35);key(input,'c',{ctrlKey:true});
  await wait(()=>window.copied,'clipboard not populated');
  if(window.copied.count!==50000||window.copied.bad!==-1)throw Error('copy mismatch '+JSON.stringify(window.copied));
  const copyMs=Math.round(performance.now()-before);
  q('.xterm-screen').dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true,cancelable:true}));
  document.dispatchEvent(new MouseEvent('mouseup',{button:0,bubbles:true,cancelable:true}));
  return {copyMs,copied:window.copied};
}
async function switchBack(){
  await switchHost(1);await switchHost(2);await switchHost(0);
  const input=q('[data-ssh-terminal-input]');
  input.focus();key(input,'f',{ctrlKey:true});
  const search=await wait(()=>q('input[aria-label="搜索 SSH 终端"]'),'no search after switch');
  replaceInput(search,'[00001]');
  await wait(()=>q('[data-ssh-search-count]')?.textContent==='1/1'&&visibleRows().includes('[00001]'),'early data lost after switch');
  replaceInput(search,'[50000]');
  await wait(()=>q('[data-ssh-search-count]')?.textContent==='1/1'&&visibleRows().includes('[50000]'),'tail lost after switch');
  key(search,'Escape');await sleep(120);
  return {stats:qaSSH.stats(),restored:true};
}
