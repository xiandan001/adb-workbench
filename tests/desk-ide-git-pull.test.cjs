'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {findCommand}=require('../electron/lib/desk-ide-svn-detect.cjs');

const execute=promisify(execFile);
let parent,dir,git,template,upstream,before,after;
const contents=(root,file)=>fs.readFile(path.join(root,file),'utf8');
const write=(root,file,value)=>fs.writeFile(path.join(root,file),value);

async function run(cwd,...args){
  assert.ok(path.isAbsolute(git));
  assert.ok(cwd.startsWith(dir+path.sep));
  assert.equal(await fs.realpath(cwd),cwd);
  const env={PATH:path.dirname(git),GIT_CEILING_DIRECTORIES:dir,GIT_ALLOW_PROTOCOL:'file',
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(dir,'empty.config'),GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'qa@example.invalid',
    GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'qa@example.invalid',
    ...(process.platform==='win32'&&{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir})};
  const {stdout}=await execute(git,args,{cwd,env,shell:false,windowsHide:true,timeout:15000});
  return stdout.trim();
}

// Build local-only history via plumbing; no commits or remotes in the real checkout.
async function revision(root,title,previous){
  await run(root,'add','--all');
  const tree=await run(root,'write-tree');
  const id=await run(root,'commit-tree',tree,...(previous?['-p',previous]:[]),'-m',title);
  await run(root,'update-ref','HEAD',id);
  return id;
}

test.before(async()=>{
  parent=await fs.realpath(os.tmpdir());
  dir=await fs.mkdtemp(path.join(parent,'ide-pull-'));
  assert.equal(path.dirname(await fs.realpath(dir)),parent);
  git=await findCommand('git',process.env,dir);
  if(!git)return;
  upstream=path.join(dir,'origin');
  template=path.join(dir,'base');
  await fs.mkdir(upstream);
  await run(upstream,'init','-b','main');
  await fs.mkdir(path.join(upstream,'app'));
  await write(upstream,'app/main.txt','initial');
  await write(upstream,'gradle.properties','org.gradle.parallel=false\n');
  await write(upstream,'.gitignore','ignored/\n');
  before=await revision(upstream,'base');
  await run(upstream,'clone','--no-local','--',upstream,template);
  await run(template,'config','--local','user.name','Fixture');
  await run(template,'config','--local','user.email','qa@example.invalid');
  await run(template,'config','--local','core.autocrlf','false');
  assert.equal(await run(template,'rev-parse','HEAD'),before);
  await write(upstream,'app/main.txt','upstream');
  after=await revision(upstream,'upstream update',before);
});

test.after(async()=>{
  if(!dir)return;
  assert.equal(path.dirname(await fs.realpath(dir)),parent);
  assert.match(path.basename(dir),/^ide-pull-[\w-]+$/);
  await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
});

function scenario(name,check,{gitOnly=false}={}){
  test(name,async t=>{
    if(!git)return t.skip('Git executable not installed');
    const caseDir=await fs.mkdtemp(path.join(dir,'case-'));
    const root=path.join(caseDir,'临时 项目');
    await run(caseDir,'clone','--no-local','--',template,root);
    assert.equal(await fs.realpath(root),root);
    await fs.copyFile(path.join(template,'.git','config'),path.join(root,'.git','config'));
    if(gitOnly)return check({root,t});
    const {createIde}=require('../electron/lib/desk-ide.cjs');
    const prompts=[];
    let selected=root,approve=async()=>true;
    const handle=createIde({
      settings:path.join(caseDir,'settings.json'),choose:async()=>selected,
      discovery:{discoverEditors:async()=>({}),inspectProject:async()=>({modules:[]})},
      approvePull:async info=>{prompts.push(info);return approve(info);},
    });
    t.after(()=>handle.close());
    const select=async file=>{selected=file;await handle({action:'project',inspect:true});};
    await select(root);
    const pull=(file=root)=>handle({action:'gitPull',root:file});
    await check({root,prompts,pull,select,handle,consent:fn=>{approve=fn;}});
  });
}

async function dirty(root){
  await write(root,'app/main.txt','modified');
  await fs.mkdir(path.join(root,'new folder'));
  await write(root,'new folder/笔记.txt','untracked');
  await fs.mkdir(path.join(root,'ignored'));
  await write(root,'ignored/data','keep');
}

async function checkRemote({root,handle,prompts},head){
  const refs=await run(root,'show-ref','--head');
  const {remoteCheck}=await handle({action:'gitCheckRemote',root});
  assert.deepEqual(remoteCheck,{branch:'main',upstream:'origin/main',head,remoteHead:after});
  assert.equal(await run(root,'show-ref','--head'),refs);
  assert.deepEqual(prompts,[]);
}

scenario('gitCheckRemote sees upstream changes without fetching and reports equality after a real pull',async ctx=>{
  await checkRemote(ctx,before);
  await auto(ctx.root);
  await checkRemote(ctx,after);
});

scenario('gitCheckRemote preserves binary Java edits, the index and untracked files',async ctx=>{
  const {root}=ctx;
  const file='app/MainActivity.java',draft='app/草稿.txt';
  await write(root,file,'class MainActivity {}');
  const head=await revision(root,'add source',before);
  const bytes=Buffer.from([0,255,254,0,66,17]);
  await write(root,file,bytes);
  await write(root,draft,'unsaved');
  const index=path.join(root,'.git','index');
  const original=await fs.readFile(index);
  await checkRemote(ctx,head);
  assert.deepEqual(await fs.readFile(path.join(root,file)),bytes);
  assert.equal(await contents(root,draft),'unsaved');
  assert.deepEqual(await fs.readFile(index),original);
});

scenario('gitCheckRemote refuses a repository other than the selected project',async({handle,prompts})=>{
  await assert.rejects(handle({action:'gitCheckRemote',root:template}),{code:'PROJECT'});
  assert.deepEqual(prompts,[]);
});

scenario('gitPull skips cleanup at matching remote HEAD but auto-pull still rejects real edits',async({root,prompts,pull})=>{
  const {pull:first}=await pull();
  assert.equal(first.from,before);
  assert.equal(first.to,after);
  assert.equal(prompts.length,1);
  const expected=head=>({upToDate:true,branch:'main',upstream:'origin/main',
    from:head,to:head,restored:0,cleaned:0});
  assert.deepEqual((await pull()).pull,expected(after));
  // Mirror the tracked Java source without making other scenarios check it out.
  const file='app/Synced.java',draft='app/草稿.txt';
  await write(root,file,'class Synced {}');
  const head=await revision(root,'add source',after);
  const mirror=path.join(path.dirname(root),'mirror.git');
  await run(root,'clone','--bare','--no-hardlinks','--',root,mirror);
  await run(root,'remote','set-url','origin',mirror);
  const bytes=Buffer.from([0,255,254,0,66,17]);
  await write(root,file,bytes);
  await write(root,draft,'unsaved');
  const index=path.join(root,'.git','index');
  const original=await fs.readFile(index);
  assert.deepEqual((await pull()).pull,expected(head));
  await assert.rejects(auto(root),error=>error.code==='GIT_AUTO_DIRTY'||
    error.code==='GIT_SOURCE_VIEW'&&['GIT_SOURCE_CHECK','GIT_SOURCE_BINARY'].includes(error.reason));
  assert.equal(prompts.length,1);
  assert.equal(await run(root,'rev-parse','HEAD'),head);
  assert.deepEqual(await fs.readFile(index),original);
  assert.deepEqual(await fs.readFile(path.join(root,file)),bytes);
  assert.equal(await contents(root,draft),'unsaved');
});

scenario('gitPull checks out a new upstream Java source in an isolated repository',async({root,pull})=>{
  const origin=path.join(path.dirname(root),'java-origin');
  await run(root,'clone','--no-local','--',upstream,origin);
  const file='app/Synced.java';
  await write(origin,file,'class Synced {}');
  const head=await revision(origin,'add upstream source',after);
  await run(root,'remote','set-url','origin',origin);
  const {pull:result}=await pull();
  assert.equal(result.to,head);
  assert.equal(await contents(root,file),'class Synced {}');
});

scenario('manual pull leaves empty Android Studio output directories alone',async({root,prompts,pull})=>{
  const folder=path.join(root,'app','mg520','release');
  await fs.mkdir(folder,{recursive:true});
  assert.equal(await run(root,'status','--porcelain'),'');
  assert.match(await run(root,'clean','-nd'),/mg520/);
  const {pull:result}=await pull();
  assert.deepEqual(prompts[0].clean,[]);
  assert.equal(result.cleaned,0);
  assert.equal(result.to,after);
  assert.ok((await fs.stat(folder)).isDirectory());
});

scenario('confirmed pull restores tracked files, cleans untracked directories, preserves ignored data and fast-forwards',
  async({root,prompts,pull})=>{
    await dirty(root);
    const {pull:result}=await pull();
    assert.equal(prompts.length,1);
    const info=prompts[0];
    assert.equal(info.root,root);
    assert.equal(info.branch,'main');
    assert.equal(info.upstream,'origin/main');
    assert.deepEqual(info.restore,['app/main.txt']);
    assert.ok(info.clean.some(file=>file.startsWith('new folder')));
    assert.ok(!info.clean.some(file=>file.includes('ignored')));
    assert.equal(result.branch,'main');
    assert.ok(result.from&&before.startsWith(result.from));
    assert.ok(result.to&&after.startsWith(result.to));
    assert.equal(await run(root,'rev-parse','HEAD'),after);
    assert.equal(await contents(root,'app/main.txt'),'upstream');
    await assert.rejects(fs.stat(path.join(root,'new folder')),{code:'ENOENT'});
    assert.equal(await contents(root,'ignored/data'),'keep');
    assert.equal(await run(root,'status','--porcelain'),'');
  });

scenario('keep: fast-forward preserves unrelated Gradle edits and untracked files',async({root,pull,consent,prompts})=>{
  const settings='org.gradle.parallel=true\n';
  await write(root,'gradle.properties',settings);
  await write(root,'app/草稿.txt','local draft');
  consent(async()=>'keep');
  const {pull:result}=await pull();
  assert.equal(prompts.length,1);
  assert.deepEqual(prompts[0].restore,['gradle.properties']);
  assert.ok(prompts[0].clean.includes('app/草稿.txt'));
  assert.equal(result.restored,0);
  assert.equal(result.cleaned,0);
  assert.equal(result.to,after);
  assert.equal(await run(root,'rev-parse','HEAD'),after);
  assert.equal(await contents(root,'app/main.txt'),'upstream');
  assert.equal(await contents(root,'gradle.properties'),settings);
  assert.equal(await run(root,'show',':gradle.properties'),'org.gradle.parallel=false');
  assert.equal(await contents(root,'app/草稿.txt'),'local draft');
  assert.equal(await run(root,'stash','list'),'');
});

scenario('keep: overlapping edits stop without stash, cleanup or partial merge',async({root,pull,consent})=>{
  await dirty(root);
  await run(root,'config','--local','merge.autoStash','true');
  consent(async()=>'keep');
  await assert.rejects(pull(),{code:'GIT_KEEP_FAILED'});
  assert.equal(await run(root,'rev-parse','HEAD'),before);
  assert.equal(await contents(root,'app/main.txt'),'modified');
  assert.equal(await run(root,'show',':app/main.txt'),'initial');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
  assert.equal(await run(root,'stash','list'),'');
});

scenario('keep: diverged histories are never rebased or merged',async({root,pull,consent})=>{
  await write(root,'local.txt','local commit');
  const local=await revision(root,'work on another file',before);
  await write(root,'local.txt','further edits');
  consent(async()=>'keep');
  await assert.rejects(pull(),{code:'GIT_KEEP_FAILED'});
  assert.equal(await run(root,'rev-parse','HEAD'),local);
  assert.equal(await run(root,'show',':local.txt'),'local commit');
  assert.equal(await contents(root,'local.txt'),'further edits');
  assert.equal(await contents(root,'app/main.txt'),'initial');
  assert.equal(await run(root,'stash','list'),'');
});

scenario('declining a pull leaves all local changes and HEAD intact',async({root,pull,consent})=>{
  await dirty(root);
  consent(async()=>false);
  assert.equal((await pull()).cancelled,true);
  assert.equal(await run(root,'rev-parse','HEAD'),before);
  assert.equal(await contents(root,'app/main.txt'),'modified');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
  assert.equal(await contents(root,'ignored/data'),'keep');
});

scenario('a changed working file while reviewing invalidates the destructive approval',async({root,pull,consent})=>{
  await dirty(root);
  consent(async()=>{await write(root,'app/main.txt','new edit');return true;});
  await assert.rejects(pull(),{code:'GIT_CHANGED'});
  assert.equal(await contents(root,'app/main.txt'),'new edit');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
  assert.equal(await run(root,'rev-parse','HEAD'),before);
});

scenario('staged edits block cleanup and are preserved in the index',async({root,prompts,pull})=>{
  await dirty(root);
  await run(root,'add','app/main.txt');
  await assert.rejects(pull(),{code:'GIT_STAGED'});
  assert.equal(prompts.length,0);
  assert.equal(await run(root,'show',':app/main.txt'),'modified');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
});

scenario('no upstream, a forged root or a nested directory cannot trigger cleanup',async({root,prompts,pull,select})=>{
  await dirty(root);
  await assert.rejects(pull(template));
  const subdir=path.join(root,'app');
  await select(subdir);
  await assert.rejects(pull(subdir));
  await select(root);
  await run(root,'branch','--unset-upstream');
  await assert.rejects(pull(),{code:'GIT_UPSTREAM'});
  assert.equal(prompts.length,0);
  assert.equal(await contents(root,'app/main.txt'),'modified');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
});

scenario('a non-conflicting local commit is rebased on the upstream commit',async({root,pull})=>{
  await write(root,'local.txt','local work');
  const local=await revision(root,'local update',before);
  await pull();
  assert.notEqual(await run(root,'rev-parse','HEAD'),local);
  assert.equal(await run(root,'rev-parse','HEAD^'),after);
  assert.equal(await run(root,'log','-1','--format=%s'),'local update');
  assert.equal(await contents(root,'app/main.txt'),'upstream');
  assert.equal(await contents(root,'local.txt'),'local work');
});

scenario('conflicting changes are reported without losing the local commit',async({root,pull})=>{
  await write(root,'app/main.txt','local change');
  const local=await revision(root,'conflicting change',before);
  await assert.rejects(pull(),{code:'GIT_CONFLICT'});
  assert.equal(await run(root,'rev-parse','refs/heads/main'),local);
  assert.equal(await run(root,'show',local+':app/main.txt'),'local change');
});

scenario('unreachable local upstream blocks cleanup without touching any working files',async({root,pull})=>{
  await dirty(root);
  await run(root,'remote','set-url','origin',path.join(dir,'absent-upstream'));
  await assert.rejects(pull(),{code:'GIT_REMOTE'});
  assert.equal(await contents(root,'app/main.txt'),'modified');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
});

scenario('restoring ignore rules cannot expand the approved deletion list',async({root,pull})=>{
  await write(root,'.gitignore','ignored/\nprotected.txt\n');
  await write(root,'protected.txt','temporarily ignored');
  await assert.rejects(pull(),{code:'GIT_AFTER_CHECKOUT'});
  assert.equal(await contents(root,'protected.txt'),'temporarily ignored');
  assert.equal(await run(root,'rev-parse','HEAD'),before);
});

function auto(root){
  const {autoPull}=require('../electron/lib/desk-ide-git.cjs');
  return autoPull({root,guard:async()=>{},signal:new AbortController().signal});
}

const cleanupScenario=(name,check)=>scenario('cleanup-chain: '+name,check,{gitOnly:true});

function cleanupChain(root,approveCleanup,automatic=true){
  const {autoPull,pullLatest}=require('../electron/lib/desk-ide-git.cjs');
  const options={root,guard:async()=>{},approveCleanup,signal:new AbortController().signal};
  return automatic?autoPull(options):pullLatest({...options,approve:async()=>false,invalidate:()=>{}});
}

cleanupScenario('verified Git scope keeps 106 unchanged Java sources out of manual and automatic cleanup',async({root,t})=>{
  const names=Array.from({length:106},(_,i)=>'app/Source'+i+'.java');
  for(const name of names)await write(root,name,'class Source {}\n');
  await revision(root,'java sources',before);
  const origin=path.join(path.dirname(root),'java-upstream');
  await run(root,'clone','--no-local','--',root,origin);
  await run(root,'remote','set-url','origin',origin);
  const records=(await run(root,'ls-files','--stage','-z','--','*.java')).split('\0').filter(Boolean);
  assert.equal(records.length,106);
  const status=records.map(line=>{
    const [,mode,oid,file]=/^(100644|100755) (\w+) 0\t(.+)$/.exec(line);
    return ['1','.M','N...',mode,mode,mode,oid,oid,file].join(' ')+'\0';
  }).join('');
  const diff=names.map(file=>'-\t-\t'+file+'\0').join('');
  const snapshot=()=>Promise.all(names.map(async file=>[
    (await fs.stat(path.join(root,file),{bigint:true})).mtimeNs,await contents(root,file),
  ]));
  const original=await snapshot();
  const checkouts=[];
  // Only add false reports to read-only commands; all Git writes are real.
  t.mock.method(require('node:child_process'),'execFile',(exe,args,options,done)=>{
    assert.equal(options.cwd,root);
    if(args.includes('checkout'))checkouts.push(args);
    const extra=args.includes('status')?status:args.includes('--numstat')&&args.at(-1)==='--'?diff:'';
    return execFile(exe,args,options,(error,out,err)=>done(error,out+extra,err));
  });
  const key=require.resolve('../electron/lib/desk-ide-git.cjs');
  delete require.cache[key];
  t.after(()=>{delete require.cache[key];});
  await fs.mkdir(path.join(root,'ignored'));
  await write(root,'ignored/data','keep');
  for(const automatic of [false,true]){
    const version=automatic?'auto update':'manual update';
    await write(origin,'app/main.txt',version);
    const head=await revision(origin,version,await run(origin,'rev-parse','HEAD'));
    await write(root,'gradle.properties','org.gradle.parallel=true\n');
    await write(root,'draft.txt','approved removal');
    let asked=0;
    const result=await cleanupChain(root,async info=>{
      asked++;
      assert.equal(info.automatic,automatic);
      assert.equal(info.scoped,true);
      assert.deepEqual(info.restore,['gradle.properties']);
      assert.deepEqual(info.clean,['draft.txt']);
      return 'clean';
    },automatic);
    assert.equal(asked,1);
    assert.equal(checkouts.length,1);
    const argv=checkouts.pop();
    assert.ok(argv.includes('--literal-pathspecs')&&argv.includes('--pathspec-from-file=-')&&argv.includes('--pathspec-file-nul'));
    assert.ok(!argv.includes('.'));
    assert.equal(result.to,head);
    assert.equal(await contents(root,'app/main.txt'),version);
    assert.equal(await contents(root,'gradle.properties'),'org.gradle.parallel=false\n');
    await assert.rejects(fs.stat(path.join(root,'draft.txt')),{code:'ENOENT'});
    assert.equal(await contents(root,'ignored/data'),'keep');
    assert.deepEqual(await snapshot(),original);
  }
});

cleanupScenario('one approval restores tracked changes and cleans drafts before updating',async({root})=>{
  await dirty(root);
  await write(root,'gradle.properties','org.gradle.parallel=true\n');
  const previews=[];
  const result=await cleanupChain(root,async info=>{
    previews.push(info);
    assert.equal(await contents(root,'app/main.txt'),'modified');
    assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
    return 'clean';
  });
  assert.equal(previews.length,1);
  const [preview]=previews;
  assert.equal(preview.cleanup,true);
  assert.equal(preview.automatic,true);
  assert.equal(preview.root,root);
  assert.equal(preview.branch,'main');
  assert.equal(preview.upstream,'origin/main');
  assert.deepEqual(preview.restore,['app/main.txt','gradle.properties']);
  assert.ok(preview.clean.some(name=>name.startsWith('new folder')));
  assert.ok(!preview.clean.some(name=>name.startsWith('ignored')));
  assert.equal(result.to,after);
  assert.equal(await run(root,'rev-parse','HEAD'),after);
  assert.equal(await contents(root,'app/main.txt'),'upstream');
  assert.equal(await contents(root,'gradle.properties'),'org.gradle.parallel=false\n');
  await assert.rejects(fs.stat(path.join(root,'new folder')),{code:'ENOENT'});
  assert.equal(await contents(root,'ignored/data'),'keep');
  assert.equal(await run(root,'status','--porcelain'),'');
});

cleanupScenario('cancelling before a batch leaves the working tree and branch untouched',async({root})=>{
  await dirty(root);
  let asked=0;
  const result=await cleanupChain(root,async()=>{asked++;return false;});
  assert.equal(asked,1);
  assert.equal(result.cancelled,true);
  assert.equal(await contents(root,'app/main.txt'),'modified');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
  assert.equal(await run(root,'rev-parse','HEAD'),before);
});

cleanupScenario('unreachable upstream never authorizes destructive commands',async({root})=>{
  await dirty(root);
  await run(root,'remote','set-url','origin',path.join(dir,'absent-upstream'));
  await assert.rejects(cleanupChain(root,async()=>'clean'),{code:'GIT_REMOTE'});
  assert.equal(await contents(root,'app/main.txt'),'modified');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
  assert.equal(await run(root,'rev-parse','HEAD'),before);
});

cleanupScenario('a binary Java edit reaches manual confirmation and can be cancelled',async({root})=>{
  const file='app/MainActivity.java';
  await write(root,file,'class MainActivity {}');
  const local=await revision(root,'add source',before);
  const bytes=Buffer.from([0,255,254,0,66,17,0,0,88,99]);
  await write(root,file,bytes);
  const previews=[];
  const result=await cleanupChain(root,async info=>{previews.push(info);return false;},false);
  assert.equal(result.cancelled,true);
  assert.equal(previews.length,1);
  assert.equal(previews[0].cleanup,true);
  assert.equal(previews[0].automatic,false);
  assert.equal(previews[0].uncertain,true);
  assert.deepEqual(previews[0].restore,[file]);
  assert.deepEqual(await fs.readFile(path.join(root,file)),bytes);
  assert.equal(await run(root,'rev-parse','HEAD'),local);
});

cleanupScenario('restoring .gitignore cannot widen the approved clean preview',async({root})=>{
  await write(root,'.gitignore','ignored/\nprotected.txt\n');
  await write(root,'protected.txt','temporarily ignored');
  await write(root,'draft.txt','approved draft');
  await assert.rejects(cleanupChain(root,async info=>{
    assert.deepEqual(info.clean,['draft.txt']);
    return 'clean';
  }),{code:'GIT_AFTER_CHECKOUT'});
  assert.equal(await contents(root,'protected.txt'),'temporarily ignored');
  assert.equal(await contents(root,'draft.txt'),'approved draft');
  assert.equal(await run(root,'rev-parse','HEAD'),before);
});

scenario('auto-pull fast-forwards a clean checkout without a destructive prompt',async({root,prompts})=>{
  const result=await auto(root);
  assert.equal(result.branch,'main');
  assert.ok(result.from&&before.startsWith(result.from));
  assert.ok(result.to&&after.startsWith(result.to));
  assert.equal(await run(root,'rev-parse','HEAD'),after);
  assert.equal(await contents(root,'app/main.txt'),'upstream');
  assert.equal(prompts.length,0);
});

scenario('auto-pull leaves tracked and untracked changes intact',async({root})=>{
  await dirty(root);
  await assert.rejects(auto(root),{code:'GIT_AUTO_DIRTY'});
  assert.equal(await contents(root,'app/main.txt'),'modified');
  assert.equal(await contents(root,'new folder/笔记.txt'),'untracked');
  assert.equal(await contents(root,'ignored/data'),'keep');
  assert.equal(await run(root,'rev-parse','HEAD'),before);
});

scenario('auto-pull refuses even a single untracked file',async({root})=>{
  await write(root,'app/草稿.txt','unsaved');
  await assert.rejects(auto(root),{code:'GIT_AUTO_DIRTY'});
  assert.equal(await contents(root,'app/草稿.txt'),'unsaved');
  assert.equal(await run(root,'rev-parse','HEAD'),before);
});

scenario('auto-pull and manual pull refuse a modified binary Java source without overwriting it',async({root,pull,prompts})=>{
  const file='app/MainActivity.java';
  await write(root,file,'class MainActivity {}');
  const local=await revision(root,'add source',before);
  const bytes=Buffer.from([0,255,254,0,66,17,0,0,88,99]);
  await write(root,file,bytes);
  for(const invoke of [()=>auto(root),()=>pull()]){
    await assert.rejects(invoke(),{code:'GIT_SOURCE_VIEW'});
    assert.deepEqual(await fs.readFile(path.join(root,file)),bytes);
  }
  assert.equal(await run(root,'rev-parse','HEAD'),local);
  assert.equal(prompts.length,0);
});

scenario('all 631 Java files reported modified block both pull paths before destructive approval',async({root,pull,prompts})=>{
  const names=Array.from({length:631},(_,i)=>'app/Test'+i+'.java');
  async function replace(source){
    for(let i=0;i<names.length;i+=20)await Promise.all(names.slice(i,i+20).map(name=>write(root,name,source)));
  }
  await replace('class Original {}');
  const head=await revision(root,'test source tree',before);
  await replace('class Changed {}');
  await assert.rejects(pull(),{code:'GIT_SOURCE_VIEW'});
  await assert.rejects(auto(root),{code:'GIT_SOURCE_VIEW'});
  assert.equal(prompts.length,0);
  assert.equal(await run(root,'rev-parse','HEAD'),head);
  for(const name of [names[0],names.at(-1)])assert.equal(await contents(root,name),'class Changed {}');
});

const sourceFile='app/Eol.java';
async function eolSource(root,{normalized=false,edit=false}={}){
  const text='class Eol {\n  int value = 1;\n}\n';
  const bytes=Buffer.from((edit?text.replace('= 1','= 2'):text).replaceAll('\n','\r\n'));
  if(normalized)await write(root,'.gitattributes','*.java text eol=crlf\n');
  await write(root,sourceFile,normalized?bytes:text);
  const head=await revision(root,'add LF source',before);
  if(!normalized)await write(root,sourceFile,bytes);
  return {head,bytes};
}

scenario('EOL: pure CRLF changes stop both pull paths before approval',async({root,pull,prompts})=>{
  const {head,bytes}=await eolSource(root);
  assert.equal(await run(root,'diff','--numstat','-z','--',sourceFile),'3\t3\t'+sourceFile+'\0');
  assert.equal(await run(root,'diff','--ignore-cr-at-eol','--numstat','-z','--',sourceFile),'');
  for(const invoke of [()=>auto(root),()=>pull()]){
    await assert.rejects(invoke(),{code:'GIT_SOURCE_VIEW',reason:'GIT_SOURCE_EOL'});
    assert.deepEqual(await fs.readFile(path.join(root,sourceFile)),bytes);
  }
  assert.equal(prompts.length,0);
  assert.equal(await run(root,'rev-parse','HEAD'),head);
});

scenario('EOL: a real edit with CRLF remains a normal local modification',async({root,pull,consent,prompts})=>{
  const {head,bytes}=await eolSource(root,{edit:true});
  assert.equal(await run(root,'diff','--ignore-cr-at-eol','--numstat','-z','--',sourceFile),'1\t1\t'+sourceFile+'\0');
  await assert.rejects(auto(root),{code:'GIT_AUTO_DIRTY'});
  consent(async()=>false);
  assert.equal((await pull()).cancelled,true);
  assert.deepEqual(prompts.map(info=>info.restore),[[sourceFile]]);
  assert.deepEqual(await fs.readFile(path.join(root,sourceFile)),bytes);
  assert.equal(await run(root,'rev-parse','HEAD'),head);
});

scenario('EOL: a clean normalized CRLF checkout can rebase without changing the source bytes',async({root})=>{
  const {head,bytes}=await eolSource(root,{normalized:true});
  assert.match(await run(root,'ls-files','--eol','--',sourceFile),/^i\/lf\s+w\/crlf\s+attr\/text eol=crlf/);
  assert.equal(await run(root,'status','--porcelain'),'');
  const result=await auto(root);
  assert.equal(result.from,head);
  assert.equal(await run(root,'rev-parse','HEAD^'),after);
  assert.equal(await run(root,'status','--porcelain'),'');
  assert.deepEqual(await fs.readFile(path.join(root,sourceFile)),bytes);
});
