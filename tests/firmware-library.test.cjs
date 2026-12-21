const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createLibraryHandler, mergeBuilds, receiptSummary } = require('../electron/lib/firmware-library.cjs');

const build = { product:'G', hardware:'1', branch:'main', order:1, parent:0, build:'v1',
  platform:'rk', sha256:'a'.repeat(64), source:'CI' };
const frame = {}, owner = { isDestroyed:()=>false, webContents:{mainFrame:frame} };
test('suggestion uses approved family context and explicit version hints, never guesses ambiguous hardware',async()=>{
  const {firmwareSuggestion}=await import('../src/shared/firmwareSuggestion.js');
  const file={fileName:'project_HW1_v2.7.9.img',verification:{board:'G'}};
  const rows=[{...build,hardware:'other'},{...build,packageName:'example.test',version:'2'}];
  const hint=firmwareSuggestion(file,rows);
  assert.equal(hint.hardware,'1');
  assert.equal(hint.build,'v2.7.9');
  assert.equal(hint.parent,1);
  assert.equal(hint.packageName,undefined);
  assert.equal(firmwareSuggestion({...file,fileName:'update.img'},rows).hardware,'');
});

test('version archive compares native hashes to the exact parent; missing manifests are not a match',()=>{
  const {versionDelta}=require('../electron/lib/firmware-library.cjs');
  const second={...build,order:2,parent:1,build:'v2',branch:'beta',sha256:'b'.repeat(64)};
  assert.equal(versionDelta(second,build,{}).changes,undefined);
  const item=(name,bytes,sha256=build.sha256)=>({name,bytes,sha256});
  const result=versionDelta(second,build,{
    [build.sha256]:[item('file',10),item('old',5)],
    [second.sha256]:[item('file',8,second.sha256),item('new',6)]});
  assert.deepEqual(result.fields,['branch']);
  assert.deepEqual(result.changes.map(change=>[change.type,change.bytes]),[['changed',-2],['added',6],['removed',-5]]);
});
test('catalog protects build graph, uses exact platform and never trusts claimed hashes or filenames for registration', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'awb-catalog-'));
  t.after(async()=>{ assert.ok(path.basename(root).startsWith('awb-catalog-')); await fs.rm(root,{recursive:true,force:true}); });
  let selected = { id:'id', frame, filePath:path.join(root,'current.img') }, changed = false;
  const open = () => createLibraryHandler({active:()=>false, selection:()=>selected,directory:()=>root,
    digest:async(platform,file)=>{
      assert.equal(platform,'rk');assert.equal(file,selected.filePath);
      if (changed) selected={...selected,id:'changed'};
      return {sha256:'b'.repeat(64)};
    }});
  const call = payload => open()('rk',payload,frame,owner);
  const input = {action:'register',revision:0,firmwareId:'id', build:{...build,filePath:'forged.img'}};
  assert.equal((await call({...input,firmwareId:'other'})).ok,false);
  changed=true;
  assert.equal((await call(input)).ok,false);
  changed=false;
  const result=await call({...input,firmwareId:'changed'});
  assert.equal(result.ok,true);
  assert.equal(result.items[0].sha256,'b'.repeat(64));
  assert.equal(result.items[0].source,'current.img');
  assert.equal(result.items[0].filePath,undefined);
  assert.equal((await call({action:'import',revision:0,manifest:{...build,builds:[build]}})).ok,false);
  assert.equal((await call({action:'import',revision:1,manifest:{...build,platform:'mtk',builds:[build]}})).ok,false);
  assert.equal((await call({action:'list'})).items.length,1);
  assert.equal((await call({action:'remove',revision:1,sha256:result.items[0].sha256})).items.length,0);
  for(const patch of [{parent:1},{sha256:'x'},{build:''},{version:'1'},{packageName:'!'}])assert.throws(()=>mergeBuilds([],[{...build,...patch}]));
  assert.throws(()=>mergeBuilds([build],[{...build,sha256:'c'.repeat(64)}]));
});

test('acceptance summary uses independent real post-write evidence rather than an imported verdict',()=>{
  const row=mergeBuilds([],[{...build,checks:{test:'pass'},counts:{pass:8}}])[0];
  assert.equal(row.checks,undefined);
  const receipt={...build,source:'real',schemaVersion:1,write:'written',phase:'done',boot:'pass',functional:'pass',
    proof:{hardware:'1',source:'usb-station-product'},request:{build:'v1'},checks:{build:{status:'pass',actual:'v1'}}};
  const items=[receipt,{...receipt,source:'mock'},{...receipt,proof:{}},{...receipt,phase:'waiting'},
    {...receipt,sha256:'b'.repeat(64)},{...receipt,functional:'fail'},{...receipt,checks:{}}];
  assert.deepEqual(receiptSummary(row,items).counts,{pass:1,fail:1,unknown:3});
});
