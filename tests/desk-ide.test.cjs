const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createIde, preflight } = require('../electron/lib/desk-ide.cjs');
const { stackLocations } = require('../electron/lib/desk-ide-index.cjs');

async function setup(t) {
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'desk-ide-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const project=path.join(dir,'project with spaces');
  const source=path.join(project,'app','src','main','java','com','sample','MainActivity.kt');
  for(const file of [source,path.join(project,'lib','MainActivity.kt'),path.join(project,'build','MainActivity.kt'),path.join(project,'src','diagnose.ts')]){
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,'line');
  }
  const note=path.join(dir,'manual.txt');
  const calls=[], choice=[];
  for(const editor of ['Code.exe','studio64.exe','other.exe'])await fs.writeFile(path.join(dir,editor),'fixture only');
  const options={settings:path.join(dir,'settings.json'),choose:async editor=>{
    choice.push(editor);
    return editor?path.join(dir,editor):project;
  },start:async(...args)=>{calls.push(args);},exportTo:async()=>note};
  return {dir,project,source,note,calls,choice,options,handle:createIde(options)};
}

test('stack parser accepts JVM, JS and local diagnostics; never treats stack paths or URIs as executable arguments',()=>{
  const frames=stackLocations('at com.sample.Activity$Inner.test(MainActivity.kt:14)\nfile:///C:/project/diagnose.ts:6:17\nat /tmp/wrong.java:0');
  assert.equal(frames.length,2);
  assert.deepEqual(frames[0],{file:'MainActivity.kt',line:14,column:1,segments:['com','sample']});
  assert.equal(frames[1].file,'diagnose.ts');
  assert.equal(frames[1].line,6);
  assert.equal(frames[1].column,17);
  assert.deepEqual(stackLocations('javascript://alert(1)\nfile:///C:/fake.exe:5'),[]);
});

test('only matching local locations can open, ambiguity is preserved, and both IDE choices survive restart',async t=>{
  const h=await setup(t);
  const find=text=>h.handle({action:'find',text});
  const result=await find('at com.sample.MainActivity.render(MainActivity.kt:42)');
  assert.equal(result.matches.length,1);
  const {token}=result.matches[0];
  assert.equal(h.calls.length,0);
  await assert.rejects(h.handle({action:'open',editor:'code',file:h.source,token:'../unknown'}),{code:'STALE'});
  await h.handle({action:'open',editor:'code',token});
  assert.deepEqual(h.calls[0],[path.join(h.dir,'Code.exe'),['--goto',h.source+':42:1']]);
  const ambiguous=await find('MainActivity.kt:2');
  assert.equal(ambiguous.matches.length,2);
  await assert.rejects(h.handle({action:'open',editor:'code',token}),{code:'STALE'});
  const js=await find('diagnose.ts:9:17');
  await h.handle({action:'open',editor:'studio',token:js.matches[0].token});
  assert.deepEqual(h.calls.at(-1),[path.join(h.dir,'studio64.exe'),['--line','9','--column','16',path.join(h.project,'src','diagnose.ts')]]);
  const first=await find('diagnose.ts:1');
  await h.handle({action:'open',editor:'studio',token:first.matches[0].token});
  assert.deepEqual(h.calls.at(-1)[1].slice(0,4),['--line','1','--column','0']);
  assert.deepEqual(h.choice,[null,'Code.exe','studio64.exe']);
  const restart=createIde(h.options);
  await restart({action:'debug',editor:'studio'});
  assert.deepEqual(h.calls.at(-1),[path.join(h.dir,'studio64.exe'),[h.project]]);
  assert.equal(h.choice.length,3);
});

test('no shell paths, expired windows, outside-project links, or overwriting of local notes',async t=>{
  const h=await setup(t);
  const other=path.join(h.dir,'other.exe');
  const unapproved=createIde({...h.options,choose:async()=>other});
  await assert.rejects(unapproved({action:'editor',editor:'code'}),{code:'INVALID'});
  await assert.rejects(h.handle({action:'editor',editor:'other'}),{code:'INVALID'});
  await assert.rejects(h.handle({action:'project'},()=>false),{code:'STALE'});
  const outside=path.join(h.dir,'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'Outside.kt'),'fake');
  await fs.symlink(outside,path.join(h.project,'linked'),'junction');
  assert.deepEqual((await h.handle({action:'find',text:'../outside/Outside.kt:12'})).matches,[]);
  await assert.rejects(h.handle({action:'find',text:'javascript:alert(1)'}),{code:'STACK'});
  assert.equal(h.calls.length,0);
  const request={action:'note',editor:'code',text:'Exception login --password PRIVATE'};
  await h.handle(request);
  assert.deepEqual(h.calls.at(-1)[1],[h.note]);
  assert.doesNotMatch(await fs.readFile(h.note,'utf8'),/PRIVATE/);
  await assert.rejects(h.handle(request),{code:'EEXIST'});
  assert.equal(h.calls.length,1);
});

test('read-only deployment preflight binds each operation and fails closed on target change or invalid package',async()=>{
  const ref={transport:'adb',transportId:9,serverSession:'qa',generation:12};
  const options={deviceId:'qa',packageName:'com.example.demo'};
  const responses=['36','/dev/dm-1 102400 51200 51200 50% /data',
    'Package [com.example.demo]\n versionName=2.0\n flags=[ DEBUGGABLE HAS_CODE ]','159'];
  const calls=[];
  const resolve=(_,binding)=>{
    if(binding)assert.equal(binding.deviceRef,ref);
    return ref;
  };
  const adb=async(args,opts)=>{
    assert.equal(opts.deviceRef,ref);
    calls.push(args);
    return {ok:true,stdout:responses[calls.length-1]};
  };
  const value=await preflight(options,()=>true,{resolve,adb});
  assert.deepEqual(value,{api:36,freeMiB:50,installed:true,debuggable:true,pid:'159',version:'2.0'});
  assert.deepEqual(calls.map(row=>row[3]),['getprop','df','dumpsys','pidof']);
  await assert.rejects(preflight({...options,packageName:'bad;id'},()=>true,{resolve,adb}),{code:'INVALID'});
  await assert.rejects(preflight(options,()=>false,{resolve,adb}),{code:'STALE'});
  assert.equal(calls.length,4);
});

async function debugSetup(t) {
  const h=await setup(t);
  let pid=1421,clock=10,debuggable=true,grant=true,stale=false,mapping='',fail=false,monitor;
  const commands=[],dialogs=[];
  const ref={id:'device',transport:'adb',transportId:7,serverSession:'qa',generation:8};
  const handle=createIde({...h.options,
    resolve:(id,options)=>{
      assert.equal(id,ref.id);
      if(options) {
        assert.equal(options.deviceRef,ref);
        if(stale)throw Object.assign(Error('changed'),{code:'DEVICE_CHANGED'});
      }
      return ref;
    },
    now:()=>clock,
    approve:async value=>{dialogs.push(value);return grant;},
    interval:fn=>{monitor=fn;return {};},
    start:async(...args)=>{if(fail)throw Error('launch failed');return h.options.start(...args);},
    adb:async(args,options)=>{
      commands.push(args.slice(2).join(' '));
      assert.equal(options.deviceRef,ref);
      assert.equal(args[1],'device');
      let stdout;
      switch(commands.at(-1)){
        case 'shell getprop ro.build.version.sdk':stdout='35';break;
        case 'shell df -k /data':stdout='/dev/dm-3 123000 12000 111000 10% /data';break;
        case 'shell dumpsys package com.qa.demo':stdout='Package [com.qa.demo]\n flags=[ '+(debuggable?'DEBUGGABLE':'HAS_CODE')+' ]\n versionName=1';break;
        case 'shell pidof com.qa.demo':stdout=String(pid);break;
        case 'forward tcp:0 jdwp:1421':stdout='49571';mapping='device tcp:49571 jdwp:1421';break;
        case 'forward --list':stdout=mapping;break;
        case 'forward --remove tcp:49571':stdout='';mapping='';break;
        default:throw Error(commands.at(-1));
      }
      return {ok:true,stdout};
    },
  });
  await handle({action:'project'});
  const connect=editor=>handle({action:'attach',deviceId:'device',packageName:'com.qa.demo',editor});
  return {...h,handle,commands,dialogs,connect,monitor:()=>monitor(),
    set pid(value){pid=value;},set granted(v){grant=v;},set debuggable(v){debuggable=v;},set stale(v){stale=v;},
    set mapping(v){mapping=v;},get mapping(){return mapping;},set fail(v){fail=v;},advance:()=>{clock+=601000;}};
}

test('debug sessions attach only after confirmation, generate isolated VS Code profiles, release on process exit',async t=>{
  const h=await debugSetup(t);
  h.debuggable=false;
  await assert.rejects(h.connect('code'),{code:'NOT_DEBUGGABLE'});
  assert.equal(h.dialogs.length,0);
  h.debuggable=true;
  h.granted=false;
  assert.equal((await h.connect('code')).cancelled,true);
  assert.ok(!h.commands.some(cmd=>cmd.startsWith('forward')));
  h.granted=true;
  const status=await h.connect('code');
  assert.equal(status.debug.pid,'1421');
  assert.equal(status.debug.packageName,'com.qa.demo');
  const workspace=h.calls.at(-1)[1][0];
  assert.equal(path.dirname(workspace),h.dir);
  const data=JSON.parse(await fs.readFile(workspace,'utf8'));
  assert.deepEqual(data.folders,[{path:h.project}]);
  assert.deepEqual(data.launch.configurations,[{type:'java',request:'attach',hostName:'127.0.0.1',name:'Veylo 1421',port:49571}]);
  await assert.rejects(h.connect('code'),{code:'BUSY'});
  h.pid=999;
  await h.monitor();
  assert.equal(h.mapping,'');
  assert.equal((await h.handle({action:'status'})).debug,null);
  await assert.rejects(fs.stat(workspace),{code:'ENOENT'});
  await h.handle.close();
});

test('Android Studio temporary config uses allocated port, expires and never removes another process or modified profile',async t=>{
  const h=await debugSetup(t);
  await h.connect('studio');
  const dir=path.join(h.project,'.run');
  const file=path.join(dir,(await fs.readdir(dir))[0]);
  const xml=await fs.readFile(file,'utf8');
  assert.match(xml,/name="PORT" value="49571"/);
  assert.match(xml,/name="HOST" value="127.0.0.1"/);
  assert.deepEqual(h.calls.at(-1)[1],[h.project]);
  h.advance();
  await h.monitor();
  assert.equal(h.mapping,'');
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  await h.connect('studio');
  const edited=path.join(dir,(await fs.readdir(dir))[0]);
  await fs.appendFile(edited,'user edits');
  h.mapping='device tcp:49571 jdwp:289';
  await h.handle({action:'detach'});
  assert.equal(h.mapping,'device tcp:49571 jdwp:289');
  assert.match(await fs.readFile(edited,'utf8'),/user edits/);
  await h.handle.close();
});

test('launch failures, target changes and app shutdown cannot leave an authorized debugger active',async t=>{
  const h=await debugSetup(t);
  h.stale=true;
  await assert.rejects(h.connect('studio'),{code:'DEVICE_CHANGED'});
  assert.equal(h.mapping,'');
  h.stale=false;
  h.fail=true;
  await assert.rejects(h.connect('studio'),/launch failed/);
  assert.equal(h.mapping,'');
  h.fail=false;
  await h.connect('code');
  await h.handle.close();
  assert.equal(h.mapping,'');
  await assert.rejects(h.connect('code'),{code:'BUSY'});
});
