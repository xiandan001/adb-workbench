'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {once}=require('node:events');
const {listDebugProcesses}=require('../electron/lib/desk-ide-process.cjs');
const {createDebugSessions}=require('../electron/lib/desk-ide-debug.cjs');

const ref={id:'fixture',transport:'adb',transportId:7,serverSession:'fixture-session'};
const target={deviceId:ref.id,current:()=>true,resolve(id,options){
  assert.equal(id,ref.id);
  if(options)assert.deepEqual(options,{deviceRef:ref,requireBinding:true});
  return ref;
}};
const output=stdout=>({ok:true,stdout});

test('JDWP picker intersects both snapshots and returns only main processes valid for preflight',async()=>{
  const calls=[];
  const rows=await listDebugProcesses({...target,adb:async(args,opts)=>{
    assert.equal(opts.deviceRef,ref);
    assert.equal(opts.isCancelled(),false);
    calls.push(args);
    return args[2]==='jdwp'?output('* daemon started successfully *\r\n53\n54\n55\n0\n57\n58\n53\n59\n42\n60\n')
      :output(' PID NAME\n 53 com.zed\n54 com.zed:service\n55 bad;command\n0 com.zero\n56 com.missing\n'+
        ' 57 com.extra args\n58 system_server\n59 /system/bin/app_process\n42 com.alpha\n53 com.zed\n60 com.'+'x'.repeat(200));
  }});
  assert.deepEqual(calls,[['-s','fixture','jdwp'],['-s','fixture','shell','ps','-A','-o','PID,NAME']]);
  assert.deepEqual(rows,[{pid:'42',packageName:'com.alpha'},{pid:'53',packageName:'com.zed'}]);
  assert.deepEqual(await listDebugProcesses({...target,adb:async args=>{
    assert.equal(args[2],'jdwp');return output('');
  }}),[]);
});

test('JDWP picker rejects unbound devices, cancelled operations and stale process lists',async()=>{
  const list=options=>listDebugProcesses({...target,adb:assert.fail,...options});
  await assert.rejects(list({deviceId:''}),{code:'INVALID'});
  await assert.rejects(list({resolve:()=>({...ref,transport:'hdc'})}),{code:'OFFLINE'});
  await assert.rejects(list({resolve:()=>({...ref,serverSession:''})}),{code:'OFFLINE'});
  await assert.rejects(list({current:()=>false}),{code:'STALE'});
  await assert.rejects(list({adb:async()=>({ok:false})}),{code:'PROCESS_LIST'});
  const abort=new AbortController();
  await assert.rejects(list({signal:abort.signal,adb:async(args,options)=>{
    assert.equal(args[2],'jdwp');
    assert.equal(options.signal,abort.signal);
    abort.abort();
    assert.equal(options.isCancelled(),true);
    return output('42');
  }}),{code:'STALE'});
  let replaced=false;
  await assert.rejects(list({resolve(id,options){
    if(replaced&&options?.requireBinding)throw Object.assign(Error(),{code:'DEVICE_CHANGED'});
    return target.resolve(id,options);
  },adb:async args=>{
    if(args[2]==='jdwp')return output('42');
    replaced=true;return output('42 com.alpha');
  }}),{code:'DEVICE_CHANGED'});
});

async function session(t,port,readSockets) {
  const directory=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'desk-socket-test-'));
  let tick,clock=0,mapping='fixture tcp:'+port+' jdwp:42';
  const commands=[];
  const debug=createDebugSessions({directory,resolve:target.resolve,readSockets,approve:async()=>true,
    start:async()=>{},interval:fn=>{tick=fn;return {};},now:()=>clock,adb:async(args,opts)=>{
      assert.equal(opts.deviceRef,ref);
      const command=args.slice(2).join(' ');
      commands.push(command);
      if(command==='shell pidof com.alpha')return output('42');
      if(command==='forward tcp:0 jdwp:42')return output(String(port));
      if(command==='forward --list')return output(mapping);
      if(command==='forward --remove tcp:'+port)return output('');
      assert.fail(command);
    }});
  t.after(async()=>{await debug.close();await fs.rmdir(directory);});
  const result=await debug.attach({deviceId:ref.id,packageName:'com.alpha',editor:'code',root:directory,
    ref,check:{installed:true,debuggable:true,pid:'42'},verifyFiles:async()=>{}},target.current);
  assert.equal(result.debug.connection,'unknown');
  return {debug,commands,expire(){clock+=600001;},replace(){mapping='fixture tcp:'+port+' jdwp:101';},
    async monitor(){await tick();return debug.current()?.connection;}};
}

test('only a loopback connection to the verified listening socket counts; reassignment stops observation',async t=>{
  const listener=' TCP 127.0.0.1:4850 0.0.0.0:0 LISTENING 929\r\n';
  const valid=' TCP 127.0.0.1:4850 127.0.0.1:32001 ESTABLISHED 929\r\n';
  let table=listener+valid.replace('929','100')+valid.replace(':4850',':48501')+
    valid.replace('127.0.0.1:32001','192.0.2.9:32001')+valid.replace('ESTABLISHED','TIME_WAIT');
  const h=await session(t,4850,async()=>{if(!table)throw Error();return table;});
  assert.equal(await h.monitor(),'waiting');
  table=valid;
  assert.equal(await h.monitor(),'unknown');
  table+=listener;
  assert.equal(await h.monitor(),'connected');
  table='';
  assert.equal(await h.monitor(),'unknown');
  table=listener;
  assert.equal(await h.monitor(),'disconnected');
  table+=valid;
  assert.equal(await h.monitor(),'connected');
  h.replace();
  await h.monitor();
  assert.equal(h.debug.current(),null);
  assert.ok(!h.commands.some(command=>command.startsWith('forward --remove')));
});

test('slow socket sampling does not overlap, block expiry, or revive a detached session',async t=>{
  let samples=0,finish;
  const h=await session(t,4850,()=>new Promise(resolve=>{samples++;finish=resolve;}));
  const pending=h.monitor();
  await h.monitor();
  assert.equal(samples,1);
  h.expire();
  await h.monitor();
  assert.equal(h.debug.current(),null);
  finish('');
  await pending;
  assert.equal(h.debug.current(),null);
  assert.equal(h.commands.filter(command=>command==='forward --remove tcp:4850').length,1);
});

test('Windows live loopback listener changes state without probe connections',{skip:process.platform!=='win32'},async t=>{
  const server=net.createServer();
  let clients=0;
  server.on('connection',()=>clients++);
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const {port}=server.address();
  const h=await session(t,port);
  assert.equal(await h.monitor(),'waiting');
  const accepted=once(server,'connection');
  const client=net.connect(port,'127.0.0.1');
  t.after(()=>client.destroy());
  const [peer]=await accepted;
  assert.equal(await h.monitor(),'connected');
  const closed=once(peer,'close');
  client.end();
  await closed;
  assert.equal(await h.monitor(),'disconnected');
  assert.equal(clients,1);
});
