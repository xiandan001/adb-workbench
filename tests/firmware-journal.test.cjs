const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createJournal,registerJournal}=require('../electron/lib/firmware-journal.cjs');
async function setup(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'flash-workspace-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return {root,first:createJournal(root)};
}
test('flash journal persists results, separates acceptance and reports unfinished attempts after restart',async t=>{
  const {root,first}=await setup(t);
  const job={platform:'rk',id:'one',mode:'upgrade',startedAt:300,fileName:'D:/private/update.img'};
  first.record({...job,phase:'writing'});
  first.acceptance({jobId:'one',phase:'waiting'});
  first.record({...job,phase:'written',endedAt:444});
  first.acceptance({jobId:'one',phase:'done',boot:'pass',functional:'unknown',endedAt:500,
    checks:{android:{actual:'16'},build:{actual:'G520.1234'},wifi:{actual:'private'}}});
  first.record({...job,id:'two',phase:'preparing',startedAt:600});
  await first.flush();
  const {items}=await createJournal(root).list();
  assert.equal(items.length,2);
  assert.equal(items[0].phase,'interrupted');
  assert.equal(items[1].fileName,'update.img');
  assert.equal(items[1].endedAt-items[1].startedAt,144);
  assert.equal(items[1].phase,'written');
  assert.equal(items[1].acceptance.boot,'pass');
  assert.equal(items[1].acceptance.functional,'unknown');
  assert.equal(items[1].acceptance.build,'G520.1234');
  assert.equal(items[1].acceptance.android,'16');
  assert(!JSON.stringify(items).includes('private'));
});
test('only the main frame can request history, a damaged file is not overwritten',async t=>{
  const {root}=await setup(t);
  const f=path.join(root,'firmware-history.v1.json');
  await fs.writeFile(f,'invalid');
  let call;
  const webContents={mainFrame:{}};
  const log=registerJournal({handle:(key,fn)=>{call=fn;}},{getPath:()=>root},()=>({webContents,isDestroyed:()=>false}));
  await log.record({id:'new',platform:'mtk',startedAt:5,endedAt:8,phase:'failed',code:'flash-busy'});
  assert.equal((await call({sender:webContents,senderFrame:{}})).ok,false);
  const result=await call({sender:webContents,senderFrame:webContents.mainFrame});
  assert(result.warning);assert.equal(result.items[0].code,'flash-busy');
  assert.equal(await fs.readFile(f,'utf8'),'invalid');
});
