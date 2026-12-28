'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {createLibrary}=require('../electron/lib/desk-ide-library.cjs');
const {snapshot}=require('../electron/lib/desk-ide-batch.cjs');

const destination={repository:'https://example.invalid/svn',parent:'XbhPlatformMiddleWare5.0',subdir:'develop_5.3'};
const name='MiddleWare5.0 大屏端_mg520Release_v5.2.0.apk';
const packageName='com.example.middleware',fscp='https://example.invalid/fscp-api';

async function fixture(t,{client,resources,configured=true}={}){
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'ide-svn-'));
  t.after(async()=>{
    assert.equal(path.dirname(await fs.realpath(root)),parent);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  const bytes=Buffer.from('local APK data');
  const control=new AbortController();
  const job={id:randomUUID(),root,module:':app',variant:'mg520Release',stage:'completed',ended:1000};
  await fs.mkdir(path.join(root,'app'));
  await fs.writeFile(path.join(root,name),bytes);
  job.result=await snapshot({root,moduleDir:'app',items:[job]},{id:job.id,index:0},
    {apk:name,packageName,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')},control.signal);
  const file=path.join(root,job.result.apk),ids=[job.id+':0'];
  const executable=path.join(root,'mock-svn.exe');
  const imports=[],approvals=[];
  let accepted=true;
  const svn={
    client,resources,
    detect:async()=>({...destination,executable,fscp:configured?fscp:''}),
    approve:async data=>{approvals.push(data);return accepted;},
    importFile:async data=>{
      imports.push({...data,bytes:await fs.readFile(data.file)});
      return {revision:123};
    },
  };
  const jobs={load:async()=>{},list:()=>[job],get:id=>id===job.id?job:undefined};
  const run=createLibrary({jobs,svn,settings:path.join(root,'settings.json')});
  const context={config:{root:{file:root}},busy:false,signal:control.signal,guard:()=>control.signal.throwIfAborted()};
  const prepare=(patch={})=>run({op:'svnPrepare',ids,...patch},context);
  const upload=(token,patch={})=>run({op:'svnUpload',ids,token,...destination,message:'import',...patch},context);
  const draft=(token,patch={})=>run({op:'fscpPrepare',ids,token,...patch},context);
  const publish=(token,draft,patch={})=>run({op:'fscpPublish',ids,token,draft,remarks:'发布说明',...patch},context);
  return {file,bytes,executable,imports,approvals,control,context,prepare,upload,draft,publish,consent:value=>{accepted=value;}};
}

test('SVN preparation stays local; confirmation stages the selected snapshot under the original filename',async t=>{
  const h=await fixture(t);
  const forged={file:path.join(path.dirname(h.file),'other.apk'),executable:'other.exe',url:'https://wrong.invalid/'};
  const prepared=await h.prepare(forged);
  assert.equal(prepared.available,true);
  assert.equal(prepared.name,name);
  assert.ok(prepared.token);
  for(const [key,value] of Object.entries(destination))assert.equal(prepared[key],value);
  assert.equal(prepared.executable,undefined);
  assert.equal(prepared.file,undefined);
  assert.equal(h.approvals.length,0);
  assert.equal(h.imports.length,0);
  const result=await h.upload(prepared.token,forged);
  const url=[destination.repository,destination.parent,destination.subdir,encodeURIComponent(name)].join('/');
  assert.equal(result.url,url);
  assert.equal(result.revision,123);
  assert.equal(h.approvals.length,1);
  assert.equal(h.imports.length,1);
  const [staged]=h.imports;
  assert.equal(staged.url,url);
  assert.equal(staged.message,'import');
  assert.equal(staged.executable,h.executable);
  assert.notEqual(staged.file,h.file);
  assert.deepEqual(staged.bytes,h.bytes);
  await assert.rejects(fs.stat(staged.file),{code:'ENOENT'});
  assert.deepEqual(await fs.readFile(h.file),h.bytes);
  await assert.rejects(h.upload(prepared.token));
  assert.equal(h.imports.length,1);
});

test('SVN rejects unknown artifacts and forged approvals before import',async t=>{
  const h=await fixture(t);
  await assert.rejects(h.prepare({ids:[h.file]}));
  await assert.rejects(h.prepare({ids:[]}));
  await assert.rejects(h.upload(randomUUID()));
  const {token}=await h.prepare();
  await assert.rejects(h.upload(token,{ids:[randomUUID()+':0']}));
  assert.equal(h.imports.length,0);
  assert.equal(h.approvals.length,0);
});

for(const scenario of ['missing','replaced with same-size bytes']){
  test('SVN cannot upload an APK '+scenario+' after preparation',async t=>{
    const h=await fixture(t);
    const {token}=await h.prepare();
    if(scenario==='missing')await fs.rename(h.file,h.file+'.moved');
    else await fs.writeFile(h.file,Buffer.alloc(h.bytes.length,1));
    await assert.rejects(h.upload(token));
    assert.equal(h.imports.length,0);
  });
}

test('SVN disallows embedded credentials, ambiguous URLs and traversal in repository and folder fields',async t=>{
  const h=await fixture(t);
  for(const patch of [
    {repository:'file:///tmp/repository'},
    {repository:'https://user:secret@example.invalid/svn'},
    {repository:destination.repository+'?arg=value'},
    {repository:destination.repository+'#fragment'},
    {repository:destination.repository+'/../outside'},
    {repository:destination.repository+'/%2e%2e/outside'},
    {parent:'../outside'},{parent:'..\\outside'},
    {subdir:'..'},{subdir:'/absolute'},{subdir:'C:\\absolute'},
  ]){
    const {token}=await h.prepare();
    await assert.rejects(h.upload(token,patch),JSON.stringify(patch));
  }
  assert.equal(h.imports.length,0);
  assert.equal(h.approvals.length,0);
});

test('SVN never imports after declining confirmation, while busy, or after cancellation',async t=>{
  const h=await fixture(t);
  h.consent(false);
  assert.equal((await h.upload((await h.prepare()).token)).cancelled,true);
  h.consent(true);
  const pending=await h.prepare();
  h.context.busy=true;
  await assert.rejects(h.upload(pending.token),{code:'BUSY'});
  h.context.busy=false;
  const cancelled=await h.prepare();
  h.control.abort();
  await assert.rejects(h.upload(cancelled.token));
  assert.equal(h.imports.length,0);
});

async function workflow(t,{withArchive=true,failOnce=false,configured=true,failPack=false}={}){
  const calls=[],sent=[],archive=withArchive?new Blob(['project resources']):null;
  const h=await fixture(t,{
    configured,
    client:{
      lastCommit:async data=>{calls.push(['lookup',data]);return 'abc1234';},
      gitChanges:async data=>{calls.push(['git',data]);return {commitId:'def5678',remarks:'原始摘要'};},
      publish:async data=>{
        sent.push(data);
        if(failOnce&&sent.length===1)throw Object.assign(Error('offline'),{code:'FSCP_NETWORK'});
        return true;
      },
    },
    resources:async data=>{
      calls.push(['resources',data]);
      if(failPack)throw Object.assign(Error('pack failed'),{code:'FSCP_RESOURCES'});
      return {name:'资源.zip',archive,bytes:archive?.size||0,files:archive?['res/logo.png']:[]};
    },
  });
  const prepared=await h.prepare();
  assert.equal(prepared.packageName,packageName);
  assert.equal(prepared.fscpConfigured,configured);
  assert.equal(Object.hasOwn(prepared,'fscp'),false);
  assert.ok(!JSON.stringify(prepared).includes(fscp));
  assert.equal(calls.length+h.approvals.length+h.imports.length+sent.length,0);
  await assert.rejects(h.draft(prepared.token),{code:'STALE'});
  const {token,url}=await h.upload(prepared.token);
  assert.deepEqual(h.approvals.map(row=>row.kind),['svn']);
  assert.equal(calls.length+sent.length,0);
  await assert.rejects(h.draft(prepared.token),{code:'STALE'});
  return {...h,token,url,sent,calls,archive};
}

test('FSCP uses only the verified SVN receipt and host metadata, with separate publish approval',async t=>{
  const h=await workflow(t);
  const spoof={svnUrl:'https://wrong.invalid/x.apk',appPackage:'com.forged',commitId:'bad1234',
    base:'https://wrong.invalid/',name:'other.zip',archive:new Blob(['wrong bytes'])};
  const draft=await h.draft(h.token,spoof);
  assert.deepEqual(h.calls.map(([kind])=>kind),['lookup','git','resources']);
  assert.equal(h.calls[0][1].svnUrl,h.url);
  assert.equal(h.calls[0][1].base,fscp);
  assert.equal(h.calls[1][1].previous,'abc1234');
  assert.equal(h.calls[2][1].packageName,packageName);
  assert.ok(draft.draft);
  assert.deepEqual(draft,{draft:draft.draft,commitId:'def5678',lookupFailed:false,remarks:'原始摘要'});
  assert.equal(h.sent.length,0);
  await assert.rejects(h.publish(h.token,randomUUID()),{code:'STALE'});
  const result=await h.publish(h.token,draft.draft,{...spoof,fscp:spoof.base,attach:false});
  assert.equal(result.published,true);
  assert.equal(result.url,h.url);
  assert.deepEqual(h.approvals.map(row=>row.kind),['svn','publish']);
  assert.deepEqual(h.approvals[1],{kind:'publish',name,svnUrl:h.url,appPackage:packageName,commitId:'def5678'});
  const [posted]=h.sent;
  assert.equal(posted.base,fscp);
  assert.equal(posted.svnUrl,h.url);
  assert.equal(posted.appPackage,packageName);
  assert.equal(posted.commitId,'def5678');
  assert.equal(posted.remarks,'发布说明');
  assert.equal(posted.archive,h.archive);
  assert.equal(posted.name,'资源.zip');
  await assert.rejects(h.publish(h.token,draft.draft),{code:'STALE'});
  assert.equal(h.sent.length,1);
  assert.equal(h.imports.length,1);
  assert.deepEqual(await fs.readFile(h.file),h.bytes);
});

test('FSCP pins the configured service and supports declining publication separately',async t=>{
  const h=await workflow(t);
  await assert.rejects(h.draft(h.token,{fscp:'https://other.invalid/api'}),{code:'FSCP_TARGET'});
  assert.equal(h.calls.length,0);
  h.consent(false);
  const {draft}=await h.draft(h.token);
  assert.equal((await h.publish(h.token,draft)).cancelled,true);
  assert.deepEqual(h.approvals.map(row=>row.kind),['svn','publish']);
  assert.equal(h.sent.length,0);
  h.consent(true);
  await h.publish(h.token,draft);
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].archive,h.archive);
  assert.equal(h.imports.length,1);
});

test('manual FSCP fallback requires lookup approval and accepts no renderer-provided attachments',async t=>{
  const h=await workflow(t,{configured:false,withArchive:false});
  for(const url of [undefined,'file:///tmp/service','https://a:b@example.invalid/','https://example.invalid/api?query=1']){
    await assert.rejects(h.draft(h.token,{fscp:url}),{code:'FSCP_TARGET'});
  }
  h.consent(false);
  assert.equal((await h.draft(h.token,{fscp})).cancelled,true);
  assert.equal(h.approvals.at(-1).kind,'lookup');
  assert.equal(h.calls.length,0);
  h.consent(true);
  const {draft}=await h.draft(h.token,{fscp});
  await h.publish(h.token,draft,{attach:true,archive:new Blob(['forged']),name:'other.zip'});
  assert.deepEqual(h.approvals.map(row=>row.kind),['svn','lookup','lookup','publish']);
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].base,fscp);
  assert.equal(h.sent[0].archive,null);
});

test('FSCP rejects superseded drafts and changes to the prepared APK',async t=>{
  const h=await workflow(t);
  const first=await h.draft(h.token);
  const next=await h.draft(h.token);
  await assert.rejects(h.publish(h.token,first.draft),{code:'STALE'});
  await assert.rejects(h.publish(h.token,next.draft,{remarks:'   '}),{code:'INVALID'});
  await fs.writeFile(h.file,Buffer.alloc(h.bytes.length,1));
  await assert.rejects(h.publish(h.token,next.draft),e=>['STALE','APK_CHANGED'].includes(e.code));
  assert.equal(h.sent.length,0);
  assert.equal(h.imports.length,1);
});

test('FSCP expires publication consent after 30 minutes',async t=>{
  const h=await workflow(t);
  const {draft}=await h.draft(h.token);
  const later=Date.now()+31*60*1000;
  t.mock.method(Date,'now',()=>later);
  await assert.rejects(h.publish(h.token,draft),{code:'STALE'});
  assert.deepEqual(h.approvals.map(row=>row.kind),['svn']);
  assert.equal(h.sent.length,0);
});

test('resource packaging failure blocks FSCP publication but preserves the SVN receipt and APK',async t=>{
  const h=await workflow(t,{failPack:true});
  await assert.rejects(h.draft(h.token),{code:'FSCP_RESOURCES'});
  await assert.rejects(h.publish(h.token,randomUUID()),{code:'STALE'});
  assert.equal(h.sent.length,0);
  assert.deepEqual(h.approvals.map(row=>row.kind),['svn']);
  assert.equal((await h.prepare()).uploaded.url,h.url);
  assert.equal(h.imports.length,1);
  assert.deepEqual(await fs.readFile(h.file),h.bytes);
});

test('retrying FSCP after network failure reuses the SVN receipt, never re-importing the APK',async t=>{
  const h=await workflow(t,{failOnce:true});
  const {draft}=await h.draft(h.token);
  await assert.rejects(h.publish(h.token,draft),{code:'FSCP_NETWORK'});
  const resumed=await h.prepare();
  assert.equal(resumed.uploaded.url,h.url);
  assert.equal(resumed.uploaded.revision,123);
  await assert.rejects(h.publish(h.token,draft),{code:'STALE'});
  const next=await h.draft(resumed.token);
  await h.publish(resumed.token,next.draft);
  assert.deepEqual(h.sent.map(data=>data.svnUrl),[h.url,h.url]);
  assert.deepEqual(h.approvals.map(row=>row.kind),['svn','publish','publish']);
  assert.equal(h.imports.length,1);
  assert.deepEqual(await fs.readFile(h.file),h.bytes);
});
