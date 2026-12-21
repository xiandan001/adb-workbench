const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const crypto=require('node:crypto');
const asset=path.resolve('electron/assets/field-assistant.html');
const core=()=>require('../electron/lib/field-assistant.cjs');
function offline(){
  const html=fs.readFileSync(asset,'utf8');
  const scope={crypto:crypto.webcrypto,TextEncoder,TextDecoder,Date};
  vm.runInNewContext(html.match(/<script id="field-core">([\s\S]*?)<\/script>/)[1],scope);
  return scope.Field;
}
function folder(t) {
  const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'awb-field-'));
  t.after(()=>{assert.equal(path.dirname(fs.realpathSync(root)),base);assert.ok(path.basename(root).startsWith('awb-field-'));fs.rmSync(root,{recursive:true,force:true});});
  return root;
}
const event=(source,text,status='ok')=>({source,text,status,at:Date.now()});
const pack=(extra={})=>offline().pack({scenario:'black',kind:'incident',events:[event('observation','Display is dark')],authorized:[],...extra});

test('AC28-1: all six guides generate verifiable offline packages without devices, explicit denial and partial evidence',async()=>{
  const field=offline();
  assert.deepEqual(Object.keys(field.guides).sort(),['app','black','boot','freeze','serial','wifi']);
  for(const scenario of Object.keys(field.guides)) {
    const received=core().parsePackage(await pack({scenario}));
    assert.equal(received.scenario,scenario);
    assert.equal(received.events[0].source,'observation');
    assert.ok(received.missing.length);
  }
  for(const status of ['denied','unavailable','space','cancelled']){
    const received=core().parsePackage(await pack({authorized:['serial'],events:[event('observation','already captured'),event('serial','',status)]}));
    assert.equal(received.events[0].text,'already captured');
    assert.equal(received.events[1].status,status);
  }
  assert.equal(field.available(1,2000),false);
  assert.equal(field.available(5000000,2000),true);
});
test('AC28-2: offline assistant has no remote API or serial writes; unchecked or sensitive material removed before preview and export',async()=>{
  const html=fs.readFileSync(asset,'utf8');
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/electronAPI|ipcRenderer|\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|\.writable|\.getWriter\(|\beval\(|<script src=/i);
  const raw=await pack({events:[event('observation','account=alice password=honey 密码：中文口令'),event('log','DO_NOT_SEND')]});
  assert.doesNotMatch(raw,/alice|honey|中文口令|DO_NOT_SEND/);
  const field=offline();
  for(const source of ['shell','flash','unlock','root','remote','network']){
    await assert.rejects(field.pack({scenario:'black',kind:'incident',authorized:[source],events:[event(source,'anything')]}));
  }
  const parsed=JSON.parse(raw);parsed.payload.command='any';
  parsed.sha256=crypto.createHash('sha256').update(JSON.stringify(parsed.payload)).digest('hex');
  assert.throws(()=>core().parsePackage(JSON.stringify(parsed)));
});
test('AC28-3: cross-directory receive, duplicate import, local draft, baseline, explicit retest and supplement association',async t=>{
  const directory=folder(t),source=folder(t);
  const raw=await pack();
  const file=path.join(source,'incident.awbfield');
  fs.writeFileSync(file,raw);
  const make=()=>core().createInbox({directory,readTask:id=>({id,status:'failed',scriptName:'test'})});
  const first=await make().receive(file);
  await assert.rejects(make().receive(path.join(source,'missing.awbfield')),/现场材料不可用/);
  const again=await make().receive(file);
  assert.equal(again.duplicate,true);
  assert.equal(first.caseId,again.caseId);
  const initial=await make().draft(first.caseId);
  assert.equal((await make().draft(first.caseId)).id,initial.id);
  assert.equal((await make().list()).length,1);
  fs.writeFileSync(file,await pack({kind:'supplement',caseId:first.caseId,authorized:['log'],events:[event('log','repro failure')]}));
  await make().receive(file);
  const merged=await make().open(first.caseId);
  assert.equal(merged.events.length,2);
  assert.equal(merged.events[1].source,'log');
  fs.writeFileSync(file,await pack({kind:'baseline',events:[event('observation','normal')]}));
  const baseline=await make().receive(file);
  assert.ok((await make().compare(first.caseId,baseline.caseId)).changes.length);
  await assert.rejects(make().retest(first.caseId,'task-7-aa',false));
  assert.equal((await make().retest(first.caseId,'task-7-aa',true)).status,'failed');
  fs.writeFileSync(file,raw.replace('Display is dark','tampered'));
  await assert.rejects(make().receive(file));
  assert.equal((await make().open(first.caseId)).events.length,2);
  assert.ok(fs.existsSync(file));
  assert.ok(fs.readdirSync(path.join(directory,'quarantine')).length);
});
test('field IPC only accepts owning frame and allowlisted actions, never forwards arbitrary device commands',async t=>{
  const owner={isDestroyed:()=>false,webContents:{mainFrame:{}}};
  let route,calls=0;
  const ipc={handle:(name,handler)=>{if(name==='artifacts:field')route=handler;}};
  core().registerField(ipc,{directory:folder(t),getMainWindow:()=>owner,dialog:{},createAI:()=>calls++});
  for(const action of ['shell','flash','unlock','root','submit','serial','remote','__proto__']){
    const result=await route({sender:owner.webContents,senderFrame:owner.webContents.mainFrame},{action});
    assert.equal(result.ok,false);
  }
  assert.equal((await route({sender:owner.webContents,senderFrame:{}},{action:'list'})).ok,false);
  assert.equal(calls,0);
});

test('desktop helper export is byte-identical and AI handoff requires a separate explicit text-only choice',async t=>{
  const directory=folder(t),destination=folder(t),source=path.join(destination,'local.awbfield');
  fs.writeFileSync(source,await pack());
  const output=path.join(destination,'assistant.html');
  const owner={webContents:{mainFrame:{}},isDestroyed:()=>false};
  const event={sender:owner.webContents,senderFrame:owner.webContents.mainFrame};
  let invoke;
  const handoffs=[];
  core().registerField({handle:(_channel,fn)=>{invoke=fn;}},{directory,getMainWindow:()=>owner,
    dialog:{showOpenDialog:async()=>({filePaths:[source]}),showSaveDialog:async()=>({filePath:output})},
    createAI:async info=>handoffs.push(info)});
  assert.equal((await invoke(event,{action:'helper'})).ok,true);
  assert.deepEqual(fs.readFileSync(output),fs.readFileSync(asset));
  const result=await invoke(event,{action:'receive'});
  const caseId=result.value.caseId;
  assert.equal((await invoke(event,{action:'ai',caseId})).ok,false);
  assert.equal(handoffs.length,0);
  assert.equal((await invoke(event,{action:'ai',caseId,authorized:true})).ok,true);
  assert.equal(handoffs.length,1);
  assert.equal(handoffs[0].origin,'artifact');
  assert.match(handoffs[0].text,/Display is dark/);
  assert.doesNotMatch(handoffs[0].text,/image\/png|awbfield|data:/);
});
