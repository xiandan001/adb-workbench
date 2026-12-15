'use strict';
// Offline bridge benchmark: use a packaged or source Electron preload with fake
// PTYs, no profiles, no SSH clients, no disk-backed preferences and no network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

if (!process.versions.electron) {
  const root = fs.realpathSync(require('node:os').tmpdir());
  const temp = fs.mkdtempSync(path.join(root, 'ssh-bench-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:Path|PATHEXT|SystemRoot|WINDIR|SystemDrive|ComSpec|PROCESSOR_ARCHITECTURE|ProgramFiles(?:\(x86\))?|ProgramData|TEMP|TMP)$/i.test(key)));
  try {
    const r = require('node:child_process').spawnSync(require('electron'), [__filename, temp, path.resolve(process.argv[2] || '.')], {
      env, encoding:'utf8', timeout:45000, windowsHide:true
    });
    process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || '');
    process.exitCode = r.status ?? 1;
  } finally {
    assert.equal(path.dirname(temp),root);
    assert.equal(fs.realpathSync(temp),temp);
    assert.ok(path.basename(temp).startsWith('ssh-bench-'));
    try { fs.rmSync(temp,{recursive:true,force:true}); } catch (e) { if (!['EBUSY','EPERM'].includes(e.code)) throw e; }
  }
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const [temp,root] = process.argv.slice(2);
  app.setPath('userData',temp);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  const load = name=>require(path.join(root,'electron/lib',name+'.cjs'));
  const { createSshController }=load('ssh-controller');
  const { createSshTerminal }=load('ssh-session-terminal');
  async function run() {
    await app.whenReady();
    const win = new BrowserWindow({show:false,webPreferences:{preload:path.join(root,'electron/preload.cjs'),
      sandbox:true,contextIsolation:true,partition:'ssh-bench',backgroundThrottling:false}});
    const wc=win.webContents;
    wc.session.webRequest.onBeforeRequest((details,done)=>done({cancel:!details.url.startsWith('data:')}));
    ipcMain.on('language:initial',event=>{event.returnValue={locale:'zh-CN'};});
    const channels=[],terminals=[],hosts=[];
    let publications=0,listed=0,wireBytes=0;
    const sessions={
      snapshot:()=>({sessions:hosts.map(host=>({...host,terminals:host.terminals.map(t=>t.snapshot())}))}),
      terminalRead:args=>terminals.find(t=>t.snapshot().id===args.terminalId).read(args),
      dispose:async()=>{}
    };
    const controller=createSshController({sessions,profiles:{list:()=>{listed++;return [];}},files:{listTransfers:()=>[],dispose:async()=>{}},
      getOwner:()=>win,onPublish:snapshot=>{publications++;wireBytes+=Buffer.byteLength(JSON.stringify(snapshot));}});
    controller.register(ipcMain);
    for(let i=0;i<3;i++) {
      const host={id:'s'+i,status:'connected',name:'fixture'+i,terminals:[]};
      hosts.push(host);
      for(let k=0;k<2;k++) {
        const channel=new EventEmitter();
        const terminal=createSshTerminal({sessionId:host.id,terminalId:'t'+i+k,title:'shell',cols:100,rows:32,
          assertCurrent(){},onChange:()=>controller.publish(),onOutput:source=>controller.outputReady(source)});
        terminal.attach(channel); host.terminals.push(terminal); channels.push(channel); terminals.push(terminal);
      }
    }
    await wc.loadURL('data:text/html,<title>Local%20PTY%20fixture</title>');
    const eventMode=await wc.executeJavaScript('('+setup.toString()+')()');
    await wait(150);
    publications=0; listed=0; wireBytes=0;
    const block=Buffer.alloc(4096);
    for(let n=0;n<block.length;n++) block[n]=65+n%26;
    // 3 hosts, 2 PTYs each, 20 bursts at 30ms. The renderer reads only t00.
    for(let n=0;n<20;n++) {
      for(const channel of channels) for(let i=0;i<2;i++) channel.emit('data',block);
      await wait(30);
    }
    await wait(180);
    const listsDuringOutput = listed;
    const result=await wc.executeJavaScript('('+finish.toString()+')()');
    const expected=Buffer.concat(Array(40).fill(block));
    assert.equal(result.length,expected.length);
    assert.equal(result.invalid,0);
    if(eventMode) {
      assert.equal(publications,0);assert.equal(listsDuringOutput,0);assert.ok(result.events>0);
      assert.equal(result.binary,true);assert.equal(result.leak,false);
    }
    console.log(JSON.stringify({sha256:createHash('sha256').update(expected).digest('hex'),sessions:3,ptys:6,
      chunks:240,publications,listsDuringOutput,fullSnapshotBytes:wireBytes,eventMode,...result}));
    await controller.dispose(); win.destroy(); app.exit(0);
  }
  run().catch(e=>{ console.error(e); app.exit(1); });
}
async function setup() {
  const api=window.electronAPI;
  window.bench={events:0,leak:false,signalChars:0};
  if (api.onSshTerminalOutput) window.stop=api.onSshTerminalOutput(rows=>{
    window.bench.events++;
    window.bench.signalChars+=JSON.stringify(rows).length;
    if(rows.some(row=>Object.keys(row).sort().join(',')!=='sessionId,terminalId'))window.bench.leak=true;
  });
  await api.sshSubscribe({active:true});
  return !!api.onSshTerminalOutput;
}
async function finish() {
  let offset=0, invalid=0, binary=false;
  for(let n=0;n<8;n++){
    const r=await window.electronAPI.sshTerminalRead({sessionId:'s0',terminalId:'t00',offset,binary:true});
    if(!r.success) throw Error(r.error);
    binary=r.bytes instanceof Uint8Array;
    const bytes=binary?r.bytes:Uint8Array.from(r.hex.match(/../g)||[],x=>parseInt(x,16));
    for(let i=0;i<bytes.length;i++)if(bytes[i]!==65+((offset+i)%4096)%26)invalid++;
    offset=r.nextOffset;
    if(offset===r.endOffset)break;
  }
  await window.electronAPI.sshSubscribe({active:false});
  if(window.bench.events)window.stop();
  return {...window.bench,length:offset,invalid,binary};
}
