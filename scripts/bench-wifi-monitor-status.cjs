// Same simulated transport, sampling events and offscreen renderer on each build. No device access.
const { app, BrowserWindow, contextBridge, ipcMain, ipcRenderer } = require('electron');
const id = 'fixture-health-usb';
const good = { timestamp: 1760000000000, deviceId: id, cpu: { usage: 36 }, memory: {}, disk: [], warnings: [] };
if (process.type === 'renderer') {
  for (const [key, value] of Object.entries({lastAppVersion:'5.0.13',autoUpdateEnabled:'false',activeDeviceId:id})) localStorage.setItem(key,value);
  localStorage.setItem('adb-workbench.ui-motion.v1',JSON.stringify({version:1,reducedMotion:true,startupAnimation:false}));
  let listener;
  const device={id,model:'Fixture device',name:'Fixture device',status:'device',connectionType:'usb',platform:'android',generation:1};
  contextBridge.exposeInMainWorld('fixture',{gate:() => ipcRenderer.invoke('qa:gate'), release:() => ipcRenderer.invoke('qa:release'),emit: e=>listener?.({deviceId:id,...e}), ready:()=>!!listener});
  contextBridge.exposeInMainWorld('electronAPI',{
    getVersion:async()=>'5.0.13', initialLanguage:'zh-CN', checkChangelog:async()=>({needsShow:false}),
    getDevices:async p=>{p?.({devices:[device],channels:{adb:'ready',hdc:'ready'}});return [device];},
    loadAllSettings:async()=>({success:true,data:{settings:{}}}),loadConnectionHistory:async()=>[],loadTerminalHistory:async()=>[],
    deviceWifiStatus: a=>ipcRenderer.invoke('qa:status',a),deviceWifiScan:a=>ipcRenderer.invoke('qa:scan',a),
    deviceWifiView: async(a,cb)=>{const receive=(_e,s)=>cb(s);ipcRenderer.on('qa:partial',receive);try{return await ipcRenderer.invoke('qa:view',a);}finally{ipcRenderer.off('qa:partial',receive);}},
    onPerformanceUpdate:cb=>{listener=cb;return ()=>{if(listener===cb)listener=null;};},
    perfState:async()=>({ok:true,revision:0,monitor:{running:true,lastGoodAt:good.timestamp,intervalMs:3000},history:[good]}),
    ...Object.fromEntries(['saveCustomThemes','saveScreenshotPath','saveScreenRecordPath','saveInspectionPath','savePerformancePath','saveTaskCenterPath','saveQualityCenterPath','savePushRemotePathHistory','configureAutoUpdates'].map(k=>[k,async()=>({ok:true,success:true})]))
  });
} else main().catch(e=>{console.error(e);app.exit(1);});

async function main(){
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
  const file=path.resolve(process.argv[2]), packed=file.endsWith('.asar');
  const {createDeviceWifiService}=require(path.join(packed?file:path.resolve(__dirname,'..'),'electron/lib/device-wifi-service.cjs'));
  const calls=[];let waiting=false,release;
  const gate=new Promise(r=>{release=r;});
  const service=createDeviceWifiService({resolveTarget:async()=>{calls.push('resolve');return {id,canWrite:true,transportId:'1'};},runWifi:async(_,ops)=>{
    const op=ops[0];calls.push(op);
    if(op==='status')return {ok:true,stdout:'Wifi is enabled\nWifi is connected to "Fixture SSID"\n'};
    if(op==='list-scan-results'){waiting=true;await gate;return {ok:true,stdout:'BSSID Frequency RSSI Age(sec) SSID Flags\n02:00:00:00:00:01 2437 -66 0.2 '+ 'Nearby'.padEnd(32)+' [ESS]\n'};}
    assert.equal(op,'list-networks');return {ok:true,stdout:'No networks'};
  }});
  const tempRoot=await fs.realpath(os.tmpdir()),temp=await fs.mkdtemp(path.join(tempRoot,'awb-health-view-'));assert.equal(path.dirname(temp),tempRoot);
  app.on('window-all-closed',()=>{});app.setPath('userData',temp);await app.whenReady();
  const win=new BrowserWindow({width:1200,height:850,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true,preload:__filename,partition:'fixture-health-view'}});
  win.webContents.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*','ws://*/*','wss://*/*']},(_r,cb)=>cb({cancel:true}));
  ipcMain.handle('qa:status',(_e,a)=>service.status(a));ipcMain.handle('qa:scan',(_e,a)=>service.scan(a));
  ipcMain.handle('qa:view',(e,a)=>service.view(a,s=>e.sender.send('qa:partial',s)));
  ipcMain.handle('qa:gate',()=>waiting);ipcMain.handle('qa:release',()=>{release();return true;});
  try{await win.loadFile(path.join(file,...(packed?['dist']:[]),'index.html')); const data=await win.webContents.executeJavaScript(`(${scenario})(${JSON.stringify(good)},${Boolean(process.argv.includes('--before'))})`);console.log(JSON.stringify({...data,calls}));}
  finally {win.destroy();await fs.rm(temp,{recursive:true,force:true}).catch(e=>{if(!['EBUSY','EPERM'].includes(e.code))throw e;});}
  app.exit(0);
}

async function scenario(sample,before){
  const tick=()=>new Promise(r=>setTimeout(r,30)); const wait=async (read,note)=>{for(let i=0;i<180;i++){const v=await read();if(v)return v;await tick();}throw Error(note);};
  const find=s=>document.querySelector(s); (await wait(()=>find('[data-wifi-entry]'),'Wi-Fi entry')).click();
  await wait(()=>window.fixture.gate(),'Passive list pending'); await tick(); await tick();
  const summary=()=>find('[data-wifi-details-trigger="summary"]'); const visibleBeforeList=Boolean(summary()?.textContent.includes('Fixture SSID'));
  if (visibleBeforeList===before) throw Error('Unexpected initial Wi-Fi visibility');
  await window.fixture.release(); await wait(()=>find('[data-wifi-network]'),'Nearby list');
  find('[data-wifi-close]').click();(await wait(()=>find('[data-sidebar-destination="diagnostics-center"]'),'Diagnostics')).click();
  (await wait(()=>find('#workbench-center-tab-performance'),'Performance tab')).click();
  await wait(()=>window.fixture.ready()&&document.body.innerText.includes('36.0%'),'Performance startup');
  const isLive=()=>[...document.querySelectorAll('[title]')].some(el=>el.title==='实时'&&el.getClientRects().length);
  const issue=()=>find('[data-performance-sample-error]');
  window.fixture.emit({ok:false,running:true,error:'fixture timeout',revision:1});await tick();
  const staleLabeledLive=isLive(); if (staleLabeledLive!==before || !document.body.innerText.includes('36.0%'))throw Error('incorrect last-sample display');
  if(!before&&!issue()?.textContent.includes('fixture timeout'))throw Error('Expected one inline failure');
  window.fixture.emit({ok:true,running:true,snapshot:{...sample,timestamp:sample.timestamp+3000,cpu:{usage:42}},revision:2});
  await wait(()=>document.body.innerText.includes('42.0%')&&isLive()&&!issue(),'Healthy sample did not recover');
  window.fixture.emit({running:false,error:'fixture stopped',revision:3});await tick();
  if(!before&&(isLive()||!issue()?.textContent.includes('已停止')))throw Error('Stopped sample marked live');
  return {visibleBeforeList,staleLabeledLive,afterRecoveryCpu:42,stoppedLabeledLive:isLive()};
}
