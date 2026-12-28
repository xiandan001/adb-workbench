'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {zipSync}=require('fflate');
const {createHash,randomBytes}=require('node:crypto');
const {execFile}=require('node:child_process');
const {createLibrary}=require('../electron/lib/desk-ide-library.cjs');
const {createKeySelection}=require('../electron/lib/desk-ide-key-selection.cjs');
const {tr,withLocale}=require('../electron/lib/localization.cjs');

function apk(version,permission){
  const strings=['manifest','package','com.example','versionCode','uses-permission','name',permission].map(s=>
    Buffer.from([s.length,s.length,...Buffer.from(s),0]));
  const xml=Buffer.alloc(1024);
  let at=0,offset=0;
  const word=n=>{at=xml.writeUInt32LE(n>>>0,at);};
  const header=(type,width,size)=>{word(width<<16|type);word(size);};
  const start=28+4*strings.length;
  header(3,8,0);
  header(1,28,start+strings.reduce((total,s)=>total+s.length,0));
  [strings.length,0,256,start,0].forEach(word);
  for(const bytes of strings){word(offset);offset+=bytes.length;}
  for(const bytes of strings)at+=bytes.copy(xml,at);
  header(0x102,16,76);
  [1,-1,-1,0,20<<16|20,2,0,-1,1,-1,3<<24|8,2,-1,3,-1,16<<24|8,version].forEach(word);
  header(0x102,16,56);
  [1,-1,-1,4,20<<16|20,1,0,-1,5,-1,3<<24|8,6].forEach(word);
  for(const end of [4,0]){
    header(0x103,16,24);
    [1,-1,-1,end].forEach(word);
  }
  xml.writeUInt32LE(at,4);
  return Buffer.from(zipSync({'AndroidManifest.xml':xml.subarray(0,at),'res/drawable/a.png':Buffer.from([version]),
    ['assets/'+version]:Buffer.alloc(version),'classes.dex':Buffer.from([version])},{level:0}));
}

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-library-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const roots=await Promise.all(['alpha','beta'].map(async name=>{
    const root=path.join(dir,name);
    await fs.mkdir(root);
    return root;
  }));
  const history=[];
  for(const [n,root] of roots.entries()){
    const bytes=apk(n+1,n?'android.permission.CAMERA':'android.permission.NFC');
    const result={apk:'build.apk',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
      version:String(n+1),packageName:'com.example',signerSha256:'a'.repeat(64),signerValidFrom:10,signerValidTo:10000};
    await fs.writeFile(path.join(root,result.apk),bytes);
    const row={variant:'freeDebug',flavor:'free',signingConfig:'test',result};
    history.unshift({id:'job-'+n,root,module:':app',ended:1000+n,...(n?{items:[row]}:row)});
  }
  const keysPath=path.join(dir,'test.jks');
  const keys=createKeySelection({chooseKeystore:async()=>keysPath});
  const modules=[{path:':app',signingConfigs:['test']}];
  const shown=[];
  const options={keys,settings:path.join(dir,'config.json'),checkIdentity:async()=>{},reveal:file=>shown.push(file),
    jobs:{load:async()=>{},list:()=>history,get:id=>history.find(job=>job.id===id)},
    getProjects:async()=>roots.map(root=>({root,modules})),plans:{signers:async()=>[]}};
  const config={root:{file:roots[0]}};
  const context={guard:()=>{},signal:new AbortController().signal,config,project:{modules}};
  const run=(op,details={})=>createLibrary(options)({op,...details},context);
  return {run,roots,history,dir,shown,keys,keysPath,context,options,config};
}

test('filters persisted single and batch artifacts and compares real APK resources, versions and permissions',async t=>{
  const {run,roots,shown}=await fixture(t);
  const {items,projects}=await run('artifacts');
  assert.deepEqual(projects,roots.toReversed());
  for(const filter of [{root:roots[0]},{version:'1'},{to:1001},{from:1000,to:1001}]){
    assert.deepEqual((await run('artifacts',{filter})).items,[items[1]]);
  }
  assert.equal((await run('artifacts',{filter:{channel:'Free',signing:'tesT'}})).count,2);
  assert.equal((await run('artifacts',{filter:{signing:'unknown'}})).count,0);
  const ids=items.map(row=>row.id).reverse();
  await run('reveal',{ids:[ids[0]],file:'forged.apk'});
  assert.deepEqual(shown,[path.join(roots[0],'build.apk')]);
  const diff=await run('compare',{ids});
  assert.equal(diff.before.versionCode,'1');
  assert.equal(diff.after.versionCode,'2');
  assert.equal(diff.after.signature,'unsigned');
  assert.equal(diff.before.size,items[1].size);
  assert.notEqual(diff.before.size,diff.after.size);
  assert.deepEqual(diff.removed.names,['android.permission.NFC']);
  assert.deepEqual(diff.granted.names,['android.permission.CAMERA']);
  assert.deepEqual(diff.resources.items.map(x=>x.change).sort(),['added','changed','removed']);
  assert.equal(diff.after.resourceSize-diff.before.resourceSize,1);
});

test('default signing is searchable by the exact displayed label in each UI language',async t=>{
  const {run,history,roots}=await fixture(t);
  history[1].signingConfig='';
  for(const locale of ['zh-CN','zh-TW','en-US','ja-JP','ko-KR']){
    await withLocale(locale,async()=>{
      const {items}=await run('artifacts',{filter:{signing:tr('项目默认签名')}});
      assert.deepEqual(items.map(row=>row.root),[roots[0]]);
    });
  }
});

test('rejects forged, missing, same-size replaced, hardlinked and escaping APK paths',async t=>{
  const {run,roots,history,shown}=await fixture(t);
  const ids=(await run('artifacts')).items.map(row=>row.id);
  await assert.rejects(run('compare',{ids:[ids[0],ids[0]]}),{code:'INVALID'});
  await assert.rejects(run('reveal',{ids:['bogus']}),{code:'STALE'});
  const result=history[1].result;
  const original=path.join(roots[0],result.apk);
  await fs.writeFile(original,Buffer.alloc(result.size));
  await assert.rejects(run('compare',{ids}),{code:'APK_CHANGED'});
  await assert.rejects(run('reveal',{ids:[ids[1]]}),{code:'APK_CHANGED'});
  await fs.link(original,path.join(roots[0],'linked.apk'));
  assert.equal((await run('artifacts')).items[1].issue,'APK_CHANGED');
  result.apk='../beta/build.apk';
  await assert.rejects(run('compare',{ids}),{code:'APK_CHANGED'});
  result.apk='missing.apk';
  const visible=await run('artifacts',{offset:30});
  assert.equal(visible.missing,1);
  assert.equal(visible.offset,0);
  assert.equal(visible.count,1);
  assert.equal(visible.items.length,1);
  assert.equal(visible.bytes,visible.items[0].size);
  await assert.rejects(run('compare',{ids}),{code:'APK_MISSING'});
  assert.deepEqual(shown,[]);
});

test('matches certificates by fingerprint across projects, scopes configurations and redacts plan data',async t=>{
  const {run,roots,keysPath,options}=await fixture(t);
  options.plans.signers=async()=>[{file:keysPath,identity:'private',alias:'sign',fingerprint:'a'.repeat(64),
    storeType:'JKS',sealed:'sensitive',distinct:true}];
  const {items}=await run('signatures');
  const project=items.find(row=>row.root===roots[0]&&row.signingConfig);
  assert.deepEqual(project.projects.sort(),roots);
  assert.equal(project.validTo,10000);
  assert.deepEqual(await run('use',{id:project.id,root:roots[0]}),{modulePath:':app',signingConfig:'test'});
  await assert.rejects(run('use',{id:project.id,root:roots[1]}),{code:'PROJECT'});
  await run('pin',{id:project.id});
  assert.equal((await run('signatures')).items[0].favorite,true);
  await run('unpin',{id:project.id});
  const external=items.find(row=>row.alias==='sign');
  assert.equal(external.name,'test.jks');
  assert.doesNotMatch(JSON.stringify(items),/private|sensitive|sealed|distinct/);
  await assert.rejects(run('use',{id:external.id,root:roots[0]}),{code:'EXTERNAL_CHANGED'});
});

test('temporary JKS: inspector-only import, validity, fresh root-bound selection and changed-file rejection',async t=>{
  if(!process.env.JAVA_HOME)return t.skip('requires local JDK');
  const {run,dir,keys,keysPath,context,config,roots}=await fixture(t);
  const storePassword=randomBytes(16).toString('hex');
  await new Promise((resolve,reject)=>{
    const child=execFile(path.join(process.env.JAVA_HOME,'bin',process.platform==='win32'?'keytool.exe':'keytool'),
      ['-genkeypair','-alias','fixture','-keyalg','EC','-dname','CN=Temporary','-validity','2',
        '-storetype','JKS','-keystore',keysPath],
      {cwd:dir,timeout:30000,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir}},
      error=>error?reject(Error('Test keytool failed')):resolve());
    child.stdin.on('error',()=>{});
    child.stdin.end(storePassword+'\n'+storePassword+'\n\n');
  });
  const {keystore}=await keys.choose(config.root,context.guard);
  const input={root:roots[0],token:keystore.token,alias:'fixture',file:'forged.jks'};
  await assert.rejects(run('import',input),{code:'EXTERNAL_CHANGED'});
  await keys.inspect({...input,storePassword},config,context.signal,context.guard);
  await run('import',input);
  keys.clear();
  const stored=await fs.readFile(path.join(dir,'ide-favorite-signatures.json'),'utf8');
  assert.ok(!stored.includes(storePassword));
  const {items}=await run('signatures');
  const [row]=items;
  assert.equal(row.favorite,true);
  assert.equal(row.alias,'fixture');
  assert.match(row.fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(row.validTo-row.validFrom,2*86400000);
  assert.ok(!JSON.stringify(row).includes(keysPath));
  config.root={file:roots[1]};
  const {external}=await run('use',{id:row.id,root:roots[1]});
  assert.deepEqual(external.aliases,['fixture']);
  assert.notEqual(external.token,keystore.token);
  assert.equal(keys.take({...external,storePassword},config.root).file,keysPath);
  assert.throws(()=>keys.take(external,config.root),{code:'KEYSTORE_PASSWORD'});
  await fs.appendFile(keysPath,'changed');
  await assert.rejects(run('use',{id:row.id,root:roots[1]}),{code:'EXTERNAL_CHANGED'});
  await run('unpin',{id:row.id});
  assert.equal((await run('signatures')).items.some(entry=>entry.alias),false);
});

test('reveal rechecks identity, refuses stale items and awaits folder launch failures',async t=>{
  const {run,shown,roots,options,context}=await fixture(t);
  const [row]=(await run('artifacts')).items;
  const ids=[row.id],file=path.join(row.root,row.apk);
  await fs.rename(file,file+'.moved');
  await assert.rejects(run('reveal',{ids}),{code:'APK_MISSING'});
  assert.deepEqual(shown,[]);
  assert.equal((await run('artifacts')).count,1);
  await fs.rename(file+'.moved',file);
  assert.equal((await run('artifacts')).count,roots.length);
  const refused=createLibrary({...options,reveal:async()=>{throw Object.assign(Error('unavailable'),{code:'EACCES'});}});
  await assert.rejects(refused({op:'reveal',ids},context),{code:'EACCES'});
  await run('reveal',{ids});
  assert.deepEqual(shown,[file]);
});
