// Hidden Electron renderer with the real production send/controller/subscription path and a fixture-only port.
const { app, BrowserWindow, contextBridge, ipcMain, ipcRenderer } = require('electron');
if (process.type === 'renderer') {
  localStorage.setItem('lastAppVersion','5.0.13'); localStorage.setItem('autoUpdateEnabled','false');
  localStorage.setItem('adb-workbench.ui-motion.v1',JSON.stringify({version:1,reducedMotion:true,startupAnimation:false}));
  const invoke = (name, args) => ipcRenderer.invoke('serial:'+name,args);
  contextBridge.exposeInMainWorld('electronAPI', { initialLanguage:'zh-CN',getVersion:async()=>'5.0.13',checkChangelog:async()=>({needsShow:false}),getDevices:async()=>[],
    loadAllSettings:async()=>({success:true,data:{settings:{}}}),loadConnectionHistory:async()=>[],loadTerminalHistory:async()=>[],
    serialListPorts:()=>invoke('list'),serialSubscribe:args=>invoke('subscribe',args),serialSnapshot:args=>invoke('snapshot',args),serialSend:args=>invoke('send',args),
    onSerialChanged(cb){ const fn=(_e,d)=>cb(d);ipcRenderer.on('serial:changed',fn); return ()=>ipcRenderer.off('serial:changed',fn); },
    ...Object.fromEntries(['saveCustomThemes','saveScreenshotPath','saveScreenRecordPath','saveInspectionPath','savePerformancePath','saveTaskCenterPath','saveQualityCenterPath','savePushRemotePathHistory','configureAutoUpdates'].map(k=>[k,async()=>({success:true,ok:true})]))
  });
} else run().catch(error=>{ console.error(error); app.exit(1); });

async function run(){
  const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{ EventEmitter }=require('node:events');
  const base=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(base,'awb-send-receipt-'));assert.equal(path.dirname(tmp),base);
  app.on('window-all-closed',()=>{}); app.setPath('userData',tmp); await app.whenReady();
  const roots=process.argv.slice(2,4).map(p=>path.resolve(p)); assert.equal(roots.length,2);
  const results=[[],[]];
  for(const [trial,variant] of [0,1,1,0].entries()){
    const dir=roots[variant], packed=dir.endsWith('.asar'), lib=path.join(packed?dir:path.resolve(__dirname,'..'),'electron/lib');
    const {createSerialController}=require(path.join(lib,'serial.cjs')), {createSerialService}=require(path.join(lib,'serial-service.cjs')),
      {createSerialWorkspaces}=require(path.join(lib,'serial-workspaces.cjs'));
    const win=new BrowserWindow({show:false,width:1500,height:950,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false,preload:__filename,partition:'serial-qa-'+trial}});
    const handlers=[],duration=[]; let firstReceipt,writes=0,network=0,fetched=0,time=1700000000000,controller;
    const owner={isDestroyed:()=>win.isDestroyed(),isVisible:()=>true,isMinimized:()=>false,webContents:win.webContents};
    const port=Object.assign(new EventEmitter(),{open(cb){this.isOpen=true;cb();},close(cb){this.isOpen=false;this.emit('close');cb();},write(b,cb){assert.equal(b.toString(),'B');writes++;cb();},drain(cb){cb();}});
    const ws=createSerialWorkspaces({createService:(_,onChange)=>createSerialService({onChange,now:()=>time+=80,listPorts:async()=>[{path:'FIXTURE_COM'}],createPort:()=>port}),onChange:d=>controller.publish(d)});
    controller=createSerialController({workspaces:ws,getOwner:()=>owner});
    controller.register({handle:(name,fn)=>{handlers.push(name);ipcMain.handle(name,async(e,a)=>{const v=await fn(e,a);if(name==='serial:snapshot')fetched++;if(name==='serial:send')firstReceipt??=v;return v;});}});
    win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_r,cb)=>{network++;cb({cancel:true});});
    try {
      await ws.connect('rs232',{path:'FIXTURE_COM',config:require(path.join(lib,'serial-policy.cjs')).DEFAULT_CONFIG});
      const packet=Buffer.alloc(32,0x41);for(let i=0;i<10000;i++)port.emit('data',packet);await new Promise(r=>setTimeout(r,120));
      await win.loadFile(path.join(dir,...(packed?['dist']:[]),'index.html'));
      duration.push(...await win.webContents.executeJavaScript(`(${scenario})()`));
      assert.equal(writes,7);assert.equal(network,0);assert.ok(firstReceipt);assert.equal(fetched,0,'steady state send must not fetch a snapshot');
      results[variant].push(...duration.slice(1));
      console.log(JSON.stringify({trial,variant,runs:duration,payloadBytes:Buffer.byteLength(JSON.stringify(firstReceipt)),steadyFullReads:fetched,writes,network}));
    } finally { win.destroy();handlers.forEach(name=>ipcMain.removeHandler(name));await ws.dispose(); }
  }
  for(const [variant,values] of results.entries()){values.sort((a,b)=>a-b);const mid=Math.floor(values.length/2);
    console.log(JSON.stringify({variant,visibleRowFrameMedianMs:+((values[mid]+values[Math.floor((values.length-1)/2)])/2).toFixed(2),p95Ms:values[Math.ceil(values.length*.95)-1],samples:values.length}));}
  await fs.rm(tmp,{recursive:true,force:true}).catch(e=>{if(!['EPERM','EBUSY'].includes(e.code))throw e;});app.exit(0);
}

async function scenario(){
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(f,label)=>{for(let i=0;i<200;i++){const v=f();if(v)return v;await sleep(30);}throw Error(label);};
  (await wait(()=>document.querySelector('[data-sidebar-destination="serial"]'),'Serial page')).click();
  await wait(()=>document.querySelector('[data-serial-entry-id="10000"]'),'Retained last row missing');
  const input=document.querySelector('textarea[aria-label="串口发送内容"]');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'B');input.dispatchEvent(new Event('input',{bubbles:true}));
  const find=()=>[...document.querySelectorAll('[data-serial-send-actions] button')].find(el=>!el.disabled&&el.textContent.trim().startsWith('发送'));
  const ms=[];
  for(let i=0;i<7;i++){
    const button=await wait(find,'Send disabled');
    const selector=`[data-serial-entry-id="${10001+i}"]`;
    const stamp=await new Promise((resolve,reject)=>{
      const deadline=setTimeout(()=>{obs.disconnect();reject(Error('TX did not render'));},4500),start=performance.now();
      const obs=new MutationObserver(()=>{if(document.querySelector(selector)?.getClientRects().length){obs.disconnect();clearTimeout(deadline);requestAnimationFrame(()=>resolve(performance.now()-start));}});
      obs.observe(document.querySelector('.serial-records'),{subtree:true,childList:true,attributes:true});button.click();
    });
    ms.push(+stamp.toFixed(2));await sleep(250);
  }
  return ms;
}
