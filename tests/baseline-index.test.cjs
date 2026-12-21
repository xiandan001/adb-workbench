const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const {createBaselineIndex} = require('../electron/lib/baseline-index.cjs');

async function sample(t,count) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'quality-index-'));
  const index = createBaselineIndex();
  const file = n => path.join(root,n+'.json');
  const write = (n,id='unit-'+(n%5)) => fs.writeFile(file(n),JSON.stringify({
    id:'b'+n,name:'baseline '+n,deviceId:id,capturedAt:new Date(1e12+Math.floor(n/3)*1000).toISOString(),
    project:'project '+(n%2),snapshot:{deviceId:id,device:{model:'Fixture',build:'rev-'+n},packages:[],props:{}}
  }));
  t.after(async()=>{
    await index.close();
    if (path.dirname(root)===path.resolve(os.tmpdir())&&path.basename(root).startsWith('quality-index-')) {
      await fs.rm(root,{recursive:true,force:true});
    }
  });
  for(let n=0;n<count;n+=50) await Promise.all(Array.from({length:Math.min(50,count-n)},(_,i)=>write(n+i)));
  return {index,root,file,write,query:(args={},signal)=>index.query([root],args,signal)};
}

test('AC-02-1 filter devices before paging, preserve older records and tied timestamps', async t=>{
  const {query,write,file}=await sample(t,0);
  for(let i=0;i<81;i++) await write(i,i?'A':'B');
  const b=await query({deviceId:'B'});
  assert.equal(b.total,1);
  assert.equal(b.baselines[0].id,'b0');
  const all=[];
  let cursor;
  do {
    const page=await query({deviceId:'A',cursor,limit:7,selectedPath:file(1)});
    assert.equal(page.selected.id,'b1');
    all.push(...page.baselines.map(b=>b.id));cursor=page.nextCursor;
  } while(cursor);
  assert.equal(all.length,80);
  assert.equal(new Set(all).size,80);
  assert.equal((await query({project:'project 1',query:'rev-21'})).total,1);
  assert.equal((await query({platform:'harmony'})).total,0);
});

test('AC-02-2 isolate damaged files and incrementally update one of 1001 entries',async t=>{
  const {file,write,query,root}=await sample(t,1000);
  await fs.writeFile(file(1000),'{');
  const started=performance.now();
  const cold=await query();
  const after=performance.now();
  assert.equal(cold.total,1000);assert.equal(cold.issueCount,1);
  assert.equal(cold.issues[0].path,file(1000));
  const hot=await query({deviceId:'unit-1'});
  assert.equal(hot.total,200);assert.equal(hot.reads,0);
  console.log({coldMs:after-started,warmMs:performance.now()-after,reads:cold.reads,hotReads:hot.reads});
  await write(1000);
  const repaired=await query({refresh:true,source:root});
  assert.equal(repaired.reads,1);assert.equal(repaired.total,1001);assert.equal(repaired.issueCount,0);
  await fs.unlink(file(0));assert.equal((await query()).total,1000);
});

test('AC-02-3 cancel cold build, change roots and reject stale page cursor',async t=>{
  const {index,root,query}=await sample(t,80);
  const ac=new AbortController();
  const deferred=query({},ac.signal);ac.abort();
  await assert.rejects(deferred,{name:'AbortError'});
  const first=await index.query([root,root],{limit:5});
  assert.equal(first.total,80);
  const other=path.join(root,'empty');
  await fs.mkdir(other);
  assert.equal((await index.query([other],{})).total,0);
  await assert.rejects(index.query([other],{cursor:first.nextCursor}),/STALE_CURSOR/);
});

test('an unavailable worker falls back to asynchronous scanning without a global 80-item cap',async t=>{
  const {root}=await sample(t,85);
  const fallback=createBaselineIndex(class {constructor(){throw new Error('worker unavailable');}});
  t.after(()=>fallback.close());
  assert.equal((await fallback.query([root])).total,85);
});
