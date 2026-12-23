const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createAiToolsSessions } = require('../electron/lib/ai-tools-sessions.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'awb-local-index-'));
  const home = path.join(root,'fixture');
  const directory = path.join(root,'data');
  const folder = path.join(home,'.claude','projects','app');
  fs.mkdirSync(folder,{recursive:true});
  const file = path.join(folder,'session.jsonl');
  const sessions = [];
  const create = (secure=true) => {
    const service = createAiToolsSessions({home,directory,canEncrypt:()=>secure,
      encrypt:s=>Buffer.from(s).map(b=>b^69), decrypt:b=>b.map(x=>x^69).toString()});
    sessions.push(service); return service;
  };
  t.after(async()=>{
    await Promise.all(sessions.map(item=>item.dispose()));
    fs.rmSync(root,{recursive:true,force:true});
  });
  return {file,directory,folder,create};
}
function write(file,values,cwd='D:\\project\\app') {
  const source=values.map((content,index)=>JSON.stringify({sessionId:'abc',cwd,uuid:String(index),
    message:{role:index?'assistant':'user',content}})).join('\n');
  fs.writeFileSync(file,source);
}

test('case-fold expansion preserves original offsets, and plaintext wrappers do not create key or cache files',async t=>{
  const {file,directory}=fixture(t);
  const home=path.dirname(directory) + path.sep + 'fixture';
  write(file,['sensitive conversation','İİ','İİ搜İİ abc']);
  const service=createAiToolsSessions({home,directory,canEncrypt:()=>true,encrypt:Buffer.from,decrypt:bytes=>bytes.toString()});
  t.after(()=>service.dispose());
  await service.scan();
  const result=await service.list({search:'搜'});
  assert.equal(result.sessions[0].offsetInMessage,2);
  assert(!fs.existsSync(directory));
});

test('daily usage keeps date and model attribution, cumulative deltas, missing dates and incremental reuse', async t=>{
  const {folder,file,create}=fixture(t);
  const codex=path.join(folder,'../../../.codex/sessions');
  fs.mkdirSync(codex,{recursive:true});
  const count=(n,timestamp)=>({type:'event_msg',timestamp,payload:{type:'token_count',info:{total_token_usage:{input_tokens:n,output_tokens:n*2}}}});
  const model=name=>({type:'turn_context',payload:{model:name}});
  const first=new Date(2026,0,1,8).toISOString(),next=new Date(2026,0,2,8).toISOString();
  fs.writeFileSync(path.join(codex,'counts.jsonl'),[model('A'),count(3,first),count(3,first),model('B'),count(9,next),count(1,next),count(2)].map(item=>JSON.stringify(item)).join('\n'));
  const claude={uuid:'a',timestamp:next,message:{role:'assistant',content:'response',model:'B',usage:{input_tokens:20,output_tokens:4,cache_read_input_tokens:41}}};
  fs.writeFileSync(file,JSON.stringify(claude)+'\n'+JSON.stringify(claude));
  const service=create();
  const result=await service.scan();
  assert.equal(result.usage.sessionsWithUsage,2);
  assert.equal(result.usage.undated,1);
  assert.equal(result.usage.daily.length,3);
  const row=result.usage.daily.find(r=>r.toolId==='codex'&&r.model==='B');
  assert.equal(row.input,7);
  assert.equal(row.date,'2026-01-02');
  assert.equal(row.output,14);
  assert.equal(result.usage.daily[0].date,'2026-01-01');
  assert.equal(result.usage.daily[0].input,3);
  assert.equal(result.usage.daily.find(r=>r.toolId==='claude').cached,41);
  assert.equal(result.usage.models.find(r=>r.toolId==='codex'&&r.model==='B').input,8);
  assert.deepEqual((await service.scan()).usage,result.usage);
});

test('full-text search reaches past old preview, opens the matching page and returns only that page',async t=>{
  const {file,create}=fixture(t);
  const source=Array.from({length:2010},(_,n)=>'message '+n);
  source[52]='long text '+ 'a'.repeat(20000)+' 记号KEY and 记号key';
  source[2007]='最后的记号Key';
  write(file,source);
  const service=create(false);
  await service.scan();
  const search='记号key';
  const result=await service.list({search,toolId:'claude',projectPath:'d:\\PROJECT'});
  assert.equal(result.count,1);
  const row=result.sessions[0],id=row.id;
  assert.equal(row.messageCount,2010);
  assert.equal(row.matchCount,3);
  assert.equal(row.messageIndex,52);
  assert(row.snippet.includes('记号KEY'));
  assert(!('body' in row) && !('messages' in row));
  assert.equal((await service.list({search,projectPath:'D:\\pro'})).count,0);
  assert.equal((await service.list({search,toolId:'codex'})).count,0);
  const match=await service.open({id,search,matchIndex:1});
  assert.equal(match.matchIndex,1);
  assert.equal(match.matchCount,3);
  assert.equal(match.offset,50);
  assert.equal(match.messages.length,50);
  assert.equal(match.messages[2].text.slice(match.offsetInMessage),'记号key');
  const last=await service.open({id,search,matchIndex:2});
  assert.equal(last.offset,2000);
  assert.equal(last.messageIndex,2007);
  assert.equal(last.hasMore,false);
  assert.equal(last.messages[7].text,'最后的记号Key');
  const none=await service.open({id,search:'missing',matchIndex:0,offset:100});
  assert.equal(none.offset,100);
  assert.equal(none.matchCount,0);
  assert.equal(none.matchIndex,-1);
});

test('encrypted cache is lazy after restart, updates only changed sources, and invalidates launch metadata',async t=>{
  const {file,folder,directory,create}=fixture(t);
  const sibling=path.join(folder,'other.jsonl');
  write(file,['private-title','PRIVATE-BODY-123']);
  write(sibling,['other title']);
  const initial=create();
  assert.equal((await initial.scan()).changed,2);
  assert.equal((await initial.scan()).reused,2);
  const key=(await initial.list({search:'PRIVATE-BODY-123'})).sessions[0].id;
  const target=await initial.resumeTarget({id:key,path:'untrusted'});
  assert.equal(target.path,file);
  assert.equal(target.cwd,'D:\\project\\app');
  assert.equal(target.sessionId,'abc');
  await initial.dispose();
  const cache=path.join(directory,'session-search.cache');
  const bytes=fs.readFileSync(cache);
  for (const text of ['private-title','PRIVATE-BODY-123',file]) assert(!bytes.includes(text));
  const second=create();
  assert.equal((await second.list({})).scannedAt,null);
  assert.equal((await second.scan()).reused,2);
  assert.equal((await second.list({search:'PRIVATE-BODY-123'})).count,1);
  write(file,['private-title','PRIVATE-BODY-999']);
  await assert.rejects(second.resumeTarget({id:key}),{code:'AI_TOOLS_SESSION_CHANGED'});
  await assert.rejects(second.open({id:key}),{code:'AI_TOOLS_SESSION_CHANGED'});
  const changed=await second.scan();
  assert.equal(changed.changed,1);
  assert.equal(changed.reused,1);
  assert.equal((await second.list({search:'PRIVATE-BODY-123'})).count,0);
  assert.equal((await second.list({search:'PRIVATE-BODY-999'})).count,1);
  fs.unlinkSync(file);
  assert.equal((await second.scan()).count,1);
  await assert.rejects(second.resumeTarget({id:key}),{code:'AI_TOOLS_SESSION_MISSING'});
  await second.dispose();
  fs.writeFileSync(cache,'corrupt');
  assert.equal((await create().scan()).changed,1);
});

test('missing OS key storage keeps incremental search memory-only; a new hard link loses index access',async t=>{
  const {file,directory,folder,create}=fixture(t);
  write(file,['no persistent copy']);
  const service=create(false);
  assert.equal((await service.scan()).changed,1);
  assert.equal((await service.scan()).reused,1);
  assert(!fs.existsSync(directory));
  fs.linkSync(file,path.join(folder,'other.jsonl'));
  assert.equal((await service.scan()).count,0);
  assert.equal((await service.list({search:'persistent'})).count,0);
});
