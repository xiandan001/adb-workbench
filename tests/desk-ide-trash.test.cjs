'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { apkName } = require('../electron/lib/desk-ide-build-apk.cjs');
const { inspectApk, trashApk } = require('../electron/lib/desk-ide-trash.cjs');

async function fixture(t, signed = false) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-trash-'));
  t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const job = randomUUID(), variant = 'appDebug', bytes = Buffer.alloc(600000, 42);
  const result = { version:'1.2-中文', signerSha256:'a'.repeat(64) };
  const name = apkName({variant},result,signed ? randomUUID() : '2-'+job.slice(0,8));
  const apk = path.join('apps','mobile','build','outputs',signed ? 'veylo-signed' : path.join('veylo-batch',job),name);
  const row = { id:job+':1', module:':app', root, variant, apk, size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'), externalAlias:signed ? 'release' : '' };
  const file = path.join(root,apk);
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,bytes);
  return { row, file, bytes, job };
}

for (const signed of [false,true]) {
  test('allows only verified '+(signed ? 'signed' : 'batch')+' snapshots in a mapped Gradle module',async t => {
    const { row, file } = await fixture(t,signed);
    const info = await inspectApk(row);
    assert.equal(info.state,'ready');
    assert.equal(info.bytes,row.size);
    assert.deepEqual(await inspectApk(row,{verify:true}),info);
    const calls = [];
    const moved = await trashApk(row,{stamp:info.stamp,trash:async name => {calls.push(name);await fs.rename(name,name+'.recycled');}});
    assert.deepEqual(moved,{state:'trashed',bytes:row.size});
    assert.deepEqual(calls,[file]);
    const other = signed ? {externalAlias:''} : {id:row.id.slice(0,-1)+'0'};
    assert.equal((await inspectApk({...row,...other})).state,'unsafe');
  });
}

test('rejects arbitrary paths, names, IDs and malformed digests even with matching bytes',async t => {
  const { row, file, job } = await fixture(t);
  const original = path.join(row.root,'app','build','outputs','apk','debug','app-debug.apk');
  await fs.mkdir(path.dirname(original),{recursive:true});
  await fs.copyFile(file,original);
  const calls = [];
  for (const change of [
    {apk:path.relative(row.root,original)}, {apk:file}, {apk:'../'+row.apk}, {apk:'other/../'+row.apk},
    {apk:row.apk+':data.apk'}, {apk:row.apk.replace(path.basename(file),'manual.apk')},
    {apk:row.apk.replace('apps','CON')}, {apk:row.apk.replace(job,randomUUID())},
    {root:path.dirname(row.root) + path.sep + '..'}, {root:'//host/share'}, {id:job+':-1'},
    {variant:'another'}, {module:':..'}, {size:0}, {sha256:''},
  ]) {
    assert.equal((await trashApk({...row,...change},{trash:name => calls.push(name)})).state,'unsafe');
  }
  assert.deepEqual(calls,[]);
});

test('missing, resized, replaced and same-size modified files are never trashed',async t => {
  const { row, file, bytes } = await fixture(t);
  const calls = [], trash = name => calls.push(name);
  const { stamp } = await inspectApk(row);
  await fs.rename(file,file+'.old');
  assert.equal((await trashApk(row,{trash})).state,'missing');
  await fs.writeFile(file,bytes);
  assert.equal((await trashApk(row,{trash,stamp})).state,'changed');
  await fs.writeFile(file,Buffer.alloc(row.size,43));
  assert.equal((await inspectApk(row,{verify:true})).state,'changed');
  assert.equal((await trashApk(row,{trash})).state,'changed');
  await fs.truncate(file,20);
  assert.equal((await inspectApk(row)).state,'changed');
  assert.deepEqual(calls,[]);
});

test('refuses hard links, directories and linked parents',async t => {
  const { row, file } = await fixture(t);
  const calls = [], trash = name => calls.push(name);
  await fs.link(file,file+'.linked');
  assert.equal((await trashApk(row,{trash})).state,'unsafe');
  await fs.rename(file,file+'.old');
  await fs.mkdir(file);
  assert.equal((await trashApk(row,{trash})).state,'unsafe');
  await fs.rename(file,file+'.dir');
  await fs.copyFile(file+'.old',file);
  const parent = path.dirname(file);
  await fs.rename(parent,parent+'.target');
  await fs.symlink(parent+'.target',parent,process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await trashApk(row,{trash})).state,'unsafe');
  assert.deepEqual(calls,[]);
});

test('cancellation and a stale guard prevent trash; recycle failures never fall back to deletion',async t => {
  const { row,file,bytes } = await fixture(t);
  const calls = [], trash = name => calls.push(name);
  await assert.rejects(trashApk(row,{trash,signal:AbortSignal.abort()}),{code:'STALE'});
  let checks = 0;
  await assert.rejects(trashApk(row,{trash,guard:() => { if (++checks === 2) throw Error('STALE'); }}),/STALE/);
  assert.deepEqual(calls,[]);
  assert.deepEqual(await trashApk(row,{trash:async () => { throw Error('denied'); }}),{state:'failed',bytes:0});
  assert.deepEqual(await fs.readFile(file),bytes);
});

test('rechecks the keeper after hashing and the candidate and guard after keeper verification',async t => {
  const { row,file } = await fixture(t);
  const calls = [], trash = async name => {calls.push(name);await fs.rename(name,name+'.recycled');};
  const changed = await trashApk(row,{trash,beforeTrash:async () => false});
  assert.equal(changed.state,'changed');
  let stale = false;
  await assert.rejects(trashApk(row,{trash,guard:() => { if (stale) throw Error('STALE'); },
    beforeTrash:async () => { stale = true; return true; }}),/STALE/);
  const replaced = await trashApk(row,{trash,beforeTrash:async () => {
    await fs.rename(file,file+'.old');
    await fs.copyFile(file+'.old',file);
    return true;
  }});
  assert.equal(replaced.state,'changed');
  assert.deepEqual(calls,[]);
  assert.equal((await trashApk(row,{trash,beforeTrash:async () => true})).state,'trashed');
  assert.deepEqual(calls,[file]);
});
