// Run using Electron: bench-workbench-routes.cjs BEFORE_DIST AFTER_DIST [pairs] [--no-intent] [--json=FILE].
// Each sample gets a new renderer and in-memory partition; no physical devices or network.
const { app, BrowserWindow, contextBridge, ipcRenderer, ipcMain } = require('electron');
const label = 'QA fixture task';
if (process.type === 'renderer') {
  localStorage.setItem('lastAppVersion', '5.0.12');
  localStorage.setItem('autoUpdateEnabled', 'false');
  localStorage.setItem('adb-workbench.center-pages.v1', JSON.stringify({ 'test-center': 'tasks' }));
  localStorage.setItem('adb-workbench.ui-motion.v1', JSON.stringify({ version:1, reducedMotion:true, startupAnimation:false }));
  const devices = ['A','B'].map(id => ({id, model:'Fixture '+id, status:'device', transport:'adb', platform:'android', connectionType:'usb', generation:1}));
  const task = {id:'fixture-script',name:label,mode:'replay', steps:[{id:'pause',label:'Brief wait',type:'delay',durationMs:100}]};
  const history = Array.from({length:100}, (_,i) => ({id:'fixture-history-'+i,scriptName:'Finished '+i,status:'success',mode:'replay',endedAt:'2026-12-04T01:00:00Z',deviceRuns:[],logs:[]}));
  const okay = async () => ({success:true,ok:true});
  contextBridge.exposeInMainWorld('electronAPI', {
    initialLanguage:'zh-CN',getVersion:async()=>'5.0.12',checkChangelog:async()=>({needsShow:false}),vipGetStatus:async()=>({activated:true,scope:'vip',type:'lifetime',reason:'ok'}),
    loadAllSettings:async()=>({success:true,data:{settings:{}}}),loadConnectionHistory:async()=>[],loadTerminalHistory:async()=>[],
    getDevices:async progress=>{if(typeof progress==='function')progress({devices,channels:{adb:'ready',hdc:'ready'}});return devices;},
    taskState:async()=>({ok:true,activeTasks:[],history}),taskScriptsList:async()=>({ok:true,scripts:[task]}),workbenchActivityList:async()=>({ok:true,items:[]}),
    ...Object.fromEntries(['saveCustomThemes','saveScreenshotPath','saveScreenRecordPath','saveInspectionPath','savePerformancePath','saveTaskCenterPath','saveQualityCenterPath','savePushRemotePathHistory','configureAutoUpdates'].map(key=>[key,okay])),
  });
  let cardMs, clicked, done = false;
  const check = () => {
    if (done) return;
    if (!cardMs) {
      const button = document.querySelector('[data-wifi-entry]:not(:disabled)');
      if (!button || !button.getClientRects().length || document.getElementById('app-startup')) return;
      cardMs = performance.now();
      setTimeout(() => {
        const nav = document.querySelector('[data-sidebar-destination="test-center"]');
        if (!nav) return;
        // Same human intent in both variants: pointer over the existing target, then click it.
        const intent = !process.argv.includes('--qa-no-intent');
        if (intent) nav.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}));
        setTimeout(() => { clicked = performance.now(); nav.click(); check(); }, intent ? 80 : 0);
      }, 120);
    } else if (clicked && [...document.querySelectorAll('button:not(:disabled)')].some(b=>b.getClientRects().length && b.textContent.trim()===label)) {
      done=true; obs.disconnect(); ipcRenderer.send('qa:ready',{cardMs,taskMs:performance.now()-clicked});
    }
  };
  const obs = new MutationObserver(check); obs.observe(document,{subtree:true,childList:true,attributes:true});
} else run().catch(err=>{console.error(err);app.exit(1);});

async function run() {
  const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
  const args=process.argv.slice(2), roots=args.slice(0,2).map(x=>path.resolve(x)), pairs=Math.max(1,Number(args[2])||7);
  if (roots.length!==2) throw new Error('Supply before and after dist directories');
  const partitionRoot=fs.mkdtempSync(path.join(os.tmpdir(),'awb-route-bench-')); app.setPath('userData',partitionRoot);
  app.on('window-all-closed',()=>{}); await app.whenReady();
  let seq=0; const rows=[[],[]];
  async function sample(index) {
    const win=new BrowserWindow({show:false,width:1366,height:850,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true,partition:'route-qa-'+seq++,preload:__filename,
      additionalArguments:args.includes('--no-intent')?['--qa-no-intent']:[]}});
    win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_req,r)=>r({cancel:true}));
    const measured=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ipcMain.removeListener('qa:ready',listener);reject(Error('Renderer ready timed out'));},12000);
      const listener=(e,metrics)=>{if(e.sender!==win.webContents)return;clearTimeout(timer);ipcMain.removeListener('qa:ready',listener);resolve(metrics);}; ipcMain.on('qa:ready',listener);
    });
    try {const [,result]=await Promise.all([win.loadFile(path.join(roots[index],'index.html')),measured]); return result;}
    finally {win.destroy();}
  }
  const size=root=>{const html=fs.readFileSync(path.join(root,'index.html'),'utf8'), urls=[...new Set([...html.matchAll(/(?:src|href)="\.\/(assets\/[^"<>]+\.js)"/g)].map(x=>x[1]))];return {files:urls.length,bytes:urls.reduce((n,f)=>n+fs.statSync(path.join(root,f)).size,0)};};
  for(let pair=-1;pair<pairs;pair++)for (const index of (pair%2===0?[0,1]:[1,0])){const result=await sample(index);if(pair>=0)rows[index].push(result);}
  const median=a=>{const b=[...a].sort((x,y)=>x-y);return (b[Math.floor((b.length-1)/2)]+b[Math.floor(b.length/2)])/2;};
  const report=JSON.stringify({fixture:{electron:process.versions.electron,devices:2,history:100,pairs,warmupsPerVariant:1,intentMs:args.includes('--no-intent')?0:80},
    results:rows.map((samples,i)=>({variant:i?'after':'before',entry:size(roots[i]),medianCard:median(samples.map(s=>s.cardMs)),medianTask:median(samples.map(s=>s.taskMs)),samples}))},null,2);
  const output=args.find(a=>a.startsWith('--json='));if(output)fs.writeFileSync(path.resolve(output.slice(7)),report+'\n');
  console.log(report);
  app.quit();
}
