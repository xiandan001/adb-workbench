// Offline Electron benchmark. Only the synthetic bridge below is used.
// node scripts/bench-package-file-lists.cjs <dist directory or app.asar>
if (!process.versions.electron) {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-list-bench-'));
  try {
    const child = require('node:child_process').spawnSync(require('electron'),
      [__filename, path.resolve(process.argv[2] || 'dist'), dir], { windowsHide: true, encoding: 'utf8', timeout: 120000 });
    process.stdout.write(child.stdout || ''); process.stderr.write(child.stderr || '');
    if (child.error) console.error(child.error.message);
    process.exitCode = child.status ?? 1;
  } finally {
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('workbench-list-bench-')) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  }
} else if (process.type === 'renderer') preload();
else run().catch(error => { console.error(error.message); require('electron').app.exit(1); });

function preload() {
  const { contextBridge } = require('electron');
  localStorage.setItem('lastAppVersion', '5.0.15');
  localStorage.setItem('currentTheme', 'graphite');
  localStorage.setItem('packageSearchVisible', 'true');
  localStorage.setItem('autoUpdateEnabled', 'false');
  localStorage.setItem('adbDeviceManagement.confirmSuppressions', JSON.stringify({ 'package.batchUninstall':true }));
  localStorage.setItem('adb-workbench.ui-motion.v1', JSON.stringify({ version: 1, reducedMotion: true, startupAnimation: false }));
  const device = { id:'FIXTURE-USB', model:'Local list fixture', platform:'android', transport:'adb', connectionType:'usb', status:'device', generation:1 };
  const name = i => String(i).padStart(4, '0');
  const packages = Array.from({length:1000}, (_,i) => ({ packageName:'org.fixture.app'+name(i), apkName:'Fixture'+name(i)+'.apk', system:false }));
  const items = Array.from({length:5000}, (_,i) => {
    const filename = 'entry-'+name(i)+(i%4 === 1 ? '.apk' : '');
    return { name:filename, path:'/sdcard/'+filename, isDirectory:i%4 !== 1 };
  });
  const calls = [], batch = [], ok = async () => ({ok:true,success:true});
  contextBridge.exposeInMainWorld('listBench', { batches:()=>batch, calls:()=>calls });
  contextBridge.exposeInMainWorld('electronAPI', {
    initialLanguage:'zh-CN', getVersion:async ()=>'5.0.15', checkChangelog:async()=>({needsShow:false}),
    vipGetStatus:async()=>({activated:true,scope:'vip',type:'lifetime',reason:'ok'}),
    getDevices: async cb => {const d={devices:[device],channels:{adb:'ready',hdc:'ready'}}; if(typeof cb!=='function')return d.devices; cb(d);return d;},
    loadAllSettings:async()=>({success:true,data:{settings:{taskCenterOnboarding:{status:'skipped'}}}}),
    loadConnectionHistory:async()=>({success:true,data:[]}),loadTerminalHistory:async()=>[],
    taskState:async()=>({ok:true,activeTasks:[],history:[]}),taskScriptsList:async()=>({ok:true,scripts:[]}),
    workbenchActivityList:async()=>({ok:true,items:[]}),deviceGuardState:async()=>({ok:true,activeGuards:[]}),
    recordingSessionsList:async()=>({success:true,sessions:[]}),
    packageList:async()=>({ok:true,packages}),
    packageBatch:async args=>{batch.push([...args.packageNames]);return {ok:true,results:args.packageNames.map(packageName=>({packageName,ok:true}))};},
    adbShellLs:async(id,path)=>{if(id!==device.id)throw Error('unexpected target');calls.push(path);return {success:true,currentPath:path,items};},
    ...Object.fromEntries(['saveCustomThemes','configureAutoUpdates','savePushRemotePathHistory','saveScreenshotPath','saveScreenRecordPath',
      'saveInspectionPath','savePerformancePath','saveTaskCenterPath','saveQualityCenterPath'].map(k=>[k,ok]))
  });
}

async function run() {
  const { app, BrowserWindow } = require('electron'), path = require('node:path');
  const target = process.argv[2];
  app.setPath('userData', process.argv[3]);
  await app.whenReady();
  const win = new BrowserWindow({ show:false, width:1440, height:900, webPreferences:{offscreen:true, sandbox:true,
    contextIsolation:true, preload:__filename, backgroundThrottling:false, partition:'list-benchmark'} });
  let external=0;
  win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']}, (_r,cb)=>{external++;cb({cancel:true});});
  win.webContents.on('preload-error', (_event, _file, error) => console.error(error.message));
  await win.loadFile(path.join(target,target.endsWith('.asar')?'dist':'','index.html'));
  const result=await win.webContents.executeJavaScript('('+scenario+')()');
  if(external)throw Error('Unexpected external request');
  console.log(JSON.stringify({...result,external}));
  win.destroy(); app.quit();
}

async function scenario() {
  const pause = ms => new Promise(r=>setTimeout(r,ms));
  const wait = async (read,why) => { const end = performance.now()+20000;
    do {const x=read(); if(x)return x; await pause(8);} while(performance.now()<end); throw Error(why); };
  const check = (v,m)=>{if(!v) throw Error(m);};
  const button=(root,label)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===label&&!b.disabled);
  const input=(el,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
    el.dispatchEvent(new Event('input',{bubbles:true}));};
  const elapsed = (at,node) => {node.getBoundingClientRect(); return Math.round(performance.now()-at);};
  const entry=await wait(()=>button(document,'APK管理'),'Missing APK entry');
  const start=performance.now();entry.click();
  const manager=await wait(()=>document.querySelector('[data-package-manager]'),'No package manager');
  const list=manager.querySelector('input[placeholder="搜索包名"]').closest('[data-package-manager-surface]');
  const pkgRows=()=>list.querySelectorAll('[role=button]');
  await wait(()=>pkgRows().length,'Missing packages');
  const metrics={apps:1000,files:5000,appOpenMs:elapsed(start,pkgRows()[0]),appDom:pkgRows().length};
  const fileBrowser=manager.querySelector('[data-device-file-browser]'), fileList=()=>fileBrowser.querySelector('[aria-busy]');
  const started=performance.now();fileBrowser.scrollIntoView({block:'center',behavior:'instant'});
  await wait(()=>fileList().textContent.includes('entry-0000'),'No directory');
  metrics.fileOpenMs=elapsed(started,fileList());
  metrics.fileDom=fileList().querySelectorAll('[data-file-row]').length||fileList().children.length;
  const fileFilter=fileBrowser.querySelector('[type=search]'), pkgFilter=list.querySelector('input[placeholder="搜索包名"]');
  const fileAt=performance.now();input(fileFilter,'ENTRY-4999');
  await wait(()=>fileList().textContent.trim()==='entry-4999','File filtering failed');
  metrics.fileFilterMs=elapsed(fileAt,fileList());
  input(fileFilter,'');await wait(()=>fileList().textContent.includes('entry-0000'),'File filter reset failed');
  fileList().scrollTop=fileList().scrollHeight;
  await wait(()=>fileList().textContent.includes('entry-4999'),'Last file inaccessible');
  const appViewport=pkgRows()[0].closest('[data-windowed-list]')||pkgRows()[0].parentElement;
  appViewport.scrollTop=appViewport.scrollHeight;
  await wait(()=>list.textContent.includes('org.fixture.app0999'),'Last package inaccessible');
  appViewport.scrollTop=0;
  await wait(()=>pkgRows()[0].textContent.includes('org.fixture.app0000'),'First package inaccessible');
  if (appViewport.hasAttribute('data-windowed-list')) {
    const key=(el,value)=>{el.focus();el.dispatchEvent(new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));};
    key(pkgRows()[0],'End');
    await pause(120);
    check(document.activeElement?.matches('[role=button]') && document.activeElement.textContent.includes('org.fixture.app0999'),
      'End did not focus last package '+JSON.stringify({scroll:appViewport.scrollTop,h:appViewport.scrollHeight,
        current:document.activeElement?.outerHTML.slice(0,140),first:pkgRows()[0]?.textContent,last:[...pkgRows()].at(-1)?.textContent}));
    key(document.activeElement,'Home');
    await wait(()=>document.activeElement?.textContent.includes('org.fixture.app0000'),'Home did not focus first package');
    metrics.keyboardEnds=true;
  }
  button(list,'全选').click();
  await wait(()=>list.textContent.includes('已选 1000 个应用'),'Select all ignored unmounted rows');
  metrics.selectAll=1000;
  button(list,'取消').click();
  await wait(()=>!button(list,'卸载'),'Deselect all failed');
  pkgRows()[0].querySelector('input').click();
  await wait(()=>button(list,'卸载'),'Selection missing');
  const pkgAt=performance.now();input(pkgFilter,'org.fixture.app0999');
  await wait(()=>pkgRows().length===1 && pkgRows()[0].textContent.includes('app0999'),'Package filter failed');
  metrics.appFilterMs=elapsed(pkgAt,pkgRows()[0]);
  pkgRows()[0].querySelector('input').click();
  await wait(()=>pkgRows()[0].querySelector('input').checked,'Adding second selection failed');
  const clearHidden=button(list,'清除隐藏选择');
  metrics.hiddenWarning=Boolean(clearHidden);
  button(list,'卸载').click();
  const dialog=()=>document.querySelector('[role=dialog][aria-modal=true]');
  await wait(()=>dialog()||listBench.batches().length,'Neither dry-run batch nor confirmation');
  metrics.sentBeforeReview=listBench.batches().length;
  if (dialog()) {
    check(dialog().textContent.includes('org.fixture.app0000')&&dialog().textContent.includes('org.fixture.app0999'),'Confirmation hides targets');
    button(dialog(),'取消').click();
    await wait(()=>!dialog(),'Cancel failed');
    check(listBench.batches().length===0,'Cancelled operation was submitted');
    clearHidden.click();
    await wait(()=>!button(list,'清除隐藏选择'),'Hidden selection not removed');
    button(list,'卸载').click();
    await wait(()=>listBench.batches().length,'Visible-only submission failed');
    check(listBench.batches()[0].join(',')==='org.fixture.app0999','Batch leaked a hidden target');
  }
  metrics.submitted=listBench.batches()[0];
  metrics.directoryReads=listBench.calls().length;
  return metrics;
}
