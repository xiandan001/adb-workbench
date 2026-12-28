'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const childProcess=require('node:child_process');
const detect=require('../electron/lib/desk-ide-svn-detect.cjs');

const initial='a'.repeat(40),updated='b'.repeat(40);
const modified=file=>'1 .M N... 100644 100644 100644 '+initial+' '+initial+' '+file+'\0';
const widespread=Array.from({length:631},(_,i)=>modified('src/Example'+i+'.java')).join('');

async function fixture(t,mode,...views){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-source-view-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const dir=path.join(root,'.git');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'HEAD'),'ref: refs/heads/main\n');
  await fs.writeFile(path.join(root,'Main.java'),'class Main {}');
  const commands=[],prompts=[],pulls=[];
  const executable=path.join(path.dirname(root),'fixture-only-git.exe');
  let head=initial,reads=0,cleanDiffs=0,view;
  function respond(args){
    if(args.includes('--abbrev-ref'))return 'main';
    if(args.includes('rev-parse'))return args.includes('--show-toplevel')?root+'\n'+dir:head;
    if(args.includes('for-each-ref'))return [head,'origin/main','origin','refs/heads/main'].join('\0');
    if(args.includes('remote'))return 'https://example.invalid/origin';
    if(args.includes('ls-remote'))return updated+'\trefs/heads/main';
    if(args.includes('status')){
      view=views[Math.min(reads++,views.length-1)];
      if(view==='clean'||view==='diff-only')return '';
      return view==='mismatch'?widespread:modified('Main.java');
    }
    if(args.includes('diff')){
      if(view==='clean')cleanDiffs++;
      if(view==='binary')return '-\t-\tMain.java\0';
      return view==='dirty'||view==='diff-only'?'1\t1\tMain.java\0':'';
    }
    if(args.includes('pull')){
      pulls.push({args,reads,cleanDiffs});
      head=updated;
    }
    return '';
  }
  t.mock.method(detect,'findCommand',async()=>executable);
  t.mock.method(childProcess,'execFile',(exe,args,options,done)=>{
    assert.equal(exe,executable);
    assert.equal(options.cwd,root);
    commands.push(args);
    done(null,respond(args),'');
    return {};
  });
  const key=require.resolve('../electron/lib/desk-ide-git.cjs');
  delete require.cache[key];
  t.after(()=>{delete require.cache[key];});
  const {pullLatest,autoPull}=require(key);
  const options={root,guard:async()=>{},signal:new AbortController().signal};
  const run=()=>mode==='auto'?autoPull(options):pullLatest({...options,
    approve:async info=>{prompts.push(info);return true;},invalidate:()=>{}});
  function noCleanup(){
    assert.deepEqual(commands.filter(args=>args.some(arg=>['checkout','restore','reset','stash'].includes(arg))||
      args.includes('clean')&&!args.includes('-nd')),[]);
    assert.ok(prompts.every(info=>!info.restore.length&&!info.clean.length));
  }
  return {run,noCleanup,prompts,pulls};
}

for(const mode of ['manual','auto']){
  for(const first of ['clean','mismatch','binary']){
    test(mode+' pull: '+first+' then stable clean views only allow a rebase',async t=>{
      const h=await fixture(t,mode,first,'clean');
      const result=await h.run();
      h.noCleanup();
      assert.equal(h.pulls.length,1);
      assert.ok(h.pulls[0].args.includes('--rebase'));
      if(first!=='clean'){
        assert.ok(h.pulls[0].reads>=3,'expected two clean status rechecks before pull');
        assert.ok(h.pulls[0].cleanDiffs>=2,'expected two clean diff rechecks before pull');
      }
      assert.equal(result.from,initial);
      assert.equal(result.to,updated);
    });
  }

  test(mode+' pull: persistent mismatch blocks cleanup and never prompts',async t=>{
    const h=await fixture(t,mode,'mismatch');
    await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW'});
    h.noCleanup();
    assert.deepEqual(h.prompts,[]);
    assert.deepEqual(h.pulls,[]);
  });

  for(const later of ['dirty','diff-only'])test(mode+' pull: '+later+' after a clean recheck cannot trigger a destructive fallback',async t=>{
    const h=await fixture(t,mode,'mismatch','clean',later);
    await assert.rejects(h.run(),e=>['GIT_SOURCE_VIEW','GIT_CHANGED','GIT_AUTO_DIRTY'].includes(e.code));
    h.noCleanup();
    assert.deepEqual(h.pulls,[]);
  });
}
