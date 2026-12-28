'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {gitDirectory,findCommand}=require('./desk-ide-svn-detect.cjs');

const fail=code=>{throw Object.assign(Error(code),{code});};
const same=(a,b)=>!!a&&!!b&&path.relative(a,b)==='';
const windows=process.platform==='win32';

// A secondary reader only. Normal operations use the Git launcher on PATH.
// Only accept Git for Windows' known sibling links; never run a project binary.
async function windowsGit(launcher,root){
  if(!windows||!launcher||!/[\\/]Git[\\/](?:cmd|bin)[\\/]git\.exe$/i.test(launcher))return launcher;
  const home=path.dirname(path.dirname(launcher));
  const folder=path.join(home,'mingw64','bin');
  const file=path.join(folder,'git.exe');
  const inside=base=>{const relative=path.relative(base,file);return !path.isAbsolute(relative)&&!relative.startsWith('..'+path.sep);};
  if(inside(root)||inside(process.cwd()))return launcher;
  try{
    if(await fs.realpath(file)!==file)return launcher;
    const stat=await fs.lstat(file,{bigint:true});
    if(!stat.isFile()||stat.nlink>4n)return launcher;
    if(stat.nlink>1n){
      let aliases=1n;
      for(const name of ['git-upload-archive.exe','git-upload-pack.exe','git-receive-pack.exe']){
        const link=await fs.lstat(path.join(folder,name),{bigint:true}).catch(()=>null);
        if(link?.isFile()&&link.dev===stat.dev&&link.ino===stat.ino)aliases++;
      }
      if(aliases!==stat.nlink)return launcher;
    }
    return file;
  }catch{return launcher;}
}

async function repository(root){
  const dirs=await gitDirectory(root);
  if(!dirs)return;
  const file=path.join(dirs.dir,'HEAD');
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.size>4096||stat.nlink!==1||await fs.realpath(file)!==file)return;
  const head=(await fs.readFile(file,'utf8')).trim();
  const branch=/^ref: refs\/heads\/([^\s\p{Cc}]+)$/u.exec(head)?.[1];
  if(!branch&&!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(head))return;
  return {...dirs,branch:branch||''};
}

function command(git,root,signal){
  // A GUI may have inherited another checkout's Git environment. Keep the
  // user's normal Git configuration and credential manager, not those overrides.
  const env={...process.env};
  for(const key of Object.keys(env))if(/^GIT_/i.test(key))delete env[key];
  Object.assign(env,{GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GIT_OPTIONAL_LOCKS:'0',
    GIT_ALLOW_PROTOCOL:'http:https:ssh:git:file',GIT_NO_LAZY_FETCH:'1',LC_ALL:'C',LANGUAGE:'en'});
  const flags=['--no-pager','-c','core.quotepath=false','-c','core.fsmonitor=false',
    '-c','core.hooksPath='+(windows?'NUL':'/dev/null')];
  return (args,code='GIT_CHECK',timeout=20000,input)=>new Promise((resolve,reject)=>{
    const child=execFile(git,[...flags,...args],{cwd:root,env,windowsHide:true,shell:false,
      signal,timeout,maxBuffer:4*1024*1024,encoding:'utf8'},(error,stdout,stderr)=>{
      // Neither git diagnostics nor remote URLs belong in renderer messages.
      if(error&&code==='GIT_AUTO_PULL'){
        if(error.killed)code='GIT_AUTO_TIMEOUT';
        else if(/authentication failed|could not read username|permission denied|access denied|publickey|HTTP (?:401|403)|error: (?:401|403)/i.test(stderr))code='GIT_AUTO_AUTH';
        else if(/could not resolve|failed to connect|connection (?:timed out|refused|reset)|network is unreachable|unable to access|does not appear to be a git repository/i.test(stderr))code='GIT_AUTO_NETWORK';
      }
      if(error&&args===diffArgs&&/fatal: mmap failed:/i.test(stderr))code='GIT_DIFF_MMAP';
      if(error&&code==='GIT_SWITCH'){
        if(/already (?:checked out|used by worktree)/i.test(stderr))code='GIT_BRANCH_IN_USE';
        else if(/would be overwritten|would be removed|local changes|not uptodate/i.test(stderr))code='GIT_BRANCH_DIRTY';
        else if(/already exists/i.test(stderr))code='GIT_BRANCH_EXISTS';
      }
      if(error?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'&&code.startsWith('GIT_BRANCH'))code='GIT_BRANCH_LIMIT';
      if(error)reject(Object.assign(Error(code),{code}));
      else resolve(stdout);
    });
    child.stdin?.once?.('error',()=>reject(Object.assign(Error(code),{code})));
    child.stdin?.end(input);
  });
}

async function inProgress(dir){
  const files=['rebase-apply','rebase-merge','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','sequencer','index.lock'];
  return (await Promise.all(files.map(async name=>{
    try{await fs.lstat(path.join(dir,name));return true;}
    catch(e){return e.code!=='ENOENT';}
  }))).some(Boolean);
}

async function stamp(root,files,regularOnly=false){
  const stamps=[];
  for(let start=0;start<files.length;start+=24){
    stamps.push(...await Promise.all(files.slice(start,start+24).map(async name=>{
      const file=path.resolve(root,name);
      if(!file.startsWith(root+path.sep))fail('GIT_CHECK');
      const stat=await fs.lstat(file,{bigint:true}).catch(e=>{
        if(e.code!=='ENOENT')fail('GIT_CHANGED');
      });
      if(regularOnly&&(!stat?.isFile()||stat.nlink!==1n||await fs.realpath(file).catch(()=>null)!==file))
        throw sourceError('GIT_SOURCE_STATUS');
      return stat?[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'):'missing';
    })));
  }
  return JSON.stringify([files,stamps]);
}

// A read-filter or an inconsistent index can present the entire Java tree as
// dirty. Never discard files based solely on the porcelain status flags.
function sourceError(reason){
  return Object.assign(Error('GIT_SOURCE_VIEW'),{code:'GIT_SOURCE_VIEW',reason});
}

const diffArgs=['diff','--no-ext-diff','--no-textconv','--no-renames','--numstat','-z','--'];
// A failed mmap is not an empty diff. Only a stable status and a separate
// byte-for-byte proof can authorize a non-destructive sync in this case.
async function readDiff(git){
  try{return await git(diffArgs,'GIT_SOURCE_CHECK');}
  catch(error){if(error.code==='GIT_DIFF_MMAP')return null;throw error;}
}

const sourceExtensions=new Set(['.java','.kt','.aidl','.kts','.gradle']);
// A whole group of source files appearing as binary is not reliable evidence
// of user edits. This affects diagnostics only, never permission to overwrite.
function bulkBinarySources(report){
  let count=0;
  for(const row of (report||'').split('\0')){
    if(row.startsWith('-\t-\t')&&sourceExtensions.has(path.extname(row.slice(4)).toLowerCase())&&++count>=50)return true;
  }
  return false;
}

async function verifyChanges(git,restore){
  const report=await readDiff(git);
  if(report===null)throw Object.assign(sourceError('GIT_SOURCE_CHECK'),{binaryReport:null});
  if(!report&&restore.length)throw Object.assign(sourceError('GIT_SOURCE_STATUS'),{emptyDiff:true});
  const changed=new Set(),sources=new Map();
  for(const entry of report.split('\0')){
    if(!entry)continue;
    const parts=/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
    if(!parts)throw sourceError('GIT_SOURCE_STATUS');
    const file=parts[3],suffix=path.extname(file).toLowerCase();
    changed.add(file);
    if(!sourceExtensions.has(suffix))continue;
    if(parts[1]==='-'||parts[2]==='-')throw Object.assign(sourceError('GIT_SOURCE_BINARY'),{binaryReport:report});
    sources.set(suffix,(sources.get(suffix)||0)+1);
  }
  if(changed.size!==restore.length||restore.some(file=>!changed.has(file)))throw sourceError('GIT_SOURCE_STATUS');
  if(sources.size&&changed.size===restore.length){
    const content=await git(['diff','--ignore-cr-at-eol',...diffArgs.slice(1)],'GIT_SOURCE_CHECK');
    if(!content)throw sourceError('GIT_SOURCE_EOL');
  }
  for(const [suffix,count] of sources){
    if(count<50)continue;
    const tracked=await git(['ls-files','-z','--','*'+suffix],'GIT_SOURCE_CHECK');
    if(tracked.split('\0').filter(Boolean).length===count)throw sourceError('GIT_SOURCE_BULK');
  }
}

const statusArgs=['status','--porcelain=v2','-z','--untracked-files=all','--ignore-submodules=none'];

// Git for Windows can fail to mmap files that are readable normally. Hash
// the raw Git blob in bounded batches, with no filters or object writes.
async function changedFiles(root,files,expected,guard){
  const changed=[];
  let remaining=256*1024*1024;
  for(let i=0;i<files.length;i+=4){
    if(i%128===0)await guard();
    const matches=await Promise.all(files.slice(i,i+4).map(async(name,j)=>{
      const file=path.resolve(root,name),oid=expected[i+j];
      const stat=await fs.lstat(file);
      if(!stat.isFile()||stat.nlink!==1||stat.size>16*1024*1024||(remaining-=stat.size)<0)return null;
      const hash=createHash(oid.length===64?'sha256':'sha1').update('blob '+stat.size+'\0');
      const handle=await fs.open(file,'r');
      try{
        let size=0;
        for await(const chunk of handle.createReadStream({autoClose:false})){
          size+=chunk.length;
          if(size>stat.size)return null;
          hash.update(chunk);
        }
        return size===stat.size?hash.digest('hex')===oid:null;
      }finally{await handle.close();}
    })).catch(()=>null);
    if(!matches||matches.includes(null))return null;
    matches.forEach((same,j)=>{if(!same)changed.push(files[i+j]);});
  }
  return changed;
}

// Compare paths, not line positions: Git's diff order can differ from status.
// Real text edits may coexist with a whole tree of false binary reports.
function binaryPaths(diff,files){
  if(diff===null)return new Set(files);
  const pending=new Set(files),binary=new Set();
  for(const entry of diff.split('\0')){
    if(!entry)continue;
    const row=/^(-\t-|\d+\t\d+)\t([\s\S]+)$/.exec(entry);
    if(!row||!pending.delete(row[2]))return null;
    if(row[1]==='-\t-')binary.add(row[2]);
  }
  return pending.size?null:binary;
}

// Only ordinary unstaged files are eligible. hI is the index object ID;
// no -w, no clean filters and no conversion of working-tree line endings.
async function identicalToIndex(root,git,status,restore,guard,expectedStatus=status,binaryReport){
  const records=status.split('\0').filter(entry=>entry&&!entry.startsWith('? '));
  if(!restore.length||restore.length>20000||records.length!==restore.length)return false;
  const expected=[];
  for(const [i,entry] of records.entries()){
    const m=/^1 \.M N\.\.\. (100644|100755) \1 \1 ([0-9a-f]{40}|[0-9a-f]{64}) \2 ([^\p{Cc}\uFFFD]+)$/u.exec(entry);
    if(!m||m[3]!==restore[i]||/^[/"\\]|\\|(?:^|\/)\.\.?(?:\/|$)/.test(m[3]))return false;
    expected.push(m[2]);
  }
  const before=await stamp(root,restore,true);
  await guard();
  const output=await git(['hash-object','--no-filters','--stdin-paths'],'GIT_SOURCE_CHECK',60000,restore.join('\n')+'\n')
    .catch(error=>{if(error.code!=='GIT_SOURCE_CHECK')throw error;return null;});
  const ids=output?.trimEnd().split(/\r?\n/);
  const gitMatches=ids?.length===expected.length&&ids.every((oid,i)=>oid===expected[i]);
  await guard();
  if(await git(statusArgs,'GIT_SOURCE_CHECK')!==expectedStatus)return false;
  const diff=await readDiff(git);
  const persistent=diff!=='';
  if(persistent&&diff!==binaryReport)return false;
  if(!persistent&&!gitMatches&&output!==null)return false;
  let edits=[];
  if(persistent||!gitMatches){
    const binary=persistent?binaryPaths(diff,restore):new Set();
    if(!binary)return false;
    edits=await changedFiles(root,restore,expected,guard);
    if(!edits||!persistent&&edits.length)return false;
    // A genuinely changed binary source must never become a cleanup candidate.
    if(edits.some(name=>binary.has(name)&&sourceExtensions.has(path.extname(name).toLowerCase())))return false;
    await guard();
    if(await git(statusArgs,'GIT_SOURCE_CHECK')!==expectedStatus||await readDiff(git)!==diff)return false;
  }
  if(await stamp(root,restore,true)!==before)return false;
  return {persistentBinary:persistent,edits,...(edits.length&&{preserveOnly:true,proofStamp:before})};
}

// If the first view was inconsistent, never replace it with a different
// dirty set. Require either two clean rechecks or stable byte-for-byte
// equality with the index. Neither path authorizes checkout or clean.
async function reconcile(root,git,status,restore,untracked,guard,info,launcher){
  if(!restore.length)return false;
  try{
    await verifyChanges(git,restore);
    return false;
  }catch(error){
    if(error.code!=='GIT_SOURCE_VIEW'||error.reason==='GIT_SOURCE_EOL'||
      (untracked.length&&error.binaryReport===undefined))throw error;
    let proof;
    for(let attempt=0;attempt<2;attempt++){
      await guard();
      const next=await git(statusArgs,'GIT_SOURCE_CHECK');
      if(next){
        const recheck=error.emptyDiff||error.binaryReport!==undefined;
        if(attempt||!recheck||next!==status)throw error;
        proof=await identicalToIndex(root,git,status,restore,guard,status,error.binaryReport);
        if(proof)break;
        // A second view can establish a clean checkout, never authorize cleanup.
        if(untracked.length||!launcher||!await confirmCleanView(root,launcher,guard,info,status,restore))throw error;
        return {git:launcher};
      }
      if(untracked.length)throw error;
      await verifyChanges(git,[]);
    }
    const identity=(await git(['rev-parse','--abbrev-ref','HEAD'],'GIT_SOURCE_CHECK')).trim();
    if(identity!==info.branch||(await git(['rev-parse','--verify','HEAD'],'GIT_SOURCE_CHECK')).trim()!==info.head)
      fail('GIT_CHANGED');
    return {git,...proof};
  }
}

async function confirmCleanView(root,git,guard,info,status,restore){
  if((await checkoutInfo(root,git,guard)).base!==info.base)fail('GIT_CHANGED');
  if(await git(statusArgs,'GIT_SOURCE_CHECK')||await readDiff(git)!=='')return false;
  if(!await identicalToIndex(root,git,status,restore,guard,''))return false;
  if((await checkoutInfo(root,git,guard)).base!==info.base)fail('GIT_CHANGED');
  return true;
}

async function verifyCheckout(root,git,guard){
  await guard();
  const repo=await repository(root).catch(()=>null);
  if(!repo)fail('GIT_NOT_ROOT');
  const {dir}=repo;
  if(await inProgress(dir))fail('GIT_BUSY');
  const [top,actual]=(await git(['rev-parse','--show-toplevel','--absolute-git-dir'])).trimEnd().split(/\r?\n/);
  if(!same(root,top)||!same(dir,actual))fail('GIT_NOT_ROOT');
  return repo;
}

async function checkoutInfo(root,git,guard){
  const {dir,branch}=await verifyCheckout(root,git,guard);
  if(!branch)fail('GIT_UPSTREAM');
  const format='%(objectname)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)';
  const [head,upstream,remote,ref]=(await git(['for-each-ref','--count=1','--format='+format,
    'refs/heads/'+branch])).trimEnd().split('\0');
  if(!head||!upstream||!remote||!ref?.startsWith('refs/heads/')||remote.startsWith('-')||
    /[\p{Cc}\p{Cf}]/u.test(branch+upstream+remote+ref))fail('GIT_UPSTREAM');
  const url=remote==='.'?'.':(await git(['remote','get-url','--',remote],'GIT_UPSTREAM')).trim();
  if(!url||/[\r\n]/.test(url))fail('GIT_UPSTREAM');
  return {branch,upstream,head,remote,ref,base:JSON.stringify([dir,head,branch,upstream,remote,ref,url])};
}

// Read-only comparison: no fetch, no writes to tracking refs or the worktree.
async function checkRemote({root,guard,signal}){
  const launcher=await findCommand('git',process.env,root,signal);
  if(!launcher)fail('GIT_UNAVAILABLE');
  const git=command(launcher,root);
  const before=await checkoutInfo(root,git,guard);
  return compareUpstream(root,git,guard,before);
}

async function compareUpstream(root,git,guard,before){
  const {branch,upstream,head,remote,ref}=before;
  await guard();
  const answer=await git(['ls-remote','--exit-code','--heads','--',remote,ref],'GIT_REMOTE',45000);
  const match=/^([a-f0-9]{40}|[a-f0-9]{64})\t([^\r\n]+)\r?\n?$/.exec(answer);
  if(!match||match[2]!==ref||match[1].length!==head.length)fail('GIT_REMOTE');
  if((await checkoutInfo(root,git,guard)).base!==before.base)fail('GIT_CHANGED');
  await guard();
  return {branch,upstream,head,remoteHead:match[1]};
}

async function review(root,git,guard,automatic=false,launcher,allowCleanup=false,verifyClean=false){
  const info=await checkoutInfo(root,git,guard);
  const status=await git(statusArgs);
  const restore=[],untracked=[];
  for(const entry of status.split('\0')){
    if(!entry)continue;
    if(entry.startsWith('? '))untracked.push(entry.slice(2));
    else if(entry.startsWith('1 .')&&!entry.startsWith('1 ..')&&entry[5]==='N')restore.push(entry.split(' ').slice(8).join(' '));
    else if(entry.startsWith('u ')||entry[5]==='S')fail('GIT_BUSY');
    else fail('GIT_STAGED');
  }
  if(restore.length+untracked.length>20000||/[\uFFFD]/.test(status))fail('GIT_CHECK');
  let recovered,uncertain=false,bulkBinary=false;
  try{
    recovered=await reconcile(root,git,status,restore,untracked,guard,info,launcher);
  }catch(error){
    // An unresolved view is never a list of files approved for deletion.
    // A manual update may still try a non-destructive fast-forward.
    bulkBinary=bulkBinarySources(error.binaryReport);
    if(automatic&&bulkBinary)throw sourceError('GIT_SOURCE_VIEW');
    if(!allowCleanup||automatic||error.code!=='GIT_SOURCE_VIEW'||
      !['GIT_SOURCE_BINARY','GIT_SOURCE_CHECK','GIT_SOURCE_BULK','GIT_SOURCE_EOL'].includes(error.reason))throw error;
    await guard();
    if(await git(statusArgs)!==status)fail('GIT_CHANGED');
    uncertain=true;
  }
  if(recovered){
    restore.splice(0,restore.length,...(recovered.edits||[]));
    if(untracked.length)recovered.preserveOnly=true;
  }
  const dirty=!!(restore.length||untracked.length);
  if(automatic&&dirty&&!allowCleanup)fail('GIT_AUTO_DIRTY');
  // clean -nd also lists empty build folders that status never reports.
  // With no untracked files there is nothing to discard, even after recovery.
  const cleanup=allowCleanup&&dirty;
  const scoped=!!(cleanup&&recovered);
  const previewClean=cleanup&&!uncertain&&(!scoped||untracked.length);
  const dry=previewClean||verifyClean||(!cleanup&&!automatic&&untracked.length&&!recovered?.preserveOnly)?await git(['clean','-nd']):'';
  const clean=!cleanup&&recovered?.preserveOnly?untracked:dry.split(/\r?\n/).filter(line=>line.startsWith('Would remove ')).map(line=>line.slice(13));
  if(previewClean&&(/\uFFFD/.test(dry)||untracked.length&&!clean.length))fail('GIT_CHECK');
  await guard();
  return {...info,restore,clean,git,...recovered,cleanup,scoped,uncertain,bulkBinary,status,
    tracked:await stamp(root,restore),loose:await stamp(root,untracked),dry};
}

async function prepare(root,guard,automatic,signal,approveCleanup){
  const launcher=await findCommand('git',process.env,root,signal);
  if(!launcher)fail('GIT_UNAVAILABLE');
  const secondary=await windowsGit(launcher,root);
  return review(root,command(launcher,root),guard,automatic,
    secondary===launcher?undefined:command(secondary,root),typeof approveCleanup==='function');
}

// The CLI's optional diffstat can fail to mmap a newly checked-out source
// after a successful fast-forward. The UI uses the actual HEAD, not diffstat.
const pullArgs=['-c','rebase.autoStash=false','-c','pull.autostash=false','pull','--rebase','--no-stat'];
const keepArgs=['-c','merge.autoStash=false','-c','pull.autostash=false','pull',
  '--no-rebase','--ff-only','--no-autostash','--no-stat'];

async function pullLatest({root,guard,approve,approveCleanup,invalidate}){
  const before=await prepare(root,guard,false,undefined,approveCleanup);
  return updateReviewed(root,guard,before,false,approve,approveCleanup,invalidate);
}

async function updateReviewed(root,guard,before,automatic,approve,approveCleanup,invalidate){
  const {git,branch,upstream,restore,clean,remote,ref,head}=before;
  const preview={root,branch,upstream,restore:[...restore],clean:[...clean]};
  const choice=before.cleanup
    ?await approveCleanup({...preview,cleanup:true,automatic,uncertain:before.uncertain,scoped:before.scoped})
    :await approve({...preview,preserveOnly:!!before.preserveOnly});
  const keep=!automatic&&choice==='keep';
  if(before.uncertain&&!keep)return {cancelled:true};
  if(!keep&&(before.cleanup?choice!=='clean':choice!==true||before.preserveOnly))return {cancelled:true};
  await guard();
  // Verify upstream access before abandoning any local changes.
  await git(['ls-remote','--exit-code','--heads','--',remote,ref],'GIT_REMOTE',45000);
  const now=await review(root,git,guard,automatic,undefined,before.cleanup);
  if(now.base!==before.base||now.tracked!==before.tracked||now.loose!==before.loose||now.dry!==before.dry||now.scoped!==before.scoped||
    now.cleanup!==before.cleanup||now.uncertain!==before.uncertain||before.cleanup&&now.status!==before.status||
    now.preserveOnly!==before.preserveOnly||now.proofStamp!==before.proofStamp)
    fail('GIT_CHANGED');
  await guard();
  invalidate?.();
  if(keep){
    // Git must refuse a conflicting fast-forward. Never fall back to a
    // destructive checkout, stash or rebase on this path.
    await git(keepArgs,'GIT_KEEP_FAILED',300000).catch(error=>{
      if(before.bulkBinary&&now.bulkBinary)throw sourceError('GIT_SOURCE_VIEW');
      throw error;
    });
    const to=(await git(['rev-parse','--verify','HEAD'],'GIT_KEEP_FAILED')).trim();
    return {branch,upstream,from:head,to,restored:0,cleaned:0};
  }
  const fullCleanup=before.cleanup&&!before.scoped;
  if(fullCleanup||restore.length){
    // Reconciled entries are a subset of 'git status'. Do not rewrite
    // anything outside that list, even for wildcard-like or Unicode paths.
    if(before.scoped){
      await git(['--literal-pathspecs','checkout','--pathspec-from-file=-','--pathspec-file-nul'],
        'GIT_CHECKOUT',120000,restore.join('\0')+'\0');
    }else await git(['checkout','.'],'GIT_CHECKOUT',120000);
    // Restoring an edited .gitignore may expose new paths. Never remove them
    // without a fresh preview, even if checkout itself was successful.
    const after=await review(root,git,guard,false,undefined,false,fullCleanup||!!clean.length).catch(()=>fail('GIT_AFTER_CHECKOUT'));
    if(after.base!==before.base||after.restore.length||after.loose!==now.loose||after.dry!==now.dry)
      fail('GIT_AFTER_CHECKOUT');
  }
  if(fullCleanup||clean.length){
    await guard();
    await git(['clean','-fd'],'GIT_CLEAN',120000);
  }
  await guard();
  try{
    await git(pullArgs,automatic?'GIT_AUTO_PULL':'GIT_PULL',300000);
  }catch(error){
    if(await inProgress((await repository(root)).dir))fail('GIT_CONFLICT');
    if(automatic)throw error;
    fail('GIT_PULL');
  }
  if(automatic){
    const after=await review(root,git,guard,true);
    if(before.branch!==after.branch||before.upstream!==after.upstream)fail('GIT_CHANGED');
    return {branch,from:head,to:after.head,restored:restore.length,cleaned:clean.length};
  }
  const to=(await git(['rev-parse','--verify','HEAD'],'GIT_PULL')).trim();
  return {branch,upstream,from:head,to,restored:restore.length,cleaned:clean.length};
}

// A saved plan is not cleanup consent. Only a fresh main-process prompt
// for this particular working tree can authorize a destructive update.
async function autoPull({root,guard,signal,approveCleanup}){
  await guard();
  const before=await prepare(root,guard,true,signal,approveCleanup);
  const {git}=before;
  await guard();
  if(before.cleanup)return updateReviewed(root,guard,before,true,undefined,approveCleanup);
  if(before.persistentBinary){
    const {head,remoteHead,branch}=await compareUpstream(root,git,guard,before);
    if(head===remoteHead){
      // Keep the build gate: a clean commit comparison alone is insufficient.
      const now=await review(root,git,guard,true);
      if(now.base!==before.base)fail('GIT_CHANGED');
      return {branch,from:head,to:head};
    }
  }
  try{
    await git(pullArgs,'GIT_AUTO_PULL',300000);
  }catch(error){
    const repo=await repository(root).catch(()=>null);
    if(repo&&await inProgress(repo.dir))fail('GIT_CONFLICT');
    throw error;
  }
  await guard();
  const after=await review(root,git,guard,true);
  if(before.branch!==after.branch||before.upstream!==after.upstream)fail('GIT_CHANGED');
  return {branch:before.branch,from:before.head,to:after.head};
}

async function branchClient({root,guard,signal},readOnly=false){
  const executable=await findCommand('git',process.env,root,signal);
  if(!executable)fail('GIT_UNAVAILABLE');
  const git=command(executable,root,readOnly?signal:undefined);
  const switchTo=async args=>{
    try{await git(args,'GIT_SWITCH',120000);}
    catch(error){
      if(error.code==='GIT_BRANCH_DIRTY'){
        await guard();
        const report=await readDiff(git).catch(()=>null);
        if(report===null||bulkBinarySources(report))throw sourceError('GIT_SOURCE_VIEW');
      }
      throw error;
    }
  };
  return {git,switchTo,verify:()=>verifyCheckout(root,git,guard)};
}

module.exports={repository,pullLatest,autoPull,checkRemote,branchClient};
