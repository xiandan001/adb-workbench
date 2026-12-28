'use strict';

const {branchClient}=require('./desk-ide-git.cjs');
const fail=code=>{throw Object.assign(Error(code),{code});};
const limit=20000;
const validOid=value=>typeof value==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
// Never treat a value from the renderer as a revision expression or option.
const validName=name=>typeof name==='string'&&name.length>0&&name.length<=1024&&
  !/^-|^HEAD$|^@$|[~^:?*\[\s\\\p{Cc}\p{Cf}\uFFFD]|\.\.|@\{|(?:^|\/)\.|\.lock(?:\/|$)|[./]$|\/\//u.test(name);
const validRemote=value=>validName(value)&&!value.includes('/')&&!/[<>|"]/.test(value);
const lines=out=>out.split(/\r?\n/).filter(Boolean);

async function remoteHeads(git,remote,branch){
  const args=['ls-remote','--heads','--',remote];
  if(branch)args.push('refs/heads/'+branch);
  const rows=[];
  for(const line of lines(await git(args,'GIT_BRANCH_REMOTE',45000))){
    const [oid,ref]=line.split('\t');
    if(!validOid(oid)||!ref?.startsWith('refs/heads/'))fail('GIT_BRANCH_REMOTE');
    const name=ref.slice('refs/heads/'.length);
    if(validName(name)&&(!branch||name===branch))rows.push({remote,name,oid});
    if(rows.length>limit)fail('GIT_BRANCH_LIMIT');
  }
  return rows;
}

async function readBranches(client,guard,refresh=false){
  const {git,verify}=client;
  const repo=await verify();
  const format='%(refname)%00%(objectname)%00%(upstream)%00%(symref)';
  const [refs,configured]=await Promise.all([
    git(['for-each-ref','--count='+(limit+1),'--format='+format,'refs/heads/','refs/remotes/'],'GIT_BRANCH_INVALID'),
    git(['remote'],'GIT_BRANCH_REMOTE'),
  ]);
  const remotes=lines(configured).filter(validRemote);
  const rows=lines(refs),local=[],remote=[];
  if(rows.length>limit)fail('GIT_BRANCH_LIMIT');
  for(const line of rows){
    const [ref,oid,tracking,symbolic]=line.split('\0');
    if(symbolic||!validOid(oid))continue;
    if(ref.startsWith('refs/heads/')){
      const name=ref.slice('refs/heads/'.length);
      const upstream=tracking?.startsWith('refs/remotes/')?tracking.slice('refs/remotes/'.length):'';
      if(validName(name))local.push({name,oid,upstream:validName(upstream)?upstream:''});
    }else if(!refresh){
      const match=/^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref);
      if(match&&remotes.includes(match[1])&&validName(match[2]))
        remote.push({remote:match[1],name:match[2],oid});
    }
  }
  const current=repo.branch;
  const head=current?local.find(row=>row.name===current)?.oid:
    (await git(['rev-parse','--verify','HEAD'],'GIT_BRANCH_STALE')).trim();
  if(!head)fail('GIT_BRANCH_STALE');
  if(refresh){
    if(remotes.length>16)fail('GIT_BRANCH_LIMIT');
    for(const name of remotes){
      await guard();
      const heads=await remoteHeads(git,name);
      if(remote.length+heads.length>limit)fail('GIT_BRANCH_LIMIT');
      remote.push(...heads);
    }
  }
  await guard();
  return {current,head,local,remote,remotes};
}

async function listBranches(options,refresh=false){
  return readBranches(await branchClient(options,true),options.guard,refresh);
}

async function switchBranch(options,request){
  const {branch,remote='',head,current,oid}=request;
  if(!validName(branch)||!validOid(oid)||!validOid(head)||current!==''&&!validName(current)||
    remote!==''&&!validRemote(remote))fail('GIT_BRANCH_INVALID');
  const client=await branchClient(options);
  const {git,verify}=client,{guard}=options;
  const state=await readBranches(client,guard);
  if(state.current!==current||state.head!==head)fail('GIT_BRANCH_STALE');
  const existing=state.local.find(row=>row.name===branch);
  if(!remote&&existing?.oid!==oid)fail('GIT_BRANCH_STALE');
  if(remote){
    if(!state.remotes.includes(remote))fail('GIT_BRANCH_INVALID');
    if(existing&&existing.upstream!==remote+'/'+branch)fail('GIT_BRANCH_EXISTS');
  }
  const result={from:current,branch};
  if(existing&&current===branch)return result;
  const staged=async()=>{
    if(await git(['diff','--cached','--no-ext-diff','--no-textconv','--name-only','-z','--']))fail('GIT_STAGED');
  };
  await staged();
  const ref=existing?'refs/heads/'+branch:'refs/remotes/'+remote+'/'+branch;
  const args=['switch','--no-guess','--no-overwrite-ignore','--no-recurse-submodules'];
  if(existing){
    args.push('--',branch);
  }else{
    const target=await remoteHeads(git,remote,branch);
    if(target.length!==1||target[0].oid!==oid)fail('GIT_BRANCH_STALE');
    await guard();
    await git(['fetch','--no-tags','--no-prune','--no-recurse-submodules','--no-write-fetch-head',
      '--refmap=','--',remote,'refs/heads/'+branch+':'+ref],'GIT_BRANCH_REMOTE',120000);
    await staged();
    args.push('--track','-c',branch,'--',ref);
  }
  if((await verify()).branch!==current)fail('GIT_BRANCH_STALE');
  // Both refs can move while a network request or another IDE is running.
  const tips=lines(await git(['rev-parse','--revs-only','--end-of-options','HEAD',ref],'GIT_BRANCH_STALE'));
  if(tips.length!==2||tips[0]!==head||tips[1]!==(existing?.oid??oid))fail('GIT_BRANCH_STALE');
  await guard();
  await client.switchTo(args);
  const after=await verify().catch(()=>fail('GIT_BRANCH_REFRESH'));
  if(after.branch!==branch)fail('GIT_BRANCH_REFRESH');
  return result;
}

module.exports={listBranches,switchBranch};
