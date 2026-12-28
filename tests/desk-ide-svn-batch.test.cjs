'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {createLibrary}=require('../electron/lib/desk-ide-library.cjs');
const {snapshot}=require('../electron/lib/desk-ide-batch.cjs');

const name='大屏端 5.3.apk',repository='https://example.invalid/svn';
const secret='fixture-private';
const reject=code=>{throw Object.assign(Error(secret),{code});};

async function fixture(t,{sameProject=false}={}){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-svn-batch-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const control=new AbortController(),{signal}=control;
  const records=[],rows=[];
  for(const [index,channel] of ['alpha','beta','gamma'].entries()){
    const root=path.join(dir,sameProject?'multi':channel),bytes=Buffer.from('APK-'+channel);
    const apk=sameProject?['XbhPlatformMiddleWare_alpha_v1.apk','XbhWhiteBoard_beta_v2.apk','Launcher_gamma_v3.apk'][index]:name;
    await fs.mkdir(path.join(root,'app'),{recursive:true});
    await fs.writeFile(path.join(root,apk),bytes);
    const packageName='com.example.'+channel;
    const job={id:randomUUID(),root,module:':app',variant:channel+'Release',flavor:channel,
      stage:'completed',ended:1000+index,lines:[secret]};
    job.result=await snapshot({root,moduleDir:'app',items:[job]},{id:job.id,index:0},
      {apk,packageName,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')},signal);
    records.push(job);
    const parent=sameProject?['XbhPlatformMiddleWare5.0','XbhWhiteBoard4.0','Launcher'][index]:'Project'+index;
    const subdir=sameProject?'develop_5.3':'develop_'+channel;
    const url=[repository,parent,subdir,encodeURIComponent(apk)].join('/');
    const target={id:job.id+':0',repository,parent,subdir};
    rows.push({target,packageName,root,bytes,channel,url,file:path.join(root,job.result.apk),
      executable:path.join(root,secret+'-svn.exe'),fscp:'https://'+channel+'.invalid/'+secret});
  }
  const approvals=[],imports=[],published=[],lookups=[],probes=[],packs=[];
  const failUpload=new Set(),failPublish=new Set();
  const byRoot=root=>rows.find(row=>row.root===root);
  let accepted=true;
  const svn={
    detect:async({root,apk})=>{
      probes.push({root,apk});
      const {target,executable,fscp}=byRoot(root);
      return {...target,executable,fscp,parent:rows.find(row=>row.root===root&&path.basename(row.file)===apk).target.parent};
    },
    approve:async data=>{approvals.push(data);return accepted;},
    importFile:async({file,url,executable})=>{
      imports.push({file,url,executable,bytes:await fs.readFile(file)});
      if(failUpload.delete(url))reject('SVN_NETWORK');
      return {revision:101};
    },
    client:{
      lastCommit:async data=>{lookups.push(data);return '1234abc';},
      gitChanges:async({root})=>({commitId:'abc1234',remarks:byRoot(root).channel}),
      publish:async data=>{
        published.push(data);
        if(failPublish.delete(data.svnUrl))reject('FSCP_NETWORK');
        return true;
      },
    },
    resources:async data=>{
      packs.push(data);
      return {archive:new Blob([secret]),name:secret+'.zip'};
    },
  };
  const jobs={load:async()=>{},list:()=>records,get:id=>records.find(job=>job.id===id)};
  const run=createLibrary({jobs,svn,settings:path.join(dir,'settings.json')});
  const context={signal,guard:()=>signal.throwIfAborted(),busy:false};
  const items=rows.map(row=>row.target);
  const prepare=(ids=items.map(item=>item.id))=>run({op:'svnBatchPrepare',ids},context);
  const batch=(token,mode,patch={})=>run({op:'svnBatchRun',mode,token,items,...patch},context);
  return {rows,items,context,approvals,imports,published,lookups,prepare,batch,failUpload,failPublish,control,probes,packs,
    consent:value=>{accepted=value;}};
}

function publicOnly(result){
  assert.doesNotMatch(JSON.stringify(result),/fixture-private|"(?:executable|archive|file|password|storePassword|keyPassword|fscp)"\s*:/);
}


test('batch preparation resolves each project locally and one confirmation uploads the verified copies',async t=>{
  const h=await fixture(t);
  const prepared=await h.prepare();
  assert.ok(prepared.token);
  publicOnly(prepared);
  assert.equal(h.approvals.length+h.imports.length+h.lookups.length+h.published.length,0);
  assert.deepEqual(prepared.items.map(({id,name,channel,packageName,repository,parent,subdir})=>
    ({id,name,channel,packageName,repository,parent,subdir})),
    h.rows.map(({target,channel,packageName})=>({...target,name,channel,packageName})));
  const forged={file:h.rows[1].file,executable:'other.exe',url:'https://wrong.invalid/',name:'other.apk'};
  const result=await h.batch(prepared.token,'upload',{items:h.items.map(item=>({...item,...forged}))});
  publicOnly(result);
  assert.deepEqual(h.approvals.map(({kind,mode,items})=>[kind,mode,items.length]),[['batch','upload',3]]);
  assert.equal(h.lookups.length+h.published.length,0);
  assert.equal(h.imports.length,3);
  assert.deepEqual(result.items.map(({id,url,uploaded,published})=>({id,url,uploaded,published})),
    h.rows.map(({target,url})=>({id:target.id,url,uploaded:true,published:false})));
  for(const row of h.rows){
    const staged=h.imports.find(item=>item.url===row.url);
    assert.equal(staged.executable,row.executable);
    assert.equal(path.basename(staged.file),name);
    assert.notEqual(staged.file,row.file);
    assert.deepEqual(staged.bytes,row.bytes);
    await assert.rejects(fs.stat(staged.file),{code:'ENOENT'});
    assert.deepEqual(await fs.readFile(row.file),row.bytes);
  }
});


test('one project probe preserves per-APK parents and per-channel resource selection',async t=>{
  const h=await fixture(t,{sameProject:true});
  const {token,items}=await h.prepare();
  assert.equal(h.probes.length,1);
  assert.deepEqual(items.map(({name,parent,subdir})=>[name,parent,subdir]),
    h.rows.map(row=>[path.basename(row.file),row.target.parent,row.target.subdir]));
  const result=await h.batch(token,'publish',{items:items.map(({id,repository,parent,subdir})=>
    ({id,repository,parent,subdir,channel:'spoof',variant:'spoofDebug',packageName:'com.forged'}))});
  assert.ok(result.items.every(row=>row.published));
  assert.deepEqual(h.imports.map(row=>row.url),h.rows.map(row=>row.url));
  assert.deepEqual(h.packs.map(({root,packageName,channel,variant})=>({root,packageName,channel,variant})),
    h.rows.map(({root,packageName,channel})=>({root,packageName,channel,variant:channel+'Release'})));
});

test('publish retries only the failed stages and does not repeat successful SVN or FSCP requests',async t=>{
  const h=await fixture(t);
  const {token}=await h.prepare();
  const [a,b,c]=h.rows;
  h.failUpload.add(a.url);
  h.failPublish.add(b.url);
  const options={remarks:'联调版本',items:h.items.map(item=>({...item,
    appPackage:'com.forged',svnUrl:'https://wrong.invalid/',commitId:'bad1234',archive:new Blob(['wrong'])}))};
  const first=await h.batch(token,'publish',options);
  publicOnly(first);
  assert.deepEqual(first.items.map(row=>[row.uploaded,row.published]),[[false,false],[true,false],[true,true]]);
  assert.ok(first.items[0].code&&first.items[1].code);
  assert.deepEqual(h.approvals.map(row=>[row.kind,row.mode]),[['batch','publish']]);
  assert.deepEqual(h.published.map(row=>row.svnUrl).sort(),[b.url,c.url].sort());
  assert.equal(h.imports.length,3);
  const second=await h.batch(token,'publish',options);
  publicOnly(second);
  assert.deepEqual(second.items.map(row=>[row.id,row.uploaded,row.published]),
    h.items.map(item=>[item.id,true,true]));
  assert.deepEqual(h.imports.map(row=>row.url).sort(),[a.url,a.url,b.url,c.url].sort());
  assert.deepEqual(h.published.map(row=>row.svnUrl).sort(),[a.url,b.url,b.url,c.url].sort());
  for(const posted of h.published){
    const row=h.rows.find(row=>row.url===posted.svnUrl);
    assert.equal(posted.base,row.fscp);
    assert.equal(posted.appPackage,row.packageName);
    assert.equal(posted.commitId,'abc1234');
    assert.equal(await posted.archive.text(),secret);
  }
});

test('upload then publish uses existing per-item SVN receipts with a single approval per action',async t=>{
  const h=await fixture(t);
  const {token}=await h.prepare();
  await h.batch(token,'upload');
  assert.equal(h.published.length,0);
  const result=await h.batch(token,'publish');
  assert.equal(h.imports.length,3);
  assert.equal(h.published.length,3);
  assert.deepEqual(h.approvals.map(row=>row.mode),['upload','publish']);
  assert.ok(result.items.every(row=>row.uploaded&&row.published));
});

test('reopening after upload issues a new token but reuses all verified receipts for publication',async t=>{
  const h=await fixture(t);
  const first=await h.prepare();
  const uploaded=await h.batch(first.token,'upload');
  assert.equal(h.imports.length,h.items.length);
  const reopened=await h.prepare();
  assert.notEqual(reopened.token,first.token);
  assert.deepEqual(reopened.items.map(row=>[row.id,row.uploaded,row.url,row.revision]),
    uploaded.items.map(row=>[row.id,true,row.url,row.revision]));
  await assert.rejects(h.batch(first.token,'publish'),{code:'STALE'});
  const result=await h.batch(reopened.token,'publish');
  assert.ok(result.items.every(row=>row.published));
  assert.deepEqual(h.approvals.map(row=>row.mode),['upload','publish']);
  assert.deepEqual(h.imports.map(row=>row.url),h.rows.map(row=>row.url));
  assert.deepEqual(h.published.map(row=>row.svnUrl),h.rows.map(row=>row.url));
});

test('cancellation between stages returns partial receipts without publishing or importing further rows',async t=>{
  const h=await fixture(t);
  const {token}=await h.prepare();
  const [a,b]=h.rows;
  h.context.report=event=>{
    if(event.id===b.target.id&&event.phase==='prepare')h.control.abort();
  };
  const result=await h.batch(token,'publish');
  assert.equal(result.interrupted,true);
  assert.deepEqual(result.items.map(row=>[row.uploaded,row.published]),[[true,true],[true,false],[false,false]]);
  assert.deepEqual(h.imports.map(row=>row.url),[a.url,b.url]);
  assert.deepEqual(h.lookups.map(row=>row.svnUrl),[a.url]);
  assert.deepEqual(h.published.map(row=>row.svnUrl),[a.url]);
  assert.equal(h.packs.length,1);
});

test('missing or same-size replaced APKs after preparation cannot block a healthy sibling',async t=>{
  const h=await fixture(t);
  const {token}=await h.prepare();
  const [a,b,c]=h.rows;
  await fs.rename(a.file,a.file+'.moved');
  await fs.writeFile(b.file,Buffer.alloc(b.bytes.length,1));
  const result=await h.batch(token,'publish');
  assert.deepEqual(result.items.map(row=>row.uploaded),[false,false,true]);
  assert.ok(result.items[0].code&&result.items[1].code);
  assert.deepEqual(h.imports.map(row=>row.url),[c.url]);
  assert.deepEqual(h.published.map(row=>row.svnUrl),[c.url]);
});


test('invalid IDs, unknown modes, forged tokens and conflicting destinations fail before consent or network',async t=>{
  const h=await fixture(t);
  const [a,b,c]=h.items;
  for(const ids of [[],[a.id,a.id],[a.id,h.rows[0].file]])await assert.rejects(h.prepare(ids));
  const duplicate={...b,repository:a.repository,parent:a.parent,subdir:a.subdir};
  for(const patch of [
    {token:randomUUID()},{mode:'unknown'},{items:[]},{items:[a,a,c]},
    {items:[a,{...b,id:randomUUID()+':0'},c]},
    {items:[a,{...b,parent:'../outside'},c]},
    {items:[a,{...b,repository:'https://user:pass@example.invalid/svn'},c]},
    {items:[a,duplicate,c]},
  ]){
    const {token}=await h.prepare();
    await assert.rejects(h.batch(token,'upload',patch));
  }
  assert.equal(h.approvals.length+h.imports.length+h.lookups.length+h.published.length,0);
});

test('busy batches do not prompt; a declined batch never contacts SVN or FSCP',async t=>{
  const h=await fixture(t);
  const pending=await h.prepare();
  h.context.busy=true;
  await assert.rejects(h.batch(pending.token,'publish'),{code:'BUSY'});
  assert.equal(h.approvals.length,0);
  h.context.busy=false;
  h.consent(false);
  const {token}=await h.prepare();
  assert.equal((await h.batch(token,'publish')).cancelled,true);
  assert.deepEqual(h.approvals.map(row=>row.kind),['batch']);
  assert.equal(h.imports.length+h.lookups.length+h.published.length,0);
});
