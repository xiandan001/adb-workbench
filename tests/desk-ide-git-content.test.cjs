'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {appendFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const childProcess=require('node:child_process');
const detect=require('../electron/lib/desk-ide-svn-detect.cjs');

const initial='a'.repeat(40),updated='b'.repeat(40);
async function fixture(t,mode,issue='',count=2,cleanup){
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ide-content-proof-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const dir=path.join(root,'.git');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'HEAD'),'ref: refs/heads/main\n');
  await fs.mkdir(path.join(root,'src'));
  const names=Array.from({length:count},(_,i)=>i?'src/Example'+i+'.java':'src/示例 Main.java');
  for(let i=0;i<count;i+=24){
    await Promise.all(names.slice(i,i+24).map(file=>fs.writeFile(path.join(root,file),'// '+file+'\n')));
  }
  for(const name of names.slice(0,2)){
    const file=path.join(root,name);
    assert.equal(await fs.realpath(file),file);
    assert.equal((await fs.lstat(file,{bigint:true})).nlink,1n);
  }
  const index=new Map(names.map((file,i)=>[file,(i+1).toString(16).padStart(40,'0')]));
  const last=names.at(-1);
  const persistent=issue.startsWith('reported-');
  const mixed=issue.startsWith('reported-mixed');
  if(mixed){
    names.push('gradle.properties');
    await fs.writeFile(path.join(root,'gradle.properties'),'x=default\n');
  }
  if(issue.startsWith('mmap-')||persistent){
    for(const name of names){
      const contents=await fs.readFile(path.join(root,name));
      index.set(name,createHash('sha1').update('blob '+contents.length+'\0').update(contents).digest('hex'));
    }
    if(issue.endsWith('-edited'))await fs.appendFile(path.join(root,last),'// unsaved change');
    if(mixed)await fs.appendFile(path.join(root,'gradle.properties'),'y=local\n');
  }
  const status=names.map(file=>{
    const mode=issue==='mode'&&file===last?'100755':'100644';
    const id=index.get(file);
    return '1 .M N... 100644 100644 '+mode+' '+id+' '+id+' '+file+'\0';
  }).join('')+(issue==='untracked'||issue==='reported-mixed-loose'?'? src/draft.java\0':'');
  if(issue==='reported-mixed-loose')await fs.writeFile(path.join(root,'src/draft.java'),'draft');
  const commands=[],prompts=[],hashed=[];
  const compare=issue.startsWith('launcher-');
  const install=compare?await fs.mkdtemp(path.join(path.dirname(root),'ide-install-')):'';
  const executable=compare?path.join(install,'Git','bin','git.exe'):path.join(path.dirname(root),'fixture-only-git.exe');
  const native=path.join(install,'Git','mingw64','bin','git.exe');
  if(compare){
    t.after(()=>fs.rm(install,{recursive:true,force:true,maxRetries:3}));
    // A separate installation next to (and outside) the project.
    for(const file of [native,executable]){
      await fs.mkdir(path.dirname(file),{recursive:true});
      await fs.writeFile(file,'test double');
    }
  }
  let head=initial,diffReads=0;
  function respond(args,alternate){
    if(cleanup&&args.includes('status')&&commands.some(c=>c.includes('checkout')))return '';
    if(issue==='dirty-text'&&args.includes('diff'))return names.map(file=>'1\t1\t'+file+'\0').join('');
    if(compare){
      if(args.includes('status'))return alternate&&issue!=='launcher-dirty'?'':status;
      if(args.includes('diff'))return alternate?'':'-\t-\t'+last+'\0';
      if(args.includes('remote')&&alternate&&issue==='launcher-remote')return 'https://example.invalid/other';
      if(args.includes('pull')||args.includes('ls-remote'))assert.ok(alternate);
    }
    if(args.includes('--abbrev-ref'))return 'main';
    if(args.includes('rev-parse'))return args.includes('--show-toplevel')?root+'\n'+dir:head;
    if(args.includes('for-each-ref'))return [head,'origin/main','origin','refs/heads/main'].join('\0');
    if(args.includes('remote'))return 'https://example.invalid/origin';
    if(args.includes('ls-remote')){
      if(issue==='reported-race')appendFileSync(path.join(root,last),'// edit while checking');
      return (persistent&&!mixed&&issue!=='reported-update'?initial:updated)+'\trefs/heads/main';
    }
    if(args.includes('status'))return issue==='status'&&hashed.length?status+'? new.txt\0':status;
    if(mixed&&args.includes('diff'))return [...names].reverse().map(file=>
      (file==='gradle.properties'?'1\t0\t':'-\t-\t')+file+'\0').join('');
    if(persistent&&args.includes('diff'))return names.map(file=>'-\t-\t'+file+'\0').join('');
    if(args.includes('diff')&&issue.startsWith('binary-')){
      assert.ok(args.includes('--numstat'));
      if(++diffReads===1||issue==='binary-persistent')return names.map(file=>'-\t-\t'+file+'\0').join('');
    }
    if(args.includes('diff')&&issue==='diff'&&hashed.length)return '1\t1\t'+last+'\0';
    if(args.includes('pull'))head=updated;
    return ''; // Including diff --numstat: no actual textual or binary changes.
  }
  t.mock.method(detect,'findCommand',async()=>executable);
  t.mock.method(childProcess,'execFile',(exe,args,options,done)=>{
    const alternate=compare&&exe===native;
    assert.equal(exe,alternate?native:executable);
    assert.equal(options.cwd,root);
    assert.equal(options.shell,false);
    commands.push(args);
    if(cleanup?.fail&&args.includes(cleanup.fail)&&!args.includes('-nd')){
      done(Object.assign(Error('exit'),{code:1}),'','fixture failure');
      return {};
    }
    if(args.includes('diff')&&(issue.startsWith('reported-map-')||issue==='reported-mixed-map')){
      done(Object.assign(Error('exit'),{code:128}),'','fatal: mmap failed: Invalid argument');
      return {};
    }
    if(!args.includes('hash-object')){
      done(null,respond(args,alternate),'');
      return {};
    }
    const stdin=new EventEmitter();
    stdin.end=input=>{
      const files=String(input).replace(/\n$/,'').split('\n');
      hashed.push(...files);
      if(issue.startsWith('mmap-')||persistent){
        done(Object.assign(Error('exit'),{code:128}),'','fatal: mmap failed: Invalid argument');
        return;
      }
      const mismatch=issue==='mismatch'||issue==='binary-mismatch'||compare&&(!alternate||issue==='launcher-mismatch');
      const output=files.map(file=>mismatch&&file===last?'f'.repeat(40):index.get(file)).join('\n');
      if(issue==='write'&&files.includes(last))appendFileSync(path.join(root,last),'// concurrent edit\n');
      done(null,output+'\n','');
    };
    return {stdin};
  });
  const key=require.resolve('../electron/lib/desk-ide-git.cjs');
  delete require.cache[key];
  t.after(()=>{delete require.cache[key];});
  const {pullLatest,autoPull}=require(key);
  const options={root,guard:async()=>{},signal:new AbortController().signal};
  if(cleanup)options.approveCleanup=async info=>{
    prompts.push(info);
    return cleanup.confirm?cleanup.confirm(info):cleanup.choice;
  };
  const run=(choice=true)=>mode==='auto'?autoPull(options):pullLatest({...options,
    approve:async info=>{
      prompts.push(info);
      if(issue==='reported-mixed-race')appendFileSync(path.join(root,last),'// concurrent change');
      return choice;
    },invalidate:()=>{}});
  function checkSafe(){
    for(const args of commands){
      assert.ok(!args.some(arg=>['checkout','restore','reset','stash','update-index','read-tree','add'].includes(arg)));
      if(args.includes('clean'))assert.ok(args.includes('-nd'));
      if(args.includes('pull'))assert.ok(args.includes('--rebase')&&args.includes('--no-stat'));
      if(args.includes('hash-object')){
        assert.ok(args.includes('--no-filters')&&args.includes('--stdin-paths'));
        assert.ok(!args.includes('-w'));
      }
    }
    assert.ok(prompts.every(info=>!info.restore.length&&!info.clean.length));
  }
  return {run,checkSafe,commands,prompts,names,hashed};
}

for(const mode of ['manual','auto']){
  for(const [fail,code,expected] of [
    ['checkout','GIT_CHECKOUT',['checkout .']],
    ['clean','GIT_CLEAN',['checkout .','clean -fd']],
    ['','',['checkout .','clean -fd','pull --rebase --no-stat']],
  ])test(mode+' confirmed text cleanup: '+(fail?fail+' failure':'complete'),async t=>{
    const h=await fixture(t,mode,'dirty-text',2,{choice:'clean',fail});
    if(code)await assert.rejects(h.run(),{code});
    else assert.equal((await h.run()).to,updated);
    assert.equal(h.prompts.length,1);
    assert.equal(h.prompts[0].automatic,mode==='auto');
    assert.ok(h.prompts[0].cleanup&&!h.prompts[0].uncertain);
    assert.deepEqual(h.prompts[0].restore,h.names);
    const mutations=h.commands.flatMap(args=>{
      const at=args.findIndex(s=>['checkout','clean','pull'].includes(s));
      return at<0||args.includes('-nd')?[]:[args.slice(at).join(' ')];
    });
    assert.deepEqual(mutations,expected);
  });
  for(const choice of [true,'clean'])test(mode+' refuses '+choice+' for 106 unverified binary sources',async t=>{
    const h=await fixture(t,mode,'binary-persistent',106,{choice});
    if(mode==='auto')await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW',reason:'GIT_SOURCE_VIEW'});
    else assert.equal((await h.run()).cancelled,true);
    assert.ok(!h.commands.some(c=>c.includes('checkout')||c.includes('-fd')||c.includes('pull')));
  });
}

test('failed preserving update reports the unreadable source view without discarding edits',async t=>{
  const h=await fixture(t,'manual','binary-persistent',106,{choice:'keep',fail:'pull'});
  await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW',reason:'GIT_SOURCE_VIEW'});
  assert.equal(h.commands.filter(c=>c.includes('pull')).length,1);
  assert.ok(!h.commands.some(c=>c.includes('checkout')||c.includes('-fd')||c.includes('stash')));
});

test('106 unverified Java entries trigger only a preserving fast-forward from the manual button',async t=>{
  const {confirmPull}=require('../electron/lib/desk-ide.cjs');
  const h=await fixture(t,'manual','binary-persistent',106,{confirm:confirmPull});
  const result=await h.run();
  assert.equal(result.restored,0);
  assert.equal(result.cleaned,0);
  assert.equal(result.to,updated);
  assert.ok(!h.commands.some(c=>c.includes('checkout')||c.includes('clean')||c.includes('stash')));
  const pulls=h.commands.filter(c=>c.includes('pull'));
  assert.equal(pulls.length,1);
  assert.deepEqual(pulls[0].slice(-5),['pull','--no-rebase','--ff-only','--no-autostash','--no-stat']);
});

for(const issue of ['reported-mixed','reported-mixed-map']){
  test(issue+' keeps only the real text edit in the preview, regardless of diff order',async t=>{
    const h=await fixture(t,'manual',issue,issue==='reported-mixed'?879:2);
    const result=await h.run('keep');
    assert.equal(result.to,updated);
    assert.equal(result.restored,0);
    assert.deepEqual(h.prompts[0].restore,['gradle.properties']);
    assert.equal(h.prompts[0].preserveOnly,true);
    assert.equal(h.commands.filter(c=>c.includes('pull')&&c.includes('--ff-only')).length,1);
    assert.ok(!h.commands.some(c=>c.includes('checkout')||c.includes('clean')||c.includes('stash')));
  });
}

test('mixed results can never be approved for a blanket checkout',async t=>{
  const h=await fixture(t,'manual','reported-mixed');
  assert.ok((await h.run(true)).cancelled);
  assert.ok(!h.commands.some(c=>c.includes('pull')||c.includes('checkout')||c.includes('clean')));
});

test('untracked drafts are included in a mixed preservation preview without running git clean',async t=>{
  const h=await fixture(t,'manual','reported-mixed-loose');
  assert.equal((await h.run('keep')).to,updated);
  assert.deepEqual(h.prompts[0].clean,['src/draft.java']);
  assert.deepEqual(h.prompts[0].restore,['gradle.properties']);
  assert.equal(h.prompts[0].preserveOnly,true);
  assert.ok(!h.commands.some(c=>c.includes('clean')||c.includes('checkout')));
});

test('automatic pulls stop on a genuine text edit amid binary noise',async t=>{
  const h=await fixture(t,'auto','reported-mixed');
  await assert.rejects(h.run(),{code:'GIT_AUTO_DIRTY'});
  assert.ok(!h.commands.some(c=>c.includes('pull')||c.includes('ls-remote')));
});

for(const issue of ['reported-mixed-edited','reported-mixed-race']){
  test(issue+' cannot hide real or concurrent source edits',async t=>{
    const h=await fixture(t,'manual',issue);
    await assert.rejects(h.run('keep'),{code:'GIT_SOURCE_VIEW'});
    assert.ok(!h.commands.some(c=>c.includes('pull')||c.includes('checkout')||c.includes('clean')));
  });
}

test('automatic build accepts a current upstream only after independently proving all 631 binary reports',async t=>{
  const h=await fixture(t,'auto','reported-same',631);
  const result=await h.run();
  assert.equal(result.to,initial);
  assert.equal(h.commands.filter(c=>c.includes('ls-remote')).length,1);
  assert.equal(h.commands.filter(c=>c.includes('pull')).length,0);
  assert.equal(h.hashed.length,1262);
  h.checkSafe();
});

test('an unreadable diff is never treated as empty when a real edit exists',async t=>{
  const h=await fixture(t,'auto','reported-map-edited');
  await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW',reason:'GIT_SOURCE_CHECK'});
  assert.ok(!h.commands.some(c=>c.includes('pull')||c.includes('ls-remote')));
  h.checkSafe();
});

test('an unreadable diff and failed hash-object can be resolved only by stable raw contents',async t=>{
  const h=await fixture(t,'auto','reported-map-same');
  assert.equal((await h.run()).to,initial);
  assert.equal(h.commands.filter(c=>c.includes('ls-remote')).length,1);
  assert.ok(!h.commands.some(c=>c.includes('pull')));
  h.checkSafe();
});

test('an edit during remote comparison blocks the automatic build even at matching HEAD',async t=>{
  const h=await fixture(t,'auto','reported-race');
  await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW'});
  assert.ok(!h.commands.some(c=>c.includes('pull')));
  h.checkSafe();
});

for(const mode of ['manual','auto']){
  test(mode+' pull updates once if a persistent binary report is disproved by raw file contents',async t=>{
    const h=await fixture(t,mode,'reported-update');
    assert.equal((await h.run()).to,updated);
    assert.equal(h.commands.filter(c=>c.includes('pull')).length,1);
    h.checkSafe();
  });
  test(mode+' pull never discards a real edit under persistent binary reports',async t=>{
    const h=await fixture(t,mode,'reported-edited');
    await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW'});
    assert.ok(!h.commands.some(c=>c.includes('pull')||c.includes('ls-remote')));
    h.checkSafe();
  });
  test(mode+' pull uses exact raw bytes when Git cannot mmap a source',async t=>{
    const h=await fixture(t,mode,'mmap-ok',7);
    assert.equal((await h.run()).to,updated);
    h.checkSafe();
  });
  test(mode+' pull preserves local changes when Git cannot mmap a source',async t=>{
    const h=await fixture(t,mode,'mmap-edited',7);
    await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW'});
    assert.ok(!h.commands.some(c=>c.includes('pull')||c.includes('ls-remote')));
    h.checkSafe();
  });
  if(process.platform==='win32')for(const issue of ['launcher-ok','launcher-dirty','launcher-mismatch','launcher-remote']){
    test(mode+' pull verifies a Windows launcher independently: '+issue,async t=>{
      const h=await fixture(t,mode,issue);
      if(issue==='launcher-ok'){
        const result=await h.run();
        assert.equal(result.to,updated);
        assert.equal(h.commands.filter(c=>c.includes('pull')).length,1);
        assert.ok(h.hashed.length>=2*h.names.length);
      }else{
        await assert.rejects(h.run(),e=>['GIT_SOURCE_VIEW','GIT_CHANGED'].includes(e.code));
        assert.ok(!h.commands.some(c=>c.includes('pull')||c.includes('ls-remote')));
        assert.deepEqual(h.prompts,[]);
      }
      h.checkSafe();
    });
  }
  test(mode+' pull accepts persistent stat-only modifications only after proving every raw blob matches',async t=>{
    const h=await fixture(t,mode,'',mode==='manual'?631:2);
    const result=await h.run();
    h.checkSafe();
    assert.equal(h.prompts.length,mode==='manual'?1:0);
    assert.deepEqual(new Set(h.hashed),new Set(h.names));
    assert.ok(h.commands.some(args=>args.includes('diff')&&args.includes('--numstat')));
    assert.equal(h.commands.filter(args=>args.includes('pull')&&args.includes('--rebase')).length,1);
    assert.equal(result.from,initial);
    assert.equal(result.to,updated);
  });

  test(mode+' pull recovers a transient binary diff only after matching raw blobs and a clean diff',async t=>{
    const h=await fixture(t,mode,'binary-recovered');
    const result=await h.run();
    h.checkSafe();
    assert.deepEqual(h.hashed.slice(0,h.names.length),h.names);
    const firstDiff=h.commands.findIndex(args=>args.includes('diff'));
    const proof=h.commands.findIndex(args=>args.includes('hash-object'));
    const remote=h.commands.findIndex(args=>args.includes('ls-remote')||args.includes('pull'));
    assert.ok(firstDiff>=0&&firstDiff<proof&&proof<remote);
    assert.ok(h.commands.slice(proof+1,remote).some(args=>args.includes('diff')));
    assert.equal(h.commands.filter(args=>args.includes('pull')&&args.includes('--rebase')).length,1);
    assert.equal(result.to,updated);
  });

  for(const issue of ['binary-persistent','binary-mismatch']){
    test(mode+' pull blocks '+issue+' before approval or network access',async t=>{
      const h=await fixture(t,mode,issue);
      await assert.rejects(h.run(),{code:'GIT_SOURCE_VIEW'});
      h.checkSafe();
      assert.deepEqual(h.hashed.slice(0,h.names.length),h.names);
      assert.deepEqual(h.prompts,[]);
      assert.ok(!h.commands.some(args=>args.includes('pull')||args.includes('ls-remote')));
    });
  }

  for(const issue of ['mismatch','mode','untracked','write','status','diff']){
    test(mode+' pull refuses persistent status with empty diff and '+issue,async t=>{
      const h=await fixture(t,mode,issue);
      await assert.rejects(h.run(),e=>['GIT_SOURCE_VIEW','GIT_CHANGED','GIT_AUTO_DIRTY'].includes(e.code));
      h.checkSafe();
      if(!['mode','untracked'].includes(issue))assert.ok(h.hashed.includes(h.names.at(-1)));
      assert.deepEqual(h.prompts,[]);
      assert.ok(!h.commands.some(args=>args.includes('pull')||args.includes('ls-remote')));
    });
  }
}
