'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { scan, limit } = require('./desk-ide-index.cjs');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { tr } = require('./localization.cjs');
const { atomicWriteAsync } = require('./ai-workspace-store-async.cjs');
const { sanitize } = require('./ai-workspace-evidence.cjs');

const editors = { code: 'Code.exe', studio: 'studio64.exe' };
const refuse = code => { throw Object.assign(new Error(code), { code }); };
const invalid = () => refuse('INVALID');

async function identity(file, executable) {
  if (!file || typeof file !== 'string' || !path.isAbsolute(file) || file.startsWith('\\\\')) invalid();
  if (await fs.realpath(file) !== file) invalid();
  const stat = await fs.lstat(file);
  if (executable ? !stat.isFile() || path.basename(file).toLowerCase() !== executable.toLowerCase()
    : !stat.isDirectory() || path.dirname(file) === file) invalid();
  return {file, ino:String(stat.ino), birth:stat.birthtimeMs};
}
async function checkIdentity(value, executable) {
  const actual = await identity(value.file, executable);
  if (actual.ino !== value.ino || actual.birth !== value.birth) refuse('STALE');
}
function launch(executable,args) {
  return new Promise((resolve,reject)=>{
    const child = spawn(executable,args,{shell:false,windowsHide:true,stdio:'ignore',cwd:path.dirname(executable)});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}
async function revealApk(file) {
  // Keep Windows shell extensions outside the main process. Only the host's
  // verified absolute APK path is passed, as a separate argument without cmd.
  if (process.platform==='win32') {
    const exe=path.join(process.env.SystemRoot,'explorer.exe');
    return launch(exe,['/select,',file]);
  }
  require('electron').shell.showItemInFolder(file);
}
function editorArgs(editor,file,location) {
  if (!location) return [file];
  return editor === 'code' ? ['--goto',file+':'+location.line+':'+location.column]
    : ['--line',String(location.line),'--column',String(Math.max(0,location.column-1)),file];
}

async function preflight({ deviceId, packageName }, current, { resolve, adb }) {
  if (typeof deviceId !== 'string' || !deviceId || deviceId.length>256 ||
    typeof packageName !== 'string' || packageName.length>200 ||
    (packageName && !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName))) invalid();
  const ref = resolve(deviceId);
  if (ref.transport !== 'adb' || !ref.transportId || !ref.serverSession) refuse('OFFLINE');
  const check = () => {
    if (!current()) refuse('STALE');
    resolve(deviceId,{deviceRef:ref,requireBinding:true});
  };
  const query = async (...args) => {
    check();
    const response = await adb(['-s',deviceId,'shell',...args],{ deviceRef:ref,timeoutMs:6000,maxBuffer:1024*1024 });
    check();
    return response.ok ? response.stdout.trim() : '';
  };
  const api = await query('getprop','ro.build.version.sdk');
  if (!/^\d{1,3}$/.test(api)) refuse('OFFLINE');
  const disk = await query('df','-k','/data');
  const available = /^\S+\s+\d+\s+\d+\s+(\d+)\s+\d+%/m.exec(disk);
  const info = { api:+api, freeMiB: available ? Math.floor(+available[1]/1024) : null };
  if (packageName) {
    const data = await query('dumpsys','package',packageName);
    const flags = /^\s*(?:pkgFlags|flags)=\[(.*?)\]/m.exec(data);
    const pid = await query('pidof',packageName);
    info.installed = data.includes('Package ['+packageName+']') ? true : /Unable to find package|Unknown package/i.test(data) ? false : null;
    info.debuggable = info.installed && flags ? /\bDEBUGGABLE\b/.test(flags[1]) : null;
    info.version = /^\s*versionName=([^\r\n]{1,80})/m.exec(data)?.[1];
    info.pid = /^\d+(?:\s+\d+)*$/.test(pid) ? pid.slice(0,70) : '';
  }
  return info;
}

function createIde({ settings, choose, exportTo, start=launch, resolve, adb, approve, now, interval,
  discovery,activity,approveBuild,build,chooseKeystore,keystore,reveal,safeStorage,onFinish,trash,svn,approvePull,approveCleanup,autoPull }) {
  const keys=require('./desk-ide-key-selection.cjs').createKeySelection({chooseKeystore,keystore});
  const traceLocations=require('./trace-assistant-source.cjs').createTraceLookup();
  const plans=require('./desk-ide-plans.cjs').createBuildPlans({settings,keys,safeStorage});
  let pending, transfer, overviewRead, processRead, traceRead, config, results = [];
  const debug=require('./desk-ide-debug.cjs').createDebugSessions({
    resolve,adb,approve,start,now,interval,directory:path.dirname(settings),
  });
  const jobs=require('./desk-ide-jobs.cjs').createBuildJobs({
    settings,resolve,adb,activity,onFinish,trash,
    approveBuild:approval=>approveBuild(fingerprintWarning?{...approval,warning:fingerprintWarning}:approval),
    buildGroup:build?undefined:require('./desk-ide-build.cjs').runBuildGroup,build:async target=>{
      const current=()=>!target.signal.aborted;
      const check=async packageName=>{
        if(!target.deploy||!packageName||!current())return;
        resolve(target.deviceId,{deviceRef:target.deviceRef,requireBinding:true});
        return preflight({deviceId:target.deviceId,packageName},current,{resolve,adb});
      };
      const previous=await check(target.packageName);
      const result=await (build||require('./desk-ide-build.cjs').runBuild)(target);
      const after=await check(result.packageName).catch(()=>null);
      if(after)return {...result,previous,current:after};
      return result;
    },
  });
  let discovered,project,book,library,fingerprintWarning,git;
  async function inspect(signal) {
    const scan=discovery||require('./desk-ide-discovery.cjs');
    if(!discovered)discovered=scan.discoverEditors().catch(()=>({}));
    const paths=await discovered;
    await Promise.all(Object.keys(editors).map(async key=>{
      if(config[key]){
        try{await checkIdentity(config[key],editors[key]);return;}
        catch{delete config[key];}
      }
      if(paths[key])config[key]=await identity(paths[key],editors[key]).catch(()=>null);
    }));
    project=null;git=null;
    if(config.root){
      await checkIdentity(config.root);
      project=await scan.inspectProject(config.root.file,signal);
      const repo=await require('./desk-ide-git.cjs').repository(config.root.file).catch(()=>null);
      if(repo)git={branch:repo.branch};
    }
  }
  function buildItem(input,variants,module,root){
    const variant=variants.get(input?.variant);
    if(!variant||(variant.packageName||'')!==(input.packageName||''))refuse('VARIANT');
    const signingConfig=input.signingConfig??'';
    if(typeof signingConfig!=='string'||(signingConfig&&!module.signingConfigs?.includes(signingConfig)))refuse('SIGNING');
    if(input.externalSigning&&signingConfig)refuse('SIGNING');
    const externalSigning=input.externalSigning?keys.take(input.externalSigning,root):undefined;
    return {variant:variant.name,packageName:variant.packageName||'',signingConfig,externalSigning,
      flavor:variant.flavor,flavorNames:variant.flavorNames,buildType:variant.buildType};
  }
  async function startBuild(request,valid,retryJob) {
    if(!config.root||request.root!==config.root.file)refuse('PROJECT');
    const root=config.root;
    const batch=request.action==='buildBatch';
    if(jobs.busy()&&(!batch||!request.planId||!jobs.canQueue()))refuse('BUSY');
    if(batch){
      if(request.deploy||request.deviceId||!Array.isArray(request.items)||!request.items.length||
          request.items.length>1024||request.items.some(row=>!row||row.deploy||row.deviceId||row.module)||
          new Set(request.items.map(row=>row.variant)).size!==request.items.length)invalid();
    }else{
      if(typeof request.deploy!=='boolean')refuse('VARIANT');
      if(request.deploy&&(!request.deviceId||typeof request.deviceId!=='string'||request.deviceId.length>256))invalid();
    }
    const scan=discovery||require('./desk-ide-discovery.cjs');
    const verifyRoot=async()=>{
      if(config.root!==root)refuse('STALE');
      await checkIdentity(root);
    };
    await verifyRoot();
    if(request.autoPull!==undefined&&typeof request.autoPull!=='boolean')invalid();
    const saved=batch&&request.planId?await plans.get(root.file,request.module,request.planId):null;
    if(saved&&saved.revision!==request.planRevision)refuse('PLAN_STALE');
    const shouldPull=batch&&(request.autoPull??saved?.autoPull??false);
    if(shouldPull){
      const guard=async()=>{
        if(!valid())refuse('STALE');
        if(jobs.busy()||jobs.maintaining()||debug.current())refuse('BUSY');
        await verifyRoot();
        if(!valid())refuse('STALE');
      };
      await guard();
      // Run once at the batch boundary, before resolving Gradle inputs,
      // signing references or plan approval against the new checkout.
      overviewRead?.abort();traceRead?.abort();
      const update=autoPull||require('./desk-ide-git.cjs').autoPull;
      try{
        const result=await update({root:root.file,guard,signal:pending.signal,approveCleanup});
        if(result?.cancelled)return {cancelled:true};
      }finally{
        results=[];jobs.forget();
      }
      await guard();
      if(saved&&(await plans.get(root.file,request.module,saved.id)).revision!==saved.revision)refuse('PLAN_STALE');
    }
    const info=await scan.inspectProject(root.file,pending.signal,{variantDetails:true});
    if(shouldPull)project=info;
    const module=info.modules.find(row=>row.path===request.module);
    if(!info.wrapper)refuse('WRAPPER');
    if(!module)refuse('VARIANT');
    const variants=new Map(module.variants.map(row=>[row.name,row]));
    const target={root:root.file,studio:config.studio?.file,module:module.path,moduleDir:module.dir};
    const inputs=batch?await plans.buildInputs(request.items,root,module,()=>{if(!valid())refuse('STALE');}):[request];
    const items=inputs.map(input=>buildItem(input,variants,module,root));
    const checked=saved&&shouldPull===!!saved.autoPull
      ?await plans.consent(root,module,items,request.planId,request.planRevision,pending.signal,!!retryJob):null;
    fingerprintWarning=checked?.unverified;
    const consent=fingerprintWarning?null:checked;
    if(jobs.busy()&&!consent)refuse('BUSY');
    if(checked)Object.assign(target,{planId:request.planId,planRevision:request.planRevision,planName:checked.name||retryJob?.planName});
    if(!valid())refuse('STALE');
    // Validate the pending target against a fresh, bounded static inspection.
    // A queue outlives the renderer and may run while Gradle files are edited.
    const verifyFiles=async item=>{
      await verifyRoot();
      if(!item)return;
      if(checked&&(await plans.get(root.file,module.path,request.planId)).revision!==request.planRevision)refuse('STALE');
      if(consent)await consent.verify();
      const now=await scan.inspectProject(root.file,undefined,{variantDetails:true});
      const app=now.modules.find(row=>row.path===module.path);
      const next=app?.variants.find(row=>row.name===item.variant);
      if(!now.wrapper||!next||app.dir!==module.dir||
          JSON.stringify(next)!==JSON.stringify(variants.get(item.variant))||
          (item.signingConfig&&!app.signingConfigs?.includes(item.signingConfig)))refuse('STALE');
    };
    const result=batch
      ?await jobs.beginBatch({...target,items,autoPull:shouldPull},valid,verifyFiles,consent)
      :await jobs.begin({...target,...items[0],deviceId:request.deploy?request.deviceId:'',deploy:request.deploy},valid,verifyRoot);
    if(result.job)keys.clear();
    return shouldPull?{...result,project:info,pulled:true}:result;
  }
  async function save() { await atomicWriteAsync(settings,JSON.stringify(config)); }
  const summary = () => ({ root:config.root?.file || '', configured:Object.keys(editors).filter(key=>config[key]?.file),
    project,...(git&&{git}),projects:book?.list()||[],debug:debug.current() });
  async function handle(request,current=()=>true) {
    const {action,editor}=request || {};
    if(['workspace','history','job','reveal','build','buildBatch','retry','stopBuild'].includes(action))await jobs.load();
    if(action==='history')return {history:jobs.list()};
    if(action==='job'){
      const job=jobs.get(request.id);
      return job&&Number.isSafeInteger(job.revision)&&job.revision===request.revision
        ?{unchanged:true}:{job:job||null};
    }
    if(action==='releaseKey'){keys.release(request.token);return {};}
    if(action==='svnBatchStatus'){
      const progress=transfer?.progress;
      if(!progress||progress.token!==request.token)return {progress:null};
      const cursor=Number.isSafeInteger(request.cursor)&&request.cursor>=0?request.cursor:0;
      return {progress:{...progress,finished:progress.finished.slice(cursor)}};
    }
    if(action==='svnCancel'){
      if(transfer&&transfer===pending)transfer.abort();
      return {};
    }
    if(action==='stopBuild')return {stopping:jobs.cancel(request.id)};
    if(action==='gitBranchesCancel'){
      if(pending?.branchRoot&&pending.branchRoot===request.root)pending.abort();
      return {};
    }
    if(jobs.busy()&&(action==='project'||(action==='find'&&!config?.root)))refuse('BUSY');
    if(action==='processes'){
      processRead?.abort();
      const reader=processRead=new AbortController();
      try{
        return {processes:await require('./desk-ide-process.cjs').listDebugProcesses({
          deviceId:request.deviceId,resolve,adb,signal:reader.signal,current:()=>!reader.signal.aborted&&current(),
        })};
      }finally{if(processRead===reader)processRead=null;}
    }
    const passive=action==='overview'&&!!config;
    if (pending && !passive && action!=='cancel') refuse('BUSY');
    if (action === 'cancel') { pending?.abort();overviewRead?.abort();processRead?.abort();keys.clear();return {}; }
    const operation = new AbortController();
    if(action==='gitBranches')operation.branchRoot=request.root;
    if(action==='traceFind'&&config){traceRead?.abort();traceRead=operation;}
    else if(passive){overviewRead?.abort();overviewRead=operation;}
    else pending=operation;
    const valid = () => !operation.signal.aborted && current();
    const guard = () => { if(!valid()) refuse('STALE'); };
    try {
      guard();
      if (!config) {
        let stored;
        try { stored=JSON.parse(await fs.readFile(settings,'utf8')); } catch { /* Not configured yet. */ }
        config = { root:stored?.root, studio:stored?.studio, code:stored?.code,
          recent:Array.isArray(stored?.recent)?stored.recent.filter(r=>typeof r?.file==='string').slice(0,11):[] };
        book=require('./desk-ide-projects.cjs').projectBook(config,plans,checkIdentity,discovery||require('./desk-ide-discovery.cjs'));
      }
      guard();
      if(action==='status') return summary();
      if(action==='traceFind')return await traceLocations.find(book,request,operation.signal,guard);
      if(action==='traceOpen'){
        if(!Object.hasOwn(editors,editor))invalid();
        const selected=config[editor]||await identity((await (discovery||require('./desk-ide-discovery.cjs')).discoverEditors())[editor],editors[editor]);
        await checkIdentity(selected,editors[editor]);
        const {file,row}=await traceLocations.open(book,request.token);
        guard();
        await start(selected.file,editorArgs(editor,file,row));
        return {started:true};
      }
      if(action==='preferEditor'){
        if(!editors[editor]||!config.root||request.root!==config.root.file)refuse('INVALID');
        config.root.editor=editor;await save();return {};
      }
      if(action==='overview'){
        await jobs.load();
        const projects=book.list();
        const rows=[];
        for(const item of projects){
          try{
            const record=await book.resolve(item.root);
            const snapshot=item.root===config.root?.file&&project?project:
              await (discovery||require('./desk-ide-discovery.cjs')).inspectProject(record.file,operation.signal);
            guard();
            item.name=snapshot.name;
            item.packages=[...new Set(snapshot.modules.flatMap(m=>m.variants.map(v=>v.packageName)).filter(Boolean))];
            for(const plan of await book.targets(record,snapshot))rows.push({...plan,projectName:item.name});
          }catch{item.unavailable=true;}
          guard();
        }
        let installed=[];
        if(request.deviceId&&projects.length){
          try{
            const ref=resolve(request.deviceId);
            if(ref?.transport==='adb'&&ref.transportId&&ref.serverSession){
              const list=await adb(['-s',ref.id,'shell','pm','list','packages'],{
                deviceRef:ref,signal:operation.signal,timeoutMs:4000,maxBuffer:1024*1024,background:true});
              resolve(request.deviceId,{deviceRef:ref,requireBinding:true});
              if(list.ok){
                const available=new Set(list.stdout.split(/\r?\n/).map(line=>line.replace(/^package:/,'').trim()));
                installed=[...new Set(projects.flatMap(row=>row.packages||[]))].filter(id=>available.has(id));
              }
            }
          }catch{/* Recommendations stay optional when pm is unavailable. */}
        }
        guard();
        return {projects,rows,root:config.root?.file||'',history:jobs.list(),installed};
      }
      if(action==='cleanup')return await jobs.manage(request,{root:config.root?.file,guard,signal:operation.signal});
      if(action==='library'||action==='reveal'){
        let query=request;
        if(action==='reveal'){
          const job=request.id&&jobs.get(request.id);
          const index=job?.items?job.items.findIndex(item=>item.variant===request.variant):0;
          const result=job?.items?job.items[index]?.result:job?.result;
          if(!result?.apk)refuse('STALE');
          await book.resolve(job.root);
          if(result.sha256===undefined){
            // Older sessions lack a digest. Check the original file and size
            // without ever falling back here on a modern verification error.
            const file=path.resolve(job.root,result.apk);
            if(!file.startsWith(job.root+path.sep)||path.extname(file).toLowerCase()!=='.apk'||
              path.isAbsolute(result.apk)||result.apk.includes(':')||result.apk.split(/[\\/]/).includes('..')||
              await fs.realpath(file).catch(()=>null)!==file)refuse('STALE');
            const stat=await fs.lstat(file);
            if(!stat.isFile()||stat.nlink!==1||result.size!==undefined&&stat.size!==result.size)refuse('APK_CHANGED');
            guard();await reveal(file);return {};
          }
          query={op:'reveal',ids:[job.id+':'+index]};
        }
        library??=require('./desk-ide-library.cjs').createLibrary({settings,keys,jobs,plans,reveal,svn,
          getProjects:book.projects,checkIdentity,keystore});
        if(['svnPrepare','svnUpload','fscpPrepare','fscpPublish','svnBatchPrepare','svnBatchRun'].includes(query.op))transfer=operation;
        return await library(query,{config,project,guard,signal:operation.signal,busy:jobs.busy(),
          report:value=>{operation.progress=value;}});
      }
      if(['gitPull','gitCheckRemote','gitBranches','gitSwitch'].includes(action)){
        const root=config.root;
        if(!root||root.file!==request.root)refuse('PROJECT');
        const ensure=async()=>{
          guard();
          if(config.root!==root)refuse('STALE');
          if(jobs.busy()||jobs.maintaining()||debug.current())refuse('BUSY');
          await checkIdentity(root);
          guard();
        };
        await ensure();
        const gitContext={root:root.file,guard:ensure,signal:operation.signal};
        const invalidate=()=>{
          overviewRead?.abort();traceRead?.abort();
          results=[];jobs.forget();keys.clear();project=null;git=null;
        };
        if(action==='gitBranches'){
          if(request.refresh!==undefined&&typeof request.refresh!=='boolean')invalid();
          const branches=await require('./desk-ide-branches.cjs').listBranches(gitContext,request.refresh);
          return {branches};
        }
        if(action==='gitSwitch'){
          const switched=await require('./desk-ide-branches.cjs').switchBranch(gitContext,request);
          invalidate();
          try{
            await inspect(operation.signal);
            await ensure();
            if(git?.branch!==switched.branch)refuse('GIT_BRANCH_REFRESH');
            if(project?.name&&root.name!==project.name){root.name=project.name;await save();}
          }catch{refuse('GIT_BRANCH_REFRESH');}
          return {...summary(),switched};
        }
        const source=require('./desk-ide-git.cjs');
        const remoteCheck=await source.checkRemote(gitContext);
        if(action==='gitCheckRemote')return {remoteCheck};
        // A manual sync with nothing to download must not offer cleanup,
        // invalidate the workspace or imply the files are safe to build.
        const {branch,upstream,head,remoteHead}=remoteCheck;
        if(head===remoteHead)return {pull:{upToDate:true,branch,upstream,from:head,to:head,restored:0,cleaned:0}};
        const pull=await source.pullLatest({
          ...gitContext,approve:approvePull||(()=>false),approveCleanup,invalidate,
        });
        if(pull.cancelled)return pull;
        try{
          await inspect(operation.signal);
          guard();
          if(project?.name&&root.name!==project.name){root.name=project.name;await save();}
        }catch{refuse('GIT_REFRESH');}
        return {...summary(),pull};
      }
      if(action==='selectProject'){
        if(jobs.busy()||debug.current())refuse('BUSY');
        const selected=await book.resolve(request.root);
        guard();book.select(selected);
        results=[];jobs.forget();keys.clear();
        await inspect(operation.signal);
        guard();await save();
        return summary();
      }
      if(action==='shortcuts'){
        const rows=await book.targets(config.root,project);
        guard();return {rows};
      }
      if(['plans','savePlan','loadPlan','deletePlan'].includes(action)){
        const root=config.root;
        if(!root||request.root!==root.file)refuse('PROJECT');
        await checkIdentity(root);
        guard();
        const scope=project?.modules.find(row=>row.path===request.module);
        if(!scope)refuse('VARIANT');
        if(action==='plans')return {plans:await plans.list(root.file,scope.path)};
        if(jobs.busy()&&action!=='loadPlan')refuse('BUSY');
        if(action==='deletePlan'){
          await plans.remove(root.file,scope.path,request.id,request.revision);
          return {};
        }
        const scan=discovery||require('./desk-ide-discovery.cjs');
        const fresh=await scan.inspectProject(root.file,operation.signal);
        guard();
        const module=fresh.modules.find(row=>row.path===scope.path);
        if(!module||module.dir!==scope.dir)refuse('VARIANT');
        const plan=action==='savePlan'?await plans.save(root,module,request,guard):await plans.load(root,module,request,guard);
        return {plan,project:fresh};
      }
      if(action==='retry'||action==='runPlan'){
        if(action==='retry'&&(typeof request.id!=='string'||!request.id))refuse('JOB_MISSING');
        const job=action==='retry'?jobs.get(request.id):null;
        if(action==='retry'&&!job)refuse('JOB_MISSING');
        const root=config.root;
        if(!root||root.file!==(job?.root||request.root))refuse('PROJECT');
        await checkIdentity(root);
        const scan=discovery||require('./desk-ide-discovery.cjs');
        const fresh=await scan.inspectProject(root.file,operation.signal,{variantDetails:true});
        const module=fresh.modules.find(item=>item.path===(job?.module||request.module));
        if(!module)refuse('VARIANT');
        guard();
        const prepared=job?await require('./desk-ide-retry.cjs').retryInput({
          job,variant:request.variant,root,module,plans,keys,guard,
        }):await plans.load(root,module,request,guard);
        const {items,files,issues}=prepared;
        if(issues.length||items.some(item=>item.externalSigning&&!item.externalSigning.useRemembered)){
          return {...summary(),project:fresh,prepare:prepared,module:module.path};
        }
        try{
          const buildRequest={action:'buildBatch',root:root.file,module:module.path,items,
            planId:job?.planId||prepared.id,planRevision:job?.planRevision||prepared.revision};
          return {...summary(),project:fresh,...await startBuild(buildRequest,valid,job)};
        }finally{for(const file of files)keys.release(file.token);}
      }
      if(action==='keyFile'||action==='keyAliases'){
        if(!config.root)refuse('BUSY');
        await checkIdentity(config.root);
        return action==='keyFile'?await keys.choose(config.root,guard):await keys.inspect(request,config,operation.signal,guard);
      }
      if(action==='workspace'){
        if(request.refresh)discovered=null;
        await inspect(operation.signal);
        guard();
        const job=jobs.get(request.buildId);
        return {...summary(),job:job&&(request.buildId||job.root===config.root?.file)?job:null,
          missing:!!request.buildId&&!job};
      }
      if(action==='build'||action==='buildBatch')return {...summary(),...await startBuild(request,valid)};
      if(action==='logs'){
        const args={deviceId:request.deviceId,packageName:request.packageName||'',resolve,adb,current:valid,signal:operation.signal};
        return await require('./desk-ide-snippet.cjs').logContext(args);
      }
      if(action==='snippet'){
        const match=results.find(row=>row.token===request.token);
        if(!match||!config.root)refuse('STALE');
        await checkIdentity(config.root);
        const snippet=await require('./desk-ide-snippet.cjs').sourceSnippet(config.root.file,match);
        guard();
        return {snippet};
      }
      if(action==='detach'){await debug.stop();return summary();}
      if(action==='check') return {check:await preflight(request,valid,{resolve,adb})};
      if(action==='project'||action==='find'){
        if(action==='find'&&request.root!==undefined&&request.root!==config.root?.file)refuse('STALE');
        if(action==='project'||!config.root){
          const picked=await choose(null);
          if(!picked)return {cancelled:true};
          guard();
          book.select(await identity(await fs.realpath(picked)));
          results=[];project=null;git=null;jobs.forget();keys.clear();
          if(request.inspect)await inspect(operation.signal);
          if(project?.name)config.root.name=project.name;
          await save();
        }
        if(action==='project')return summary();
        if(typeof request.text!=='string'||request.text.length>limit||!request.text.trim())invalid();
        await checkIdentity(config.root);
        results=[];
        const data=await scan(config.root.file,request.text,operation.signal);
        guard();
        results=data.matches;
        return {...summary(),...data};
      }
      if (!['editor','open','note','debug','attach'].includes(action) || !Object.hasOwn(editors,editor)) invalid();
      const match=action==='open'&&results.find(row=>row.token===request.token);
      if (action==='open'&&!match)refuse('STALE');
      if ((action==='debug'||action==='attach')&&!config.root)refuse('PROJECT');
      if(action==='editor'||!config[editor]){
        const chosen=await choose(editors[editor]);
        if(!chosen)return {cancelled:true};
        guard();
        config[editor]=await identity(await fs.realpath(chosen),editors[editor]);
        await save();
      }
      if(action==='editor')return summary();
      if(action==='attach'){
        const ref=resolve(request.deviceId);
        const check=await preflight(request,valid,{resolve,adb});
        if(request.pid&&String(request.pid)!==check.pid)refuse('STALE');
        guard();
        const verifyFiles=()=>Promise.all([checkIdentity(config.root),checkIdentity(config[editor],editors[editor])]);
        await verifyFiles();
        const result=await debug.attach({deviceId:request.deviceId,packageName:request.packageName,editor,
          ref,check,root:config.root.file,executable:config[editor].file,verifyFiles},valid);
        return {...summary(),...result};
      }
      let file;
      if(action==='note'){
        if (typeof request.text!=='string'||!request.text.trim()||request.text.length>limit)invalid();
        file=await exportTo();
        if(!file)return {cancelled:true};
        guard();
        if(!path.isAbsolute(file)||path.extname(file).toLowerCase()!=='.txt')invalid();
        await fs.writeFile(file,sanitize(request.text),{flag:'wx',mode:0o600});
      }else{
        await checkIdentity(config.root);
        file=match?path.join(config.root.file,match.file):config.root.file;
        if(match && (await fs.realpath(file)!==file || !(await fs.lstat(file)).isFile()))refuse('STALE');
      }
      await checkIdentity(config[editor],editors[editor]);
      guard();
      await start(config[editor].file,editorArgs(editor,file,match));
      return {...summary(),started:true};
    } finally { if(transfer===operation)transfer=null;if(pending===operation)pending=null;if(overviewRead===operation)overviewRead=null;if(traceRead===operation)traceRead=null; }
  }
  handle.close=()=>{pending?.abort();overviewRead?.abort();processRead?.abort();traceRead?.abort();keys.clear();return Promise.all([debug.close(),jobs.close()]);};
  return handle;
}

async function confirmPull({root,branch,upstream,restore,clean,preserveOnly=false,cleanup=false,automatic=false,uncertain=false,scoped=false}){
  if(cleanup&&uncertain)return automatic?false:'keep';
  const {ask}=require('./app-message-dialog.cjs');
  const display=name=>name.replace(/[\p{Cc}\p{Cf}]/gu,ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
  const options={title:tr('拉取最新代码'),defaultId:0,cancelId:0};
  if(cleanup){
    if(scoped&&!restore.length&&!clean.length)return false;
    const commands=scoped?[
      restore.length&&'git --literal-pathspecs checkout --pathspec-from-file=- --pathspec-file-nul',
      clean.length&&'git clean -fd',
    ]:['git checkout .','git clean -fd'];
    const lines=[display(root),display(branch)+'  ←  '+display(upstream),
      [...commands,'git pull --rebase --no-stat'].filter(Boolean).join('  →  ')];
    const priority=file=>/(^|[\\/])gradle\.properties$/i.test(file)?0:/\.(java|kt|kts|aidl|gradle)$/i.test(file)?2:1;
    for(const files of [restore,clean]){
      if(!files.length)continue;
      const preview=files.length>20?[...files].sort((a,b)=>priority(a)-priority(b)).slice(0,20):files;
      lines.push('',files===restore?tr('丢弃未暂存修改（{0} 项）',{0:files.length}):
        tr('删除未跟踪文件和目录（{0} 项）',{0:files.length}));
      if(files.length>preview.length)lines.push(tr('仅预览 {0} 项，清理将作用于全部 {1} 项。',{0:preview.length,1:files.length}));
      for(const file of preview){
        const name=display(file);
        lines.push(name.length>1024?name.slice(0,500)+'…'+name.slice(-500):name);
      }
    }
    const detail=lines.join('\n');
    if(detail.length>64000)refuse('GIT_LIMIT');
    const buttons=[tr('取消')];
    if(!automatic)buttons.push(tr('保留修改并拉取'));
    buttons.push(tr('确认清理并拉取'));
    const choice=await ask({...options,title:automatic?tr('编译前清理并拉取'):tr('拉取最新代码'),type:'warning',buttons,detail,
      message:[
        !scoped&&tr('确认清理将还原所有未暂存修改，并永久删除未被忽略的未跟踪文件和目录，不进入回收站。拉取失败也不会恢复。'),
        scoped&&restore.length&&tr('仅还原列出的未暂存修改。'),
        scoped&&clean.length&&tr('将永久删除列出的未跟踪文件和目录，不进入回收站。'),
        scoped&&tr('拉取失败也不会恢复。'),
        !automatic&&tr('保留修改时仅快进更新。若分支已分叉或更新会覆盖本地文件，将停止拉取。'),
      ].filter(Boolean).join('\n')});
    if(choice.response===buttons.length-1)return 'clean';
    return !automatic&&choice.response===1?'keep':false;
  }
  const detail=(command,discard=false)=>{
    const lines=[display(root),display(branch)+'  ←  '+display(upstream)];
    if(preserveOnly){
      const files=[...restore,...clean];
      if(files.length)lines.push('',tr('待核对的文件和目录（{0} 项）',{0:files.length}));
      for(const file of files.slice(0,30)){
        const name=display(file);
        lines.push(name.length>1024?name.slice(0,1024)+'…':name);
      }
      if(files.length>30)lines.push(tr('仅显示前 30 项'));
    }else{
      if(restore.length)lines.push('',discard?tr('丢弃未暂存修改（{0} 项）',{0:restore.length}):
        tr('未暂存修改（{0} 项）',{0:restore.length}),...restore.map(display));
      if(clean.length)lines.push('',discard?tr('删除未跟踪文件和目录（{0} 项）',{0:clean.length}):
        tr('未跟踪文件和目录（{0} 项）',{0:clean.length}),...clean.map(display));
    }
    const text=[...lines,'',command].join('\n');
    if(text.length>64000)refuse('GIT_LIMIT');
    return text;
  };
  if(!preserveOnly&&!restore.length&&!clean.length){
    const result=await ask({...options,type:'question',buttons:[tr('取消'),tr('拉取最新代码')],
      message:tr('工作区干净，将通过变基拉取当前分支的上游更新。'),detail:detail('git pull --rebase --no-stat')});
    return result.response===1;
  }
  const buttons=[tr('取消'),tr('保留修改并拉取')];
  if(!preserveOnly)buttons.push(tr('清理并拉取'));
  const choice=await ask({...options,type:'question',buttons,
    message:[preserveOnly&&tr('本地文件差异尚未完全核实，不会清理文件。'),
      tr('保留修改时仅快进更新。若分支已分叉或更新会覆盖本地文件，将停止拉取。')].filter(Boolean).join('\n'),
    detail:detail('git pull --no-rebase --ff-only --no-autostash --no-stat')});
  if(choice.response===1)return 'keep';
  if(preserveOnly||choice.response!==2)return false;
  const commands=[restore.length&&'git checkout .',clean.length&&'git clean -fd','git pull --rebase --no-stat'];
  const confirm=await ask({...options,type:'warning',title:tr('清理并拉取'),buttons:[tr('取消'),tr('确认清理并拉取')],
    message:tr('以下修改和未跟踪文件将被永久清除，不会进入回收站。拉取失败也不会恢复。'),
    detail:detail(commands.filter(Boolean).join('  →  '),true)});
  return confirm.response===1;
}

let dispose;
async function cleanup(){await dispose?.();}

function register(ipc, { getOwner, appRoot, isDev }) {
  const { dialog, app } = require('electron');
  const page=pathToFileURL(path.join(appRoot,'dist/index.html')).href;
  const handle=createIde({
    onFinish:job=>{
      const owner=getOwner();
      if(!owner||owner.isDestroyed()||owner.webContents.isDestroyed()||job.stage==='cancelled')return;
      const rows=job.items||[job];
      owner.webContents.send('desk:ide-finish',{id:job.id,stage:job.stage,
        completed:rows.filter(row=>row.stage==='completed').length,failed:rows.filter(row=>row.stage==='failed').length,
        elapsed:job.ended-job.started,variant:rows.find(row=>row.result?.apk)?.variant});
    },
    safeStorage:require('electron').safeStorage,
    settings:path.join(app.getPath('userData'),'desk-ide.json'),
    chooseKeystore:async()=>{
      const picked=await dialog.showOpenDialog(getOwner(),{title:tr('外部签名'),properties:['openFile'],
        filters:[{name:tr('APK 签名'),extensions:['jks','keystore']}]});
      return !picked.canceled&&picked.filePaths[0];
    },
    trash:file=>require('electron').shell.trashItem(file),
    reveal:revealApk,
    approvePull:confirmPull,
    approveCleanup:confirmPull,
    svn:{approve:async({kind,name,url,message,svnUrl,appPackage,commitId,items,mode})=>{
      if(kind==='batch'){
        const submit=mode==='publish'?tr('上传并发布到 FSCP'):tr('批量上传 SVN');
        const summary=items.slice(0,8).map(row=>[row.channel,row.url,row.manualBase].filter(Boolean).join(' · '));
        if(items.length>8)summary.push(tr('另有 {0} 个变体',{0:items.length-8}));
        const answer=await require('./app-message-dialog.cjs').ask({
          type:'warning',title:submit,message:tr('确认处理选中的 {0} 个 APK？',{0:items.length}),
          detail:summary.join('\n'),buttons:[tr('取消'),submit],cancelId:0,defaultId:0});
        return answer.response===1;
      }
      const submit=kind==='svn'?tr('上传到 SVN'):kind==='publish'?tr('发布到 FSCP'):tr('查询上次发布');
      const answer=await require('./app-message-dialog.cjs').ask({
        type:'warning',title:submit,message:name,
        detail:[url,svnUrl,appPackage,commitId,message].filter(Boolean).join('\n'),
        buttons:[tr('取消'),submit],cancelId:0,defaultId:0});
      return answer.response===1;
    }},
    approveBuild:async({root,module,variant,packageName,deploy,deviceId,signingConfig,externalAlias,items,planName,warning})=>{
      const reason=warning==='DYNAMIC'?tr('项目动态加载了构建脚本，无法核对脚本内容，本次需要确认。'):
        warning==='COMPOSITE'?tr('项目包含独立构建，无法核对全部配置，本次需要确认。'):
        warning?tr('无法完整读取项目构建配置，本次需要确认。'):'';
      const signer=item=>item.externalAlias?tr('外部签名 · {0}',{0:item.externalAlias}):
        item.signingConfig?tr('本次签名：{0}',{0:item.signingConfig}):tr('项目默认签名');
      const detail=items?[root,module+' · '+tr('编译 {0} 个变体，不安装到设备。',{0:items.length}),
        ...items.slice(0,10).map(item=>item.variant+' · '+signer(item)),
        items.length>10?tr('另有 {0} 个变体',{0:items.length-10}):'']:
        [root,module+' · '+variant,signer({signingConfig,externalAlias}),
          deploy?deviceId+' · '+(packageName||tr('以构建产物为准')):'',
          deploy?tr('将更新或安装应用并启动。同一目标本次会话内不再询问。'):tr('仅编译')];
      const result=await require('./app-message-dialog.cjs').ask({type:'warning',
        title:planName?tr('信任并编译此方案？'):tr('信任并运行此项目？'),
        message:tr('构建会执行项目内的 Gradle 脚本。请只运行可信项目。'),
        detail:[reason,...(planName?[planName,tr('首次确认后，方案和构建配置未变时不再询问。')]:[]),...detail].filter(Boolean).join('\n'),
        buttons:[tr('取消'),items?tr('批量编译'):deploy?tr('编译并部署'):tr('仅编译')],cancelId:0,defaultId:0});
      return result.response===1;
    },
    approve:async({deviceId,packageName,pid,editor,root})=>{
      const result=await require('./app-message-dialog.cjs').ask({type:'warning',title:tr('连接调试器'),
        message:tr('为 {0} 创建临时调试连接？',{0:packageName}),
        detail:[deviceId+' · PID '+pid,root,
          editor==='studio'?tr('将向项目的 .run 目录添加临时调试配置。'):tr('将打开带有 Java 附加配置的临时工作区。'),
          tr('本机程序可通过 ADB 端口访问此进程。仅在可信电脑上使用，10 分钟后停止转发。')].join('\n'),
        buttons:[tr('取消'),tr('连接调试器')],cancelId:0,defaultId:0});
      return result.response===1;
    },
    resolve:require('./device-registry.cjs').resolveDeviceRef,
    adb:require('./adb-runtime.cjs').runAdb,
    choose:async name=>{
      const result=await dialog.showOpenDialog(getOwner(),name ? {
        title:tr('选择已安装的 {0}',{0:name}), properties:['openFile'],filters:[{name,extensions:['exe']}],
      } : {title:tr('选择源码项目'),properties:['openDirectory']});
      return !result.canceled&&result.filePaths[0];
    },
    exportTo:async()=>{
      const result=await dialog.showSaveDialog(getOwner(),{defaultPath:'analysis-'+Date.now()+'.txt',
        filters:[{name:'TXT',extensions:['txt']}]});
      return !result.canceled&&result.filePath;
    },
  });
  dispose=handle.close;
  app.once('will-quit',()=>{void cleanup().catch(()=>{});});
  ipc.handle('desk:ide',async(event,request)=>{
    const {sender,senderFrame}=event;
    const current=()=>{
      const owner=getOwner();
      if(!owner||owner.isDestroyed()||sender.isDestroyed()||owner.webContents!==sender||!senderFrame||sender.mainFrame!==senderFrame)return false;
      const url=senderFrame.url.split('#')[0];
      return url===page||isDev&&url==='http://localhost:5173/';
    };
    try {
      if(!current())return {ok:false,code:'OWNER'};
      const data=await handle(request,current);
      return current()?{ok:true,...data}:{ok:false,code:'OWNER'};
    } catch(err){
      const code=err.code==='GIT_SOURCE_VIEW'&&err.reason?err.reason:err.code;
      return {ok:false,code:code||'FAILED'};
    }
  });
}
module.exports = { register, createIde, preflight, cleanup, confirmPull };
