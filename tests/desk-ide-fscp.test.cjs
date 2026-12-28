'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const childProcess=require('node:child_process');
const {lastCommit,publish,gitChanges}=require('../electron/lib/desk-ide-fscp.cjs');
const detect=require('../electron/lib/desk-ide-svn-detect.cjs');

const appPackage='com.example.demo',svnUrl='https://example.invalid/svn/中文/版本%201.apk';
const commitId='c1234ab',remarks='修复大屏显示 & 触控';

async function fixture(t,reply){
  const calls=[];
  const server=http.createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    calls.push({method:req.method,url:req.url,headers:req.headers,body:Buffer.concat(chunks)});
    reply(res,calls.length);
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  return {calls,input:{base:'http://127.0.0.1:'+server.address().port+'/fscp-api/',appPackage,svnUrl}};
}

test('FSCP uses the plugin form fields and endpoint, with optional streamed ZIP attachment',async t=>{
  const {input,calls}=await fixture(t,(res,n)=>res.end(JSON.stringify({code:n%2?'0':0,data:n===1?null:commitId})));
  assert.equal(await lastCommit(input),'');
  assert.equal(await lastCommit(input),commitId);
  const name='大屏 变更.zip',bytes=Buffer.from([80,75,3,4,0,1,255]);
  const params={...input,commitId,remarks};
  assert.equal(await publish(params),true);
  assert.equal(await publish({...params,archive:new Blob([bytes],{type:'application/zip'}),name}),true);
  assert.equal(calls.length,4);
  for(const [index,{url,method,headers,body}] of calls.entries()){
    assert.equal(url,'/fscp-api/appSvnVersion/appSvnFileUpload');
    assert.equal(method,'POST');
    assert.equal(headers.source,'APP');
    assert.equal(headers.authorization,undefined);
    if(index<2){
      assert.match(headers['content-type'],/^application\/x-www-form-urlencoded/);
      assert.deepEqual(Object.fromEntries(new URLSearchParams(body.toString())),{appPackage,isGetCommit:'true',svnUrl});
    }else{
      assert.match(headers['content-type'],/^multipart\/form-data;/);
      const form=await new Response(body,{headers}).formData();
      const {file,...fields}=Object.fromEntries(form);
      assert.deepEqual(fields,{appPackage,isGetCommit:'false',svnUrl,commitId,remarks});
      if(index===2)assert.equal(file,undefined);
      else{
        assert.equal(file.name,name);
        assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
      }
    }
  }
});

test('FSCP rejects redirects, oversized and malformed replies, invalid revisions and application errors without leaking details',async t=>{
  const replies=[
    res=>res.writeHead(307,{Location:'/unexpected'}).end(),
    res=>res.writeHead(400).end('private detail'),
    res=>res.end('{"code":"0","data":"abcdef0","extra":"'+'x'.repeat(65536)+'"}'),
    res=>res.end('private detail'),
    res=>res.end('{"code":1,"message":"private detail"}'),
    res=>res.end('{"code":0,"data":"--option"}'),
    res=>res.end('{"code":0,"data":"abcdef"}'),
    res=>res.end('{"code":0,"data":"'+'a'.repeat(65)+'"}'),
  ];
  const {input,calls}=await fixture(t,(res,n)=>(replies[n-1]||replies[1])(res));
  for(const _ of replies)await assert.rejects(lastCommit(input),{code:'FSCP_REJECTED',message:'FSCP_REJECTED'});
  assert.equal(calls.length,replies.length);
  assert.ok(calls.every(({url})=>url.endsWith('/appSvnFileUpload')));
});

test('FSCP distinguishes network failure, timeout and caller cancellation',async t=>{
  const entered=Promise.withResolvers();
  const {input}=await fixture(t,(res,n)=>{
    if(n===1)return res.destroy();
    if(n===2)entered.resolve();
    res.write('{"code":');
  });
  await assert.rejects(lastCommit(input),{code:'FSCP_NETWORK'});
  const control=new AbortController();
  const pending=lastCommit({...input,signal:control.signal});
  await entered.promise;
  control.abort();
  await assert.rejects(pending,{code:'STALE'});
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',()=>timeout(80));
  await assert.rejects(lastCommit(input),{code:'FSCP_NETWORK'});
});

async function gitFixture(t){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'ide-fscp-'));
  t.after(async()=>{
    assert.equal(path.dirname(await fs.realpath(root)),parent);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  await fs.mkdir(path.join(root,'.git'));
  const calls=[],git=path.join(parent,'mock-bin','git');
  const fake={git,head:commitId,subjects:remarks};
  t.mock.method(detect,'findCommand',async()=>fake.git);
  t.mock.method(childProcess,'execFile',(exe,args,options,done)=>{
    calls.push({exe,args,options});
    if(args.includes('--pretty=format:%h'))done(null,fake.head);
    else done(fake.unavailable?Error('private path'):null,fake.subjects);
  });
  return {calls,fake,run:(previous,signal)=>gitChanges({root,previous,signal})};
}

test('Git reads bounded local subjects, uses the latest when unchanged and redacts before clipping',async t=>{
  const {calls,fake,run}=await gitFixture(t);
  for(const previous of ['',commitId]){
    assert.deepEqual(await run(previous),{commitId,remarks});
    assert.ok(calls.at(-1).args.includes('-1'));
  }
  fake.subjects='新功能\npassword=private1\nBearer private2\nsecret: private3\n'+'📦'.repeat(1200);
  const result=await run('0123456');
  assert.equal(result.commitId,commitId);
  assert.match(result.remarks,/^新功能/);
  assert.doesNotMatch(result.remarks,/private/);
  assert.ok(result.remarks.length<=2000&&result.remarks.isWellFormed());
  assert.ok(calls.at(-1).args.includes('0123456..'+commitId));
  assert.ok(calls.at(-1).args.includes('-50'));
  for(const {exe,args,options} of calls){
    assert.equal(exe,fake.git);
    assert.equal(options.shell,false);
    assert.equal(options.env.GIT_ALLOW_PROTOCOL,'');
    assert.equal(options.env.GIT_NO_LAZY_FETCH,'1');
    assert.equal(options.env.GIT_OPTIONAL_LOCKS,'0');
    assert.equal(options.env.GIT_TERMINAL_PROMPT,'0');
    assert.ok(args.includes('log'));
  }
});

test('Git never evaluates invalid remote revisions and allows editing when a historical range is unavailable',async t=>{
  const {calls,fake,run}=await gitFixture(t);
  assert.deepEqual(await run('--bad-option'),{commitId,remarks:''});
  assert.equal(calls.length,1);
  assert.ok(!calls[0].args.includes('--bad-option'));
  fake.unavailable=true;
  assert.deepEqual(await run('abcdef0'),{commitId,remarks:''});
  fake.head='private error';
  await assert.rejects(run(),{code:'FSCP_GIT',message:'FSCP_GIT'});
  fake.git='';
  await assert.rejects(run(),{code:'FSCP_GIT'});
  await assert.rejects(run('',AbortSignal.abort()),{code:'STALE'});
});
