const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createKeySelection} = require('../electron/lib/desk-ide-key-selection.cjs');

test('only a picker-issued, inspected selection can supply signing data for its project',async t=>{
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-select-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'测试.jks');
  await fs.writeFile(file,'fixture');
  const root={file:dir}, signal=new AbortController().signal;
  const guard=()=>{};
  const keys=createKeySelection({chooseKeystore:async()=>file,keystore:{
    inspectKeystore:async()=>({identity:'inspected',storeType:'JKS',
      aliases:[{alias:'test',fingerprint:'a'.repeat(64)}]})
  }});
  const {keystore}=await keys.choose(root,guard);
  assert.deepEqual(Object.keys(keystore).sort(),['name','token']);
  const input={token:keystore.token,file:'forged',alias:'test',storePassword:'mock'};
  const inspect=()=>keys.inspect(input,{root},signal,guard);
  assert.throws(()=>keys.take(input,root),{code:'EXTERNAL_CHANGED'});
  assert.deepEqual(await inspect(),{aliases:['test']});
  const accepted=keys.take(input,root);
  assert.equal(accepted.file,file);
  assert.equal(accepted.keyPassword,input.storePassword);
  assert.equal(accepted.fingerprint,'a'.repeat(64));
  assert.equal(keys.take({...input,keyPassword:'other'},root).keyPassword,'other');
  assert.throws(()=>keys.take({...input,keyPassword:'invalid\nmore'},root),{code:'KEYSTORE_PASSWORD'});
  assert.throws(()=>keys.take(input,{...root}),{code:'EXTERNAL_CHANGED'});
  assert.throws(()=>keys.take({...input,alias:'missing'},root),{code:'EXTERNAL_CHANGED'});
  await fs.appendFile(file,'replaced');
  await assert.rejects(inspect(),{code:'EXTERNAL_CHANGED'});
  assert.throws(()=>keys.take(input,root),{code:'EXTERNAL_CHANGED'});
  keys.clear();
  await assert.rejects(inspect(),{code:'EXTERNAL_CHANGED'});
});

test('wrong extensions and picker cancellation do not grant a token',async()=>{
  const cancelled=createKeySelection({chooseKeystore:async()=>undefined});
  assert.deepEqual(await cancelled.choose({},()=>{}),{cancelled:true});
  const forged=createKeySelection({chooseKeystore:async()=>path.resolve('app.apk')});
  await assert.rejects(forged.choose({},()=>{}),{code:'KEYSTORE'});
});

async function batch(t,inspectKeystore){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-signing-batch-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root={file:dir},guard=()=>{},signal=new AbortController().signal;
  const first=path.join(dir,'first.jks'),second=path.join(dir,'second.keystore');
  await fs.writeFile(first,'fixture one');
  await fs.writeFile(second,'fixture two');
  let picked;
  const keys=createKeySelection({chooseKeystore:async()=>picked,keystore:{inspectKeystore:inspectKeystore||(
    async({file})=>({identity:path.basename(file),storeType:file===first?'JKS':'PKCS12',
      aliases:[{alias:'shared',fingerprint:(file===first?'a':'b').repeat(64)}]})
  )}});
  const choose=file=>{picked=file;return keys.choose(root,guard);};
  const inspect=input=>keys.inspect({...input,storePassword:'only during inspection'},{root},signal,guard);
  const take=input=>keys.take({...input,alias:'shared',storePassword:'only during build'},root);
  return {root,first,second,keys,choose,inspect,take};
}

test('mixed channels keep independent signer handles across cancellation, duplicate choices and release',async t=>{
  const h=await batch(t);
  const a=(await h.choose(h.first)).keystore;
  await h.inspect(a);
  const b=(await h.choose(h.second)).keystore;
  await h.inspect(b);
  assert.deepEqual(await h.choose(null),{cancelled:true});
  const copy=(await h.choose(h.first)).keystore;
  assert.notEqual(copy.token,a.token);
  assert.throws(()=>h.take(copy),{code:'EXTERNAL_CHANGED'});
  assert.equal(h.take(a).file,h.first);
  assert.equal(h.take(b).file,h.second);
  assert.equal(h.take(a).fingerprint,'a'.repeat(64));
  assert.equal(h.take(b).fingerprint,'b'.repeat(64));
  assert.equal(h.take(a).storePassword,'only during build');
  assert.throws(()=>h.keys.take({...a,alias:'shared'},h.root),{code:'KEYSTORE_PASSWORD'});
  assert.equal(h.keys.release(a.token),true);
  assert.equal(h.keys.release(a.token),false);
  assert.throws(()=>h.take(a),{code:'EXTERNAL_CHANGED'});
  await h.inspect(copy);
  await fs.appendFile(h.first,'changed');
  await assert.rejects(h.inspect(copy),{code:'EXTERNAL_CHANGED'});
  assert.equal(h.take(b).file,h.second);
  h.keys.clear();
  assert.throws(()=>h.take(b),{code:'EXTERNAL_CHANGED'});
  await assert.rejects(h.inspect(copy),{code:'EXTERNAL_CHANGED'});
});

test('release and clear fence delayed inspections and file pickers',async t=>{
  const entered=Promise.withResolvers(),done=Promise.withResolvers();
  const h=await batch(t,async()=>{entered.resolve();return done.promise;});
  const a=(await h.choose(h.first)).keystore;
  const checking=h.inspect(a);
  await entered.promise;
  h.keys.release(a.token);
  done.resolve({identity:'test',storeType:'JKS',aliases:[{alias:'shared',fingerprint:'a'.repeat(64)}]});
  await assert.rejects(checking,{code:'EXTERNAL_CHANGED'});
  assert.throws(()=>h.take(a),{code:'EXTERNAL_CHANGED'});
  const choosing=h.choose(h.second);
  h.keys.clear();
  await assert.rejects(choosing,{code:'EXTERNAL_CHANGED'});
});

test('a full selection table rejects another picker without evicting an inspected signer',async t=>{
  const h=await batch(t);
  const first=(await h.choose(h.first)).keystore;
  await h.inspect(first);
  for(let n=1;n<1024;n++)await h.choose(h.second);
  await assert.rejects(h.choose(h.second),{code:'BUSY'});
  await assert.rejects(h.keys.restore(h.keys.describe({...first,alias:'shared'},h.root),h.root,()=>{}),{code:'BUSY'});
  assert.equal(h.take(first).file,h.first);
  h.keys.release(first.token);
  assert.ok((await h.choose(h.second)).keystore.token);
});

test('a saved plan restores only its inspected alias with a fresh project-bound handle and no credentials',async t=>{
  const h=await batch(t,async()=>({storeType:'PKCS12',identity:'fixture-proof',
    aliases:[{alias:'channel one',fingerprint:'c'.repeat(64)},{alias:'other',fingerprint:'d'.repeat(64)}]}));
  const selection=(await h.choose(h.second)).keystore;
  const input={...selection,alias:'channel one',file:h.first,identity:'forged',storePassword:'secret',keyPassword:'private'};
  assert.throws(()=>h.keys.describe(input,h.root),{code:'EXTERNAL_CHANGED'});
  await h.inspect(selection);
  assert.throws(()=>h.keys.describe({...input,alias:'missing'},h.root),{code:'EXTERNAL_CHANGED'});
  assert.throws(()=>h.keys.describe(input,{...h.root}),{code:'EXTERNAL_CHANGED'});
  const saved=JSON.parse(JSON.stringify(h.keys.describe(input,h.root)));
  assert.deepEqual(saved,{file:h.second,identity:'fixture-proof',storeType:'PKCS12',alias:'channel one',fingerprint:'c'.repeat(64)});
  h.keys.clear();
  const checked=[];
  const reopened=createKeySelection({keystore:{verifyKeystore:async proof=>{checked.push(proof);}}});
  const root={...h.root};
  const restored=await reopened.restore(saved,root,()=>{});
  assert.deepEqual(checked,[{file:h.second,identity:'fixture-proof'}]);
  assert.deepEqual(Object.keys(restored).sort(),['alias','name','token']);
  assert.equal(restored.name,path.basename(h.second));
  assert.notEqual(restored.token,selection.token);
  assert.deepEqual(reopened.describe(restored,root),saved);
  assert.throws(()=>reopened.describe({...restored,alias:'other'},root),{code:'EXTERNAL_CHANGED'});
  assert.throws(()=>reopened.describe(restored,h.root),{code:'EXTERNAL_CHANGED'});
  assert.throws(()=>reopened.take(restored,root),{code:'KEYSTORE_PASSWORD'});
  assert.deepEqual(reopened.take({...restored,storePassword:'fresh'},root),
    {...saved,storePassword:'fresh',keyPassword:'fresh'});
});

test('malformed, noncanonical, replaced, or stale files cannot supply a restored signer',async t=>{
  const h=await batch(t);
  const a=(await h.choose(h.first)).keystore;
  await h.inspect(a);
  const saved=h.keys.describe({...a,alias:'shared'},h.root);
  let verifies=0;
  const keys=createKeySelection({keystore:{verifyKeystore:async()=>{
    verifies++;
    if(verifies===1)throw Error('different identity');
    if(verifies===2)await fs.appendFile(saved.file,'changed');
    if(verifies===3)keys.clear();
    if(verifies===4)return false;
  }}});
  const restore=descriptor=>keys.restore(descriptor,h.root,()=>{});
  const junction=path.join(h.root.file,'link'),other=path.join(h.root.file,'other');
  await fs.mkdir(other);
  await fs.writeFile(path.join(other,'first.jks'),'fixture');
  await fs.symlink(other,junction,'junction');
  for(const patch of [{token:'forged'},{storePassword:'secret'},{alias:''},{storeType:'unknown'},{fingerprint:'bad'},
    {file:'../external.jks'},{file:path.join(junction,'first.jks')},{file:path.join(h.root.file,'absent.keystore')}]){
    await assert.rejects(restore({...saved,...patch}),{code:'EXTERNAL_CHANGED'});
  }
  assert.equal(verifies,0);
  for(let n=1;n<=4;n++){
    await assert.rejects(restore(saved),{code:'EXTERNAL_CHANGED'});
    assert.equal(verifies,n);
  }
});
