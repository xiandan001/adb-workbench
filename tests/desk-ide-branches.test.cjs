'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {promisify}=require('node:util');
const execute=promisify(require('node:child_process').execFile);
const {findCommand}=require('../electron/lib/desk-ide-svn-detect.cjs');
const {createIde}=require('../electron/lib/desk-ide.cjs');

let tmp,dir,git,origin,main,feature;
const write=(root,name,content)=>fs.writeFile(path.join(root,name),content);
const read=(root,name)=>fs.readFile(path.join(root,name),'utf8');
async function run(cwd,...args){
  assert.ok(path.isAbsolute(git)&&cwd.startsWith(dir+path.sep));
  assert.equal(await fs.realpath(cwd),cwd);
  const env={PATH:path.dirname(git),GIT_CEILING_DIRECTORIES:dir,GIT_ALLOW_PROTOCOL:'file',
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(dir,'empty.config'),GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'qa@example.invalid',
    GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'qa@example.invalid',
    ...(process.platform==='win32'&&{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir})};
  return (await execute(git,args,{cwd,env,windowsHide:true,timeout:30000})).stdout.trim();
}

// Only disposable local repositories. A second revision changes the project
// and introduces two files that may collide with edits in a working tree.
test.before(async()=>{
  tmp=await fs.realpath(os.tmpdir());
  dir=await fs.mkdtemp(path.join(tmp,'ide-branches-'));
  git=await findCommand('git',process.env,dir);
  if(!git)return;
  origin=path.join(dir,'origin');
  await fs.mkdir(origin);
  await run(origin,'init','-b','main');
  await write(origin,'project.txt','initial');
  await write(origin,'gradle.properties','org.gradle.parallel=false\n');
  await write(origin,'.gitignore','ignored.txt\n');
  await run(origin,'add','--all');
  main=await run(origin,'commit-tree',await run(origin,'write-tree'),'-m','base');
  await run(origin,'update-ref','HEAD',main);
  await write(origin,'project.txt','next');
  await write(origin,'.gitignore','');
  await write(origin,'ignored.txt','tracked on feature');
  await write(origin,'draft.txt','from feature');
  await run(origin,'add','--all');
  feature=await run(origin,'commit-tree',await run(origin,'write-tree'),'-p',main,'-m','next');
  await run(origin,'update-ref','refs/heads/feature/new',feature);
});

test.after(async()=>{
  if(!dir)return;
  assert.equal(path.dirname(await fs.realpath(dir)),tmp);
  assert.match(path.basename(dir),/^ide-branches-[\w-]+$/);
  await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
});

function scenario(title,verify){
  test('branch: '+title,async t=>{
    if(!git)return t.skip('Git not installed');
    const folder=await fs.mkdtemp(path.join(dir,'case-')),root=path.join(folder,'临时 项目');
    await run(folder,'clone','--no-local','--',origin,root);
    const handle=createIde({
      settings:path.join(folder,'ide.json'),choose:async()=>root,
      discovery:{discoverEditors:async()=>({}),inspectProject:async selected=>({
        name:await read(selected,'project.txt'),modules:[],
      })},
      approvePull:()=>assert.fail('switch must not pull'),
      approveCleanup:()=>assert.fail('switch must not clean'),
    });
    t.after(()=>handle.close());
    await handle({action:'project',inspect:true});
    const list=async(refresh=false)=>(await handle({action:'gitBranches',root,refresh})).branches;
    const change=(snapshot,row,patch={})=>handle({action:'gitSwitch',root,current:snapshot.current,
      head:snapshot.head,branch:row.name,remote:row.remote||'',oid:row.oid,...patch});
    await verify({root,folder,list,change,handle});
  });
}

function find(rows,name){
  const row=rows.find(item=>item.name===name);
  assert.ok(row,'missing branch '+name);
  return row;
}

scenario('current is a no-op; local switch refreshes the project and rejects a stale selection',async({root,list,change})=>{
  await run(root,'branch','--no-track','local/dev','origin/feature/new');
  const snapshot=await list();
  assert.equal(snapshot.current,'main');
  assert.equal(snapshot.head,main);
  assert.deepEqual(snapshot.remotes,['origin']);
  assert.equal(find(snapshot.local,'main').upstream,'origin/main');
  assert.ok(!snapshot.remote.some(row=>row.name==='HEAD'));
  const same=await change(snapshot,find(snapshot.local,'main'));
  assert.deepEqual(same.switched,{from:'main',branch:'main'});
  const switched=await change(snapshot,find(snapshot.local,'local/dev'));
  assert.deepEqual(switched.switched,{from:'main',branch:'local/dev'});
  assert.equal(switched.git.branch,'local/dev');
  assert.equal(switched.project.name,'next');
  await assert.rejects(change(snapshot,find(snapshot.local,'main')),{code:'GIT_BRANCH_STALE'});
  assert.equal((await list()).head,feature);
});

scenario('refresh discovers new remote refs; tracking switch never rewinds an existing local branch',async({root,list,change})=>{
  const name='release/5.4';
  await run(origin,'update-ref','refs/heads/'+name,feature);
  assert.ok(!(await list()).remote.some(row=>row.name===name));
  const refs=await list(true),row=find(refs.remote,name);
  assert.equal(row.remote,'origin');
  assert.equal(row.oid,feature);
  const first=await change(refs,row);
  assert.equal(first.git.branch,name);
  const active=await list();
  assert.equal(active.head,feature);
  assert.equal(find(active.local,name).upstream,'origin/'+name);
  await change(active,find(active.local,'main'));
  // A private local tip is deliberately different from the upstream.
  const tip=await run(root,'commit-tree',await run(root,'write-tree'),'-p',feature,'-m','local work');
  await run(root,'update-ref','refs/heads/'+name,tip);
  const next=await list();
  await change(next,find(next.remote,name));
  assert.equal(await run(root,'rev-parse','HEAD'),tip);
  assert.equal(await read(root,'project.txt'),'initial');
});

scenario('rejects wrong roots, unsafe names, stale target IDs, and same-name remote collisions',async({root,list,change,handle})=>{
  await run(root,'branch','--no-track','feature/new','main');
  const snapshot=await list(),local=find(snapshot.local,'feature/new');
  await assert.rejects(handle({action:'gitBranches',root:origin}),{code:'PROJECT'});
  await assert.rejects(change(snapshot,local,{root:origin}),{code:'PROJECT'});
  for(const branch of ['--detach','main\n--force','../bad','@{-1}']){
    await assert.rejects(change(snapshot,local,{branch}),{code:'GIT_BRANCH_INVALID'});
  }
  await assert.rejects(change(snapshot,local,{oid:feature}),{code:'GIT_BRANCH_STALE'});
  await assert.rejects(change(snapshot,find(snapshot.remote,'feature/new')),{code:'GIT_BRANCH_EXISTS'});
  assert.equal(await run(root,'rev-parse','refs/heads/feature/new'),main);
  assert.equal((await list()).current,'main');
});

scenario('tracked, untracked, ignored and staged work survive conflicting switches',async({root,list,change})=>{
  await run(root,'branch','--no-track','target','origin/feature/new');
  const snapshot=await list(),target=find(snapshot.local,'target');
  for(const name of ['draft.txt','ignored.txt','project.txt']){
    await write(root,name,'keep me');
    await assert.rejects(change(snapshot,target),{code:'GIT_BRANCH_DIRTY'});
    assert.equal(await read(root,name),'keep me');
    assert.match(await read(root,'.git/HEAD'),/^ref: refs\/heads\/main\s*$/);
    if(name!=='project.txt')await fs.unlink(path.join(root,name));
  }
  await run(root,'add','project.txt');
  await assert.rejects(change(snapshot,target),{code:'GIT_STAGED'});
  assert.equal(await run(root,'show',':project.txt'),'keep me');
  assert.equal(await read(root,'project.txt'),'keep me');
  assert.equal(await run(root,'stash','list'),'');
});

scenario('an unrelated tracked gradle.properties edit survives switching branches and back',async({root,list,change})=>{
  await run(root,'branch','--no-track','target','origin/feature/new');
  const local='org.gradle.parallel=true\n';
  await write(root,'gradle.properties',local);
  for(const [branch,project] of [['target','next'],['main','initial']]){
    const refs=await list();
    const result=await change(refs,find(refs.local,branch));
    assert.equal(result.git.branch,branch);
    assert.equal(await read(root,'project.txt'),project);
    assert.equal(await read(root,'gradle.properties'),local);
    assert.equal(await run(root,'show',':gradle.properties'),'org.gradle.parallel=false');
  }
  assert.equal(await run(root,'stash','list'),'');
});

scenario('a tracked conflict cannot discard unrelated edits, untracked drafts or ignored files',async({root,list,change})=>{
  await run(root,'branch','--no-track','target','origin/feature/new');
  await write(root,'.git/info/exclude','private.txt\n');
  const files={'project.txt':'conflicting edit','gradle.properties':'org.gradle.parallel=true\n',
    'notes.txt':'untracked notes','private.txt':'ignored notes'};
  for(const [name,text] of Object.entries(files))await write(root,name,text);
  const refs=await list();
  await assert.rejects(change(refs,find(refs.local,'target')),{code:'GIT_BRANCH_DIRTY'});
  assert.equal(await run(root,'symbolic-ref','--short','HEAD'),'main');
  assert.equal(await run(root,'rev-parse','HEAD'),main);
  assert.equal(await run(root,'diff','--cached','--name-only'),'');
  for(const [name,text] of Object.entries(files))assert.equal(await read(root,name),text);
  assert.equal(await run(root,'stash','list'),'');
});

scenario('bulk binary source conflicts are not classified as ordinary edits or discarded',async({root,list,change})=>{
  const files=Array.from({length:50},(_,i)=>'Source'+i+'.java');
  await run(root,'branch','target');
  await Promise.all(files.map(name=>write(root,name,'// original\n')));
  await run(root,'add','--',...files);
  const tip=await run(root,'commit-tree',await run(root,'write-tree'),'-p',main,'-m','sources');
  await run(root,'update-ref','HEAD',tip);
  const sample=Buffer.alloc(4096);
  await Promise.all(files.map(name=>write(root,name,sample)));
  const refs=await list();
  await assert.rejects(change(refs,find(refs.local,'target')),{code:'GIT_SOURCE_VIEW'});
  assert.equal(await run(root,'rev-parse','HEAD'),tip);
  for(const file of files)assert.deepEqual(await fs.readFile(path.join(root,file)),sample);
});

scenario('a branch checked out in another worktree cannot be taken over',async({root,folder,list,change})=>{
  await run(root,'worktree','add','-b','busy',path.join(folder,'occupied'),'main');
  const snapshot=await list();
  await assert.rejects(change(snapshot,find(snapshot.local,'busy')),{code:'GIT_BRANCH_IN_USE'});
  assert.equal((await list()).current,'main');
});

scenario('a detached checkout can return to a local branch without disturbing unrelated work',async({root,list,change})=>{
  await run(root,'switch','--detach',feature);
  await write(root,'notes.txt','untouched');
  const refs=await list();
  assert.equal(refs.current,'');
  assert.equal(refs.head,feature);
  const next=await change(refs,find(refs.local,'main'));
  assert.equal(next.git.branch,'main');
  assert.equal(await read(root,'notes.txt'),'untouched');
});

scenario('active operations and remote tips that moved since refresh block switching',async({root,list,change})=>{
  const name='remote/moving';
  await run(origin,'update-ref','refs/heads/'+name,feature);
  const refs=await list(true);
  await run(origin,'update-ref','refs/heads/'+name,main);
  await assert.rejects(change(refs,find(refs.remote,name)),{code:'GIT_BRANCH_STALE'});
  assert.equal(await run(root,'branch','--list',name),'');
  await write(root,'.git/MERGE_HEAD',feature+'\n');
  await assert.rejects(change(refs,find(refs.remote,'feature/new')),{code:'GIT_BUSY'});
  assert.equal(await run(root,'rev-parse','HEAD'),main);
});
