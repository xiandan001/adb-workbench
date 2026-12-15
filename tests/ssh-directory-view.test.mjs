import test from 'node:test';
import assert from 'node:assert/strict';
import { createSshFiles } from '../electron/lib/ssh-files.cjs';
import { folderIdentity, favoriteKey, readFavorites, changeFavorite } from '../src/shared/sshDirectoryFavorites.js';
import { collectDirectory, directoryRows, directoryIndent, revealDirectoryLevel, scopedSelection, windowRange, freshDirectory, directoryOrder, pathSegments, reconcileDirectoryTree, DIRECTORY_ROW_HEIGHT } from '../src/shared/sshDirectoryView.js';

const files = Array.from({length:10000}, (_,i)=>({ name:'file-'+(i+1), size:i+1, type:'file' }));
const all = {'/work': { entries:files, loaded:true }};
test('large directory toggles and searches reuse only rows belonging to the same listing, path, depth and sort',()=>{
  const root={entries:[{name:'src',type:'directory'}, ...files.slice(1)]};
  const nodes={'/':root,'/src':{entries:files}};
  const first=directoryRows('/',nodes,{},'name',false,'');
  const expanded=directoryRows('/',nodes,{'/src':true},'name',false,'');
  assert.equal(expanded.length,20000);
  assert.equal(expanded.at(-1),first.at(-1));
  assert.equal(directoryRows('/',nodes,{},'name',false,'FILE-10000')[0],first.at(-1));
  assert.equal(expanded[1].path,'/src/file-1');
  assert.equal(expanded[1].depth,1);
  const switched=directoryRows('/src',nodes,{},'name',false,'');
  assert.equal(switched[0].depth,0);
  assert.notEqual(switched[0],expanded[1]);
  assert.equal(directoryRows('/work',all,{},'name',false,'')[0].path,'/work/file-1');
  assert.equal(directoryRows('/work',all,{},'size',false,'')[0].path,'/work/file-10000');
  const fresh={'/work':{entries:[{...files.at(-1),size:99}]}};
  assert.equal(directoryRows('/work',fresh,{},'size',false,'')[0].size,99);
  assert.equal(files.at(-1).size,10000);
  assert.equal(Object.hasOwn(files[0],'path'),false);
});
test('refreshing a hidden SFTP tree after its TTL keeps nested rows and removes obsolete subtrees',()=>{
  const directory = name => ({name,type:'directory'});
  const root={entries:[directory('src'),directory('deleted'),directory('link')],loaded:true,at:0,refreshKey:1};
  const nodes={
    '/work':root,
    '/work/src':{entries:[directory('main')]},
    '/work/src/main':{entries:[{name:'claude.md',type:'file'}]},
    '/work/deleted':{entries:[directory('nested')]},
    '/work/deleted/nested':{entries:[]},
    '/work/link':{entries:[directory('hidden')]},
  };
  const expanded=Object.fromEntries(Object.keys(nodes).map(path=>[path,true]));
  assert.equal(freshDirectory(root,1,34000),false);
  const same=reconcileDirectoryTree('/work',{...root,at:34000},nodes);
  assert.deepEqual(directoryRows('/work',same,expanded,'name',false,''),directoryRows('/work',nodes,expanded,'name',false,''));
  const changed=reconcileDirectoryTree('/work',{entries:[directory('src'),{name:'link',type:'symlink'}]},nodes);
  assert.deepEqual(Object.keys(changed),['/work','/work/src','/work/src/main']);
  assert.equal(changed['/work/src/main'],nodes['/work/src/main']);
});
test('deep SFTP children always move right; a narrow viewport reveals the next level without losing the parent',()=>{
  const nodes={}, expanded={};
  let path='/C:/Users/Administrator';
  for(let i=0;i<22;i++){
    const name='level'+i;
    nodes[path]={loaded:true,entries:[{name,type:'directory'}]};
    path+='/'+name; expanded[path]=true;
  }
  nodes[path]={loaded:true,entries:[{name:'long-file-name.java',type:'file'}]};
  const rows=directoryRows('/C:/Users/Administrator',nodes,expanded,'name',false,'');
  assert.equal(rows.length,23);
  let left=0;
  for(const [i,row] of rows.entries()){
    assert.equal(row.depth,i);
    if(i) assert.equal(directoryIndent(i)-directoryIndent(i-1),16);
    left=revealDirectoryLevel(left,214,i);
    if(i)assert.ok(directoryIndent(i-1)>=left);
    assert.ok(directoryIndent(i)+130<=left+214);
  }
  assert.ok(left>0);
  assert.equal(revealDirectoryLevel(left,214,0),0);
  assert.equal(revealDirectoryLevel(0,800,22),0);
});
test('slow SSH profile resolution and two sessions keep stars separate from other identities and merge writes', async()=>{
  const a={id:'channel-a',host:'host.example',username:'user',port:22,profileId:'profile-a',fingerprint:'SHA256:one'};
  const b={...a,id:'channel-b'};
  const entries=new Map(),storage={getItem:key=>entries.get(key),setItem:(key,value)=>entries.set(key,value)};
  assert.equal(folderIdentity({...a,profileId:undefined,fingerprint:''}),null);
  const first=await favoriteKey(folderIdentity(a));
  assert.equal(await favoriteKey(folderIdentity(b)),first);
  assert.ok(!first.includes(a.host) && !first.includes(a.username));
  for(const patch of [{profileId:'profile-b'},{username:'else'},{port:2200},{host:'other'},{fingerprint:'SHA256:two'}]) {
    assert.notEqual(await favoriteKey(folderIdentity({...a,...patch})),first);
  }
  const emptyA=readFavorites(first,storage), emptyB=readFavorites(first,storage);
  changeFavorite(first,'/a',false,emptyA,storage);
  changeFavorite(first,'/b',false,emptyB,storage);
  changeFavorite(first,'/b',false,emptyB,storage);
  assert.deepEqual(readFavorites(first,storage),['/b','/a']);
  changeFavorite(first,'/a',true,['/a'],storage);
  assert.deepEqual(readFavorites(first,storage),['/b']);
  assert.deepEqual(changeFavorite(null,'/temp',false,[],storage),['/temp']);
  assert.equal(entries.size,1);
});
test('10k directory: virtualized full search, natural sort and refresh cache', async () => {
  const first=[], calls=[];
  const data = await collectDirectory('s','/work',async args=>{
    calls.push(args);
    const from=Number(args.cursor||0);
    const end=from+args.limit;
    return {success:true,sessionId:'s',path:'/work',entries:files.slice(from,end),cursor:end<files.length ? String(end) : undefined};
  },()=>true,page=>first.push(page));
  assert.equal(calls.length,20);
  assert.equal(first[0].entries.length,500);
  assert.equal(data.entries.length,10000);
  assert.equal(new Set(calls.map(call=>call.cursor)).size,20);
  const rows=directoryRows('/work',all,{},'name',false,'');
  assert.equal(rows.at(-1).path,'/work/file-10000');
  assert.equal(directoryRows('/work',all,{},'name',false,'FILE-10000')[0].path,rows.at(-1).path);
  assert.equal(directoryOrder(files,'name'),directoryOrder(files,'name'));
  assert.equal(directoryOrder(files,'size')[0].name,'file-10000');
  const view=windowRange(rows.length,9999*DIRECTORY_ROW_HEIGHT,420);
  assert.ok(view.end-view.start<=26);
  assert.equal(view.end,10000);
  assert.ok(freshDirectory({loaded:true,at:5000,refreshKey:2},2,5200));
  assert.equal(freshDirectory({loaded:true,at:5000,refreshKey:2},3,5200),false);
  assert.equal(freshDirectory({loaded:true,at:5000,refreshKey:2},2,66000),false);
});

test('expanded children, dot files and symlinks cannot leak into sibling selections or current directory results',()=>{
  const nodes={'/':{entries:[{name:'dir',type:'directory'},{name:'secret',type:'symlink'},{name:'.config',type:'file'},...files.slice(0,3)]},'/dir':{entries:[{name:'file-4',type:'file'}]}};
  const rows=directoryRows('/',nodes,{'/dir':true},'name',false,'');
  assert.deepEqual(rows.map(r=>r.path),['/dir','/dir/file-4','/file-1','/file-2','/file-3','/secret']);
  assert.equal(directoryRows('/',nodes,{'/dir':true},'name',false,'file-4').length,0);
  assert.equal(directoryRows('/',nodes,{},'name',true,'.config').length,1);
  const multi=scopedSelection(rows,['/file-1'],'/file-1',rows[4],{shiftKey:true});
  assert.deepEqual(multi,['/file-1','/file-2','/file-3']);
  assert.deepEqual(scopedSelection(rows,multi,'/file-1',rows[2],{ctrlKey:true}),['/file-2','/file-3']);
  assert.deepEqual(scopedSelection(rows,multi,'/file-1',rows[1],{ctrlKey:true}),['/dir/file-4']);
  assert.deepEqual(scopedSelection(rows,multi,'/file-1',rows[5],{shiftKey:true}),['/secret']);
  assert.deepEqual(pathSegments('/dir/space here/').map(s=>s.path),['/','/dir','/dir/space here']);
});

test('stale directory pages are discarded and cross-session, invalid cursor and mixed paths fail closed', async ()=>{
  const first={success:true,path:'/work',sessionId:'s',entries:[files[0]],cursor:'a'};
  const read=async (overrides,valid=()=>true)=>collectDirectory('s','/work',async args=>args.cursor?{...first,...overrides}:first,valid,()=>{});
  await assert.rejects(read({sessionId:'different'}));
  await assert.rejects(read({path:'/other'}));
  await assert.rejects(read({entries:[files[3]]}));
  let current=true;
  assert.equal(await collectDirectory('s','/work',async()=>first,()=>current,()=>{current=false;}),null);
});

test('10k files use one SFTP directory handle and twenty one-use, session-bound pages',async t=>{
  let opened=0, closed=0;
  const sftp={
    lstat:(_path,done)=>done(null,{mode:0o40755}),
    opendir:(_path,done)=>{opened++;done(null,{offset:0});},
    readdir:(handle,done)=>{
      const block=files.slice(handle.offset,handle.offset+250);
      handle.offset+=block.length;
      done(null, block.length?block.map(({name,size})=>({filename:name,attrs:{mode:0o100644,size}})):false);
    },
    close:(_handle,done)=>{closed++;done(null);}
  };
  const service=createSshFiles({getSftp:async()=>sftp});
  t.after(()=>service.dispose());
  const args={sessionId:'session-A',path:'/work',limit:500};
  let response=await service.list(args);
  const firstCursor=response.cursor;
  await assert.rejects(service.list({...args,sessionId:'session-B',cursor:firstCursor}),{code:'SFTP_TOKEN_INVALID'});
  const names=response.entries.map(row=>row.name); let pages=1;
  while(response.cursor) {
    response=await service.list({...args,cursor:response.cursor});
    names.push(...response.entries.map(row=>row.name));
    pages++;
  }
  await assert.rejects(service.list({...args,cursor:firstCursor}),{code:'SFTP_TOKEN_INVALID'});
  assert.equal(opened,1); assert.equal(closed,1); assert.equal(pages,20);
  assert.equal(names.length,10000); assert.equal(new Set(names).size,10000);
});
