const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const { readLogFile }=require('../electron/lib/log-file-reader.cjs');
const { collectFiles }=require('../electron/lib/log-file-sources.cjs');

async function fixture(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'awb-log-lib-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return {root, async add(name,data){
    const file=path.join(root,name); await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,data);return file;
  }};
}
const event=(sec)=>JSON.stringify({time:'2026-12-01T01:00:0'+sec+'.000Z',source:'code',event:'console',message:'item '+sec});
test('same absolute clocks interleave with distinct file/line provenance and unknown clocks keep source order',async t=>{
  const f=await fixture(t);
  const first=await f.add('first.log',event(1)+'\n'+event(3));
  const second=await f.add('second.log',event(2)+'\n'+event(4));
  const video=await f.add('scr.mp4','fixture');
  const trace=await f.add('raw.pftrace','fixture');
  const result=await readLogFile([first,second,video,trace],{requestId:'q'});
  assert.deepEqual(result.entries.map(row=>row.lineNumber),[1,1,2,2]);
  assert.deepEqual(result.entries.map(row=>row.message),['item 1','item 2','item 3','item 4']);
  assert.equal(new Set(result.entries.map(row=>row.id)).size,4);
  assert.equal(result.stats.alignment,'aligned');
  assert.deepEqual(result.stats.files.map(row=>row.kind),['log','log','video','trace']);
  assert.equal(JSON.stringify(result.stats).includes(f.root),false);
  assert.ok(result.sources[0].index.length);
  const kernel=await f.add('kmsg.log','[  10.2200] kernel line');
  const mixed=await readLogFile([first,kernel]);
  assert.equal(mixed.stats.alignment,'unverified');
  assert.equal(mixed.entries.at(-1).fileName,'kmsg.log');
});
test('explicit directory batches include recognized materials only; no network paths, links or accidental binary files',async t=>{
  const f=await fixture(t);
  await f.add('sub/example.log','a');
  await f.add('sub/.hidden.log','a');
  await f.add('sub/preferences.json','private file');
  await f.add('movie.mp4','fixture');
  await f.add('sub/tombstone_00','trace');
  await f.add('index.exe','fixture');
  assert.deepEqual((await collectFiles([f.root])).map(s=>path.basename(s)).sort(),['example.log','movie.mp4','tombstone_00']);
  await assert.rejects(collectFiles(['//server/secret.log']));
  await assert.rejects(collectFiles(['../../outside.log']));
  await assert.rejects(collectFiles([path.join(f.root,'index.exe')]));
});

const { search } = require('../electron/lib/log-sources-search.cjs');
const { createLogArchive } = require('../electron/lib/log-archive.cjs');
const { createMediaAccess } = require('../electron/lib/log-sources-media.cjs');

test('search reaches evicted records, supports package/tag/time and seeks into a sparse checkpoint',async t=>{
  const f=await fixture(t);
  const time='12-23 09:20:00.000 1 47 I Touch: ';
  const file=await f.add('capture.log',time+'early [pkg:com.demo]\r\n'+(time+'later\n').repeat(30000));
  const {entries,sources}=await readLogFile(file,{requestId:'scope',maxEntries:2});
  assert.equal(entries.length,2);assert.ok(sources[0].index.length>=2);
  const lookup=query=>search({query,sources,requestId:'scope'});
  const result=await lookup({needle:'early',pkg:'demo',tag:'Touch'});
  assert.equal(result.total,1);assert.equal(result.rows[0].lineNumber,1);
  assert.equal((await lookup({needle:'later',tag:'different'})).total,0);
  assert.equal((await lookup({from:'2100-01-01T01:00'})).total,0);
  const at=await lookup({fileId:'s0',line:29000,radius:4});
  assert.equal(at.rows[4].lineNumber,29000);assert.equal(at.rows[4].id,'file:scope:29000');
  await fs.appendFile(file,'new');
  await assert.rejects(lookup({needle:'later'}),/LOG_FILE_CHANGED/);
});

test('archive searches join segments across split multibyte characters and flag missing pieces',async t=>{
  const f=await fixture(t),root=path.join(f.root,'log-archives');
  const a=await createLogArchive({directory:root,captureId:'cap',options:{enabled:true,maxBytes:128*1024*1024}},
    {segmentBytes:7,maxPendingBytes:100});
  a.appendChunk(Buffer.from('12345中断日志\nnext\n'));
  const info=await a.stop();
  assert.ok(info.segments>1);
  const result=await search({root,query:{needle:'中断日志'},requestId:'archive'});
  assert.equal(result.total,1);assert.equal(result.rows[0].raw,'12345中断日志');
  await fs.unlink(path.join(root,info.archiveId,'part-00002.log'));
  assert.equal((await search({root,query:{},requestId:'archive'})).partial,true);
});

test('media uses revocable session-only tokens, byte ranges and main-window-bound trace navigation',async t=>{
  const f=await fixture(t);
  const files=[await f.add('test.log','demo\n'),await f.add('source.mp4','videotest'),await f.add('file.pftrace','trace')];
  const {sources}=await readLogFile(files,{requestId:'media'});
  let serve,focus;const owner={},main={mainFrame:{},isDestroyed:()=>false,send:(_c,p)=>{focus=p;}};
  const media=createMediaAccess({current:s=>s===owner,main:()=>({isDestroyed:()=>false,webContents:main,show(){},focus(){}}),
    session:()=>({protocol:{handle:(_k,h)=>{serve=h;}}})});
  const response=await media.open(owner,sources[1]);assert.equal(response.ok,true);
  assert.ok(!response.url.includes('source.mp4'));
  const range=await serve(new Request(response.url,{headers:{range:'bytes=2-4'}}));
  assert.equal(range.status,206);assert.equal(await range.text(),'deo');
  assert.deepEqual(await media.open({},sources[1]),{ok:false});
  assert.deepEqual(await media.open(owner,sources[2],500),{ok:true,positioned:true});
  const {consumeDrop}=require('../electron/lib/workbench-drop.cjs');
  assert.equal(focus.offsetMs,500);
  assert.throws(()=>consumeDrop({sender:owner,senderFrame:{}},focus.dropToken,'trace'));
  assert.equal(consumeDrop({sender:main,senderFrame:main.mainFrame},focus.dropToken,'trace'),files[2]);
  media.clear();
  assert.equal((await serve(new Request(response.url))).status,404);
});

test('actual IPC: multiple files, source-scoped queries, synchronous cancellation and changed frames',async t=>{
  const f=await fixture(t);
  const paths=[await f.add('one.log',event(4)),await f.add('two.log',event(1))];
  const h=require('./helpers/log-capture-harness.cjs')({userData:f.root,dialog:{showOpenDialog:async()=>({filePaths:paths})}});
  const open=await h.handlers.get('log:openFile')(h.event);
  assert.equal(open.ok,true);
  const end=Date.now()+5000;
  while(!h.events.some(e=>e.channel==='log:import-state'&&e.payload.status==='completed')){
    assert.ok(Date.now()<end); await new Promise(resolve=>setTimeout(resolve,20));
  }
  const state=await h.handlers.get('log:getState')();
  assert.equal(state.import.files.length,2);
  assert.equal(state.entries[0].message,'item 1');
  const query=h.handlers.get('logSources:query'),args={requestId:open.requestId,needle:'item'};
  assert.equal((await query(h.event,args)).total,2);
  const pending=query(h.event,args);
  h.handlers.get('logSources:cancel')(h.event);
  assert.equal((await pending).cancelled,true);
  assert.equal((await query({...h.event,senderFrame:{}},args)).ok,false);
  h.owner.emit('did-start-navigation',{},'about:blank',false,true);
  assert.equal((await query(h.event,args)).ok,false);
});
