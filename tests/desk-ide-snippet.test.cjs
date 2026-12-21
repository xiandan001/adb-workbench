const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { sourceSnippet,logContext } = require('../electron/lib/desk-ide-snippet.cjs');

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'desk-context-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(tmp,'Android project');
  await fs.mkdir(path.join(root,'src'),{recursive:true});
  const file = path.join('src','App.kt');
  return {tmp,root,file,target:path.join(root,file)};
}

test('snippet preserves original one-based locations and masks secrets starting outside the window',async t=>{
  const {root,file,target} = await fixture(t);
  const rows = Array.from({length:60},(_,i)=>'source '+(i+1));
  rows[10] = '-----BEGIN RSA PRIVATE KEY-----';
  rows[18] = 'NEVER_EXPOSE_KEY';
  rows[19] = '-----END RSA PRIVATE KEY-----';
  rows[24] = 'val password = "NEVER_EXPOSE_PASSWORD"';
  rows[29] = 'println("示例")';
  await fs.writeFile(target,rows.join('\r\n')+'\r\n');
  const result = await sourceSnippet(root,{file,line:30,column:8});
  assert.deepEqual({...result,text:''},{file,line:30,start:18,end:42,text:''});
  assert.equal(result.text.split('\n').length,25);
  assert.match(result.text,/^30: println\("示例"\)$/m);
  assert.doesNotMatch(result.text,/NEVER_EXPOSE|source 17|source 43/);
  assert.equal((await sourceSnippet(root,{file,line:1})).start,1);
  assert.equal((await sourceSnippet(root,{file,line:60})).end,60);
  await assert.rejects(sourceSnippet(root,{file,line:61}),{code:'SOURCE'});
});

test('snippet denies path traversal, absolute paths, links and invalid input',async t=>{
  const {tmp,root,file,target} = await fixture(t);
  const outside = path.join(tmp,'outside');
  await fs.mkdir(outside);
  const secret = path.join(outside,'Secret.java');
  await fs.writeFile(secret,'private');
  await fs.symlink(outside,path.join(root,'link'),'junction');
  await fs.link(secret,target);
  for (const name of [file,secret,'../outside/Secret.java','link/Secret.java','src/App.kt:alt.kt','config.json']) {
    await assert.rejects(sourceSnippet(root,{file:name,line:1}),{code:'SOURCE'});
  }
  await assert.rejects(sourceSnippet(root,{file,line:0}),{code:'SOURCE'});
});

test('skip binary and excessive files, invalid UTF-8 and giant source lines',async t=>{
  const {root,file,target} = await fixture(t);
  for (const data of [Buffer.from([255,1]),'hello\0world','a'.repeat(4097),'a\n'.repeat(1024*1024+1)]) {
    await fs.writeFile(target,data);
    await assert.rejects(sourceSnippet(root,{file,line:1}),{code:'SOURCE'});
  }
});

function logs() {
  const ref = {id:'test',transport:'adb',transportId:7,serverSession:'qa',generation:2};
  const calls = [], control = new AbortController();
  const config = {
    calls,ref,control,deviceId:ref.id,packageName:'com.demo',signal:control.signal,
    resolve:(id,binding)=>{
      assert.equal(id,ref.id);
      if (binding) {
        assert.equal(binding.requireBinding,true);
        assert.equal(binding.deviceRef,ref);
        if (config.changed) throw new Error();
      }
      return ref;
    },
    adb:async(args,options)=>{
      calls.push({args,options});
      const stdout = args.includes('pidof') ? '123\n' : args.includes('crash') ? config.crash : config.recent;
      return {ok:!!stdout,stdout};
    },
  };
  return config;
}

test('read-only logcat includes crash causes for dead processes, current PID and exact package only',async()=>{
  const h = logs();
  const row = (pid,text)=>'08-03 09:47:08.124  '+pid+'  988 E AndroidRuntime: '+text;
  h.crash = [
    row(123,'FATAL EXCEPTION: unrelated'),row(123,'Process: com.demo.beta, PID: 123'),
    row(123,'at private.Other(Other.kt:52)'),
    row(999,'FATAL EXCEPTION: main'),row(999,'Process: com.demo:remote, PID: 999'),
    row(999,'Caused by: java.lang.IllegalStateException'),
    row(999,'at com.demo.One.line(One.kt:42)'),
  ].join('\n');
  h.recent = [row(678,'com.demo.other only'),row(123,'visible token=TOP_SECRET'),row(777,'ANR in com.demo')].join('\n');
  const {text,truncated} = await logContext(h);
  assert.equal(truncated,false);
  assert.match(text,/FATAL EXCEPTION: main/);
  assert.match(text,/Caused by/);
  assert.match(text,/One.kt:42/);
  assert.match(text,/visible/);
  assert.match(text,/ANR in com.demo/);
  assert.doesNotMatch(text,/TOP_SECRET|unrelated|private|com.demo.beta|com.demo.other/);
  assert.equal(h.calls.length,3);
  assert.deepEqual(h.calls[0].args,['-s','test','shell','pidof','com.demo']);
  for (const {args,options} of h.calls) {
    assert.equal(options.deviceRef,h.ref);
    assert.equal(options.signal,h.signal);
    assert.ok(options.maxBuffer && options.timeoutMs);
    if (args[2] === 'logcat') assert.ok(args.includes('-d') && args.includes('-t') && !args.includes('-c'));
  }
});

test('bounded log tails keep complete UTF-8 and room for both crashes and recent messages',async()=>{
  const h = logs();
  h.packageName = '';
  h.crash = ('崩溃'.repeat(100)+'\n').repeat(200)+'latest crash';
  h.recent = ('日志'.repeat(100)+'\n').repeat(300)+'latest message';
  const result = await logContext(h);
  assert.ok(result.truncated);
  assert.ok(Buffer.byteLength(result.text) <= 40*1024);
  assert.match(result.text,/latest crash/);
  assert.match(result.text,/latest message$/);
  assert.doesNotMatch(result.text,/\uFFFD/);
  assert.equal(h.calls.length,2);
  assert.ok(h.calls.every(call=>call.args[2]==='logcat'));
});

test('no unfiltered fallback for unmatched package; reject invalid packages and unbound transports',async()=>{
  const h = logs();
  h.packageName = 'not.safe;id';
  await assert.rejects(logContext(h),{code:'LOGS'});
  h.packageName = 'com.demo';
  h.ref.transport = 'hdc';
  await assert.rejects(logContext(h),{code:'OFFLINE'});
  assert.equal(h.calls.length,0);
  h.ref.transport = 'adb';
  h.recent = 'com.demo.other credential';
  await assert.rejects(logContext(h),{code:'LOGS'});
});

test('never release partial logs if device binding changes, owner closes or the operation is cancelled',async()=>{
  for (const interrupt of [h=>{h.changed=true;},h=>{h.owner=false;},h=>h.control.abort()]) {
    const h = logs();
    h.current = ()=>h.owner !== false;
    h.packageName = '';
    let calls = 0;
    h.adb = async ()=>{
      calls++;
      interrupt(h);
      return {ok:true,stdout:'stale logs'};
    };
    await assert.rejects(logContext(h),{code:'STALE'});
    assert.equal(calls,1);
  }
});
