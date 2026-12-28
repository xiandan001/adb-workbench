'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {apkName}=require('../electron/lib/desk-ide-build-apk.cjs');
const {createCleanup}=require('../electron/lib/desk-ide-cleanup.cjs');
const {createHistory}=require('../electron/lib/desk-ide-history.cjs');
const {artifacts}=require('../electron/lib/desk-ide-library.cjs');

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-retention-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const root=path.join(dir,'primary'),other=path.join(dir,'secondary');
  const history=createHistory(),recycled=[],locked=new Set();
  const cleanup=createCleanup({history,trash:async file=>{
    if(locked.has(file))throw Error('locked');
    await fs.rename(file,file+'.recycled');
    recycled.push(file);
  }});
  const context={root,signal:new AbortController().signal,guard:()=>{}};
  const run=request=>cleanup.run(request,context);
  async function add(project,ended){
    const id=randomUUID(),items=[],files=[];
    const output=path.join('app','build','outputs','veylo-batch',id);
    await fs.mkdir(path.join(project,output),{recursive:true});
    for(const flavor of ['alpha','beta']){
      const variant=flavor+'Release',data=Buffer.from(variant+ended);
      const apk=path.join(output,apkName({variant},{},(items.length+1)+'-'+id.slice(0,8)));
      const result={apk,size:data.length,sha256:createHash('sha256').update(data).digest('hex')};
      items.push({variant,flavor,result,stage:'completed'});
      files.push(path.join(project,apk));
      await fs.writeFile(files.at(-1),data);
    }
    history.add({id,root:project,module:':app',variant:items[0].variant,stage:'completed',started:ended-1,ended,revision:1,items});
    return files;
  }
  return {root,other,history,recycled,locked,run,add,prune:()=>cleanup.prune(root,context),
    remaining:()=>[...artifacts(history)].map(row=>path.join(row.root,row.apk)).sort()};
}

test('retention counts whole builds, preserves all newest channels and isolates projects',async t=>{
  const h=await fixture(t);
  const newest=await h.add(h.root,30),oldest=await h.add(h.root,10);
  const other=await h.add(h.other,40),middle=await h.add(h.root,20);
  await h.prune();
  assert.deepEqual(h.recycled,[]);
  await h.run({op:'policy',root:h.root,keep:2});
  await h.prune();
  assert.deepEqual(h.recycled.sort(),oldest.sort());
  assert.deepEqual(h.remaining(),[...newest,...middle,...other].sort());
  assert.equal(h.history.list().length,4);
});

for(const index of [0,1])test('a same-size replacement in newest channel '+(index+1)+' protects the old build',async t=>{
  const h=await fixture(t);
  const old=await h.add(h.root,10),latest=await h.add(h.root,20);
  await fs.writeFile(latest[index],Buffer.alloc((await fs.stat(latest[index])).size,42));
  await h.run({op:'policy',root:h.root,keep:1});
  await h.prune();
  assert.deepEqual(h.recycled,[]);
  assert.deepEqual(h.remaining(),[...old,...latest].sort());
});

test('all applies only to the previewed project, channel and date range',async t=>{
  const h=await fixture(t);
  const previous=await h.add(h.root,9),[target,sibling]=await h.add(h.root,10);
  const other=await h.add(h.other,10),boundary=await h.add(h.root,20);
  const filter={root:h.root,channel:'ALPHA',from:10,to:20};
  const preview=await h.run({op:'preview',kind:'all',filter});
  assert.equal(preview.files,1);
  const added=await h.add(h.root,11);
  await h.run({op:'apply',token:preview.token});
  assert.deepEqual(h.recycled,[target]);
  assert.deepEqual(h.remaining(),[...previous,sibling,...other,...boundary,...added].sort());
});

test('retention keeps failed recycle entries and removes only successfully recycled artifacts',async t=>{
  const h=await fixture(t);
  const [locked,ok]=await h.add(h.root,10),latest=await h.add(h.root,20);
  h.locked.add(locked);
  await h.run({op:'policy',root:h.root,keep:1});
  const result=await h.prune();
  assert.equal(result.files,1);
  assert.equal(result.skipped,1);
  assert.deepEqual(h.recycled,[ok]);
  assert.deepEqual(h.remaining(),[locked,...latest].sort());
  assert.ok((await fs.stat(locked)).isFile());
});
