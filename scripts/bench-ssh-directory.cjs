'use strict';
// Offline A/B with the actual file pane, a fixed 10k directory and an isolated
// renderer. Only the SFTP listing and native download dialog are simulated.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

if (!process.versions.electron) {
  const tmp = fs.realpathSync(require('node:os').tmpdir());
  const profile = fs.mkdtempSync(path.join(tmp,'awb-ssh-directory-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:Path|PATHEXT|SystemRoot|WINDIR|SystemDrive|ComSpec|PROCESSOR_ARCHITECTURE|ProgramFiles(?:\(x86\))?|ProgramData|TEMP|TMP)$/i.test(key)));
    const child = spawnSync(require('electron'),[__filename,profile],{ encoding:'utf8',windowsHide:true,timeout:60000,env });
    process.stdout.write(child.stdout||''); process.stderr.write(child.stderr||'');
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    assert.equal(fs.realpathSync(profile),profile);
    assert.equal(path.dirname(profile),tmp);
    assert.match(path.basename(profile),/^awb-ssh-directory-[a-z0-9]+$/i);
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:4,retryDelay:150});
  }
} else main().catch(error=>{ console.error(error);require('electron').app.exit(1); });

async function main() {
  const { app,BrowserWindow }=require('electron');
  app.setPath('userData',process.argv[2]);
  app.on('window-all-closed',()=>{});
  await app.whenReady();
  const { rolldown } = await import('rolldown');
  const sample = Array.from({length:10000},(_,i)=>({name:'entry-'+String(i+1).padStart(5,'0')+'.txt',type:'file',size:i+1,mtime:1600000000+i}));
  const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(sample)).digest('hex');
  const before = execFileSync('git',['show','v5.0.16:src/components/ssh/SshFileTree.jsx'],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true});
  const entry=path.resolve(__dirname,'bench-ssh-directory-fixture.jsx');
  const pane=path.resolve(__dirname,'../src/components/ssh/SshFileTree.jsx');
  for (const old of [true,false]) {
    const bundle=await rolldown({input:entry,transform:{define:{'process.env.NODE_ENV':'"production"'}},
      plugins:[{name:'ssh-directory-fixture',resolveId(id){if (id===entry) return entry;},
        load(id){
          if (old && path.resolve(id)===pane) return before;
          if (id===entry) return [
            "import {createRoot} from 'react-dom/client'; import {createElement} from 'react';",
            "import FileTree from '../src/components/ssh/SshFileTree.jsx';",
            "const root=createRoot(document.getElementById('root'));",
            'const data='+JSON.stringify(sample)+';',
            '('+mount.toString()+')(root,createElement,FileTree,data);'
          ].join('\n');
        }}]});
    const out=await bundle.generate({format:'iife',codeSplitting:false}); await bundle.close();
    const win=new BrowserWindow({show:false,width:450,height:800,webPreferences:{contextIsolation:true,sandbox:true,offscreen:true,backgroundThrottling:false,partition:'ssh-folder-'+(old?'before':'after')}});
    let external=0;
    win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_event,reply)=>{external++;reply({cancel:true});});
    win.webContents.on('console-message',event=>{if(event.level==='error')console.error(event.message.slice(0,300));});
    await win.loadFile(path.resolve(__dirname,'../tests/helpers/ssh-directory-bench.html'));
    const error=await win.webContents.executeJavaScript('(()=>{try{'+out.output.find(o=>o.isEntry).code+';}catch(e){return e.stack}})()');
    if(error) throw Error(error);
    const result=await win.webContents.executeJavaScript('('+exercise.toString()+')('+old+').catch(e=>({error:e.stack}))');
    if(result.error) throw Error(result.error);
    assert.equal(external,0);
    console.log(JSON.stringify({build:old?'5.0.16':'working',digest,external,...result}));
    win.destroy();
  }
  app.exit(0);
}

function mount(root,createElement,FileTree,entries) {
  const stats=window.stats={opens:[],downloads:[],serverReads:0,pages:0,firstAt:performance.now()};
  window.electronAPI={
    sshList:async({sessionId,path,limit=200,cursor})=>{
      const from=Number(cursor||0);
      if (!from) stats.serverReads++;
      stats.pages++;
      const end=from+limit;
      await new Promise(resolve=>setTimeout(resolve,0));
      return {sessionId,success:true,path:path||'/work',entries:entries.slice(from,end),truncated:end<entries.length,cursor:end<entries.length?String(end):undefined};
    },
    sshDownload:async args=>{stats.downloads.push(args);return {success:true,cancelled:true};}
  };
  const props={session:{id:'fixture',status:'connected'},active:true,theme:{textMuted:'',input:'',card:'',button:{secondary:'',primary:''}},path:'/work',refreshKey:0,
    onPath:path=>{props.path=path;}, onOpen:path=>stats.opens.push(path)};
  window.present=update=>{Object.assign(props,update);root.render(createElement(FileTree,{...props}));};
  window.present({});
}

async function exercise(old) {
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const assert=(condition,message)=>{if(!condition)throw Error(message);};
  const until=async(check,label)=>{for(let i=0;i<1000;i++){if(check())return;await wait(5);}throw Error(label+' / '+document.body.textContent.slice(0,150));};
  const r=window.stats,tree=()=>document.querySelector('[role=tree]'),items=()=>tree()?.querySelectorAll('[role=treeitem]')||[];
  const btn=label=>document.querySelector('[aria-label="'+label+'"]');
  const type=(input,value)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  };
  await until(()=>items().length,'first visible entries');
  const firstVisible=performance.now()-r.firstAt;
  if(!old)await until(()=>r.pages===20 && tree().scrollHeight>=319990,'initial 10k listing');
  const rows=items().length,initialReads=r.serverReads,fullMs=performance.now()-r.firstAt;
  let clicks=0;
  if(old) {
    while(items().length<10000){
      const before=items().length;
      for (const action of ['加载下一页目录','显示更多条目…']) {
        const control=[...tree().querySelectorAll('button')].find(b=>b.textContent===action);
        assert(control,'missing page');
        control.click();clicks++;
        if (action==='加载下一页目录') await until(()=>[...tree().querySelectorAll('button')].some(b=>b.textContent==='显示更多条目…'),'load more');
        else await until(()=>items().length>before,'show more');
      }
    }
  }
  const loadedMs=performance.now()-r.firstAt,loadedDom=items().length;
  const activePages=r.pages;
  const start=performance.now();
  tree().scrollTop=tree().scrollHeight;
  tree().dispatchEvent(new Event('scroll'));
  await until(()=>items()[items().length-1]?.textContent.includes('entry-10000'),'missing last row');
  const lastMs=performance.now()-start;
  const change=performance.now();
  const last=items()[items().length-1];
  last.click();
  await until(()=>!!btn('SSH 选中项属性'),'row selection');
  const selectMs=performance.now()-change;
  const search=btn('搜索当前目录');
  let lookup=null;
  if (!old) {
    const summary=btn('SSH 选中项属性');
    assert(summary.getAttribute('aria-expanded')==='false','metadata should be folded initially');
    summary.click(); await until(()=>summary.getAttribute('aria-expanded')==='true','metadata expansion');
    summary.click(); await until(()=>summary.getAttribute('aria-expanded')==='false','metadata collapse');
    assert(btn('刷新 SSH 文件') && btn('SSH 上级目录') && btn('上传 SSH 文件'),'missing primary file controls');
    btn('SSH 文件操作').click();
    await until(()=>document.querySelector('[role=menu]'),'more menu');
    const menu=document.querySelector('[role=menu]');
    for(const label of ['返回 SSH 主目录','新建远端文件','新建远端目录','上传文件夹','重命名','删除']) {
      assert(menu.textContent.includes(label),'missing action '+label);
    }
    menu.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await until(()=>!document.querySelector('[role=menu]'),'dismiss file menu');
    btn('编辑远端路径').click();
    await until(()=>btn('SSH 远端路径'),'edit directory');
    btn('SSH 远端路径').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await until(()=>btn('编辑远端路径'),'close directory input');
    assert(search,'directory search');
    const at=performance.now();
    type(search,'ENTRY-10000');
    await until(()=>items().length===1 && items()[0].textContent==='entry-10000.txt','filter across pages');
    lookup=performance.now()-at;
    type(search,''); await until(()=>items().length>5 && items()[0].textContent==='entry-00001.txt','clear filter');
    items()[0].dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true})); await wait(15);
    items()[4].dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true})); await wait(15);
    btn('下载 SSH 选中项').click();
    await until(()=>r.downloads.length===1,'multi download');
    assert(r.downloads[0].sessionId==='fixture'&&r.downloads[0].sources.join(',')===[1,2,3,4,5].map(i=>'/work/entry-0000'+i+'.txt').join(','),'selection mismatch');
    assert(r.opens.length===1,'selection must not open files');
  }
  for(let i=0;i<3;i++) {
    window.present({active:false});await wait(60);window.present({active:true});await wait(100);
  }
  const switches=r.serverReads-initialReads;
  if(!old) {
    assert(switches===0,'reactivation queried remote unnecessarily');
    window.present({refreshKey:1});await until(()=>r.serverReads>initialReads,'revision not refreshed');
    await until(()=>r.pages>=activePages+20 && !btn('刷新 SSH 文件').disabled,'refresh pending');
    btn('刷新 SSH 文件').click();await until(()=>r.serverReads===initialReads+2,'manual refresh missing');
  }
  return {rows,activePages,loadedDom,firstVisible,firstPageOrAllMs:fullMs,loadedMs,clicks,lastMs,selectMs,lookup,switches,downloadCount:r.downloads[0]?.sources.length||0};
}
