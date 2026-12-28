'use strict';
const fs = require('node:fs/promises');
const { openAsBlob } = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const windows = process.platform === 'win32';
const local = value => typeof value === 'string' && path.isAbsolute(value) &&
  !/^[\\/]{2}|\p{Cc}/u.test(value) && (!windows || /^[a-z]:[\\/][^:]*$/i.test(value));
const outside = (root,file) => !root || path.isAbsolute(path.relative(root,file)) ||
  path.relative(root,file).startsWith('..'+path.sep);
const newest = (a,b) => b.localeCompare(a,'en',{numeric:true});

async function regular(file,folder=false) {
  try {
    const stat = await fs.lstat(file);
    if ((folder ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) && await fs.realpath(file) === file) return stat;
  } catch { /* Not installed or inaccessible. */ }
}

// Some Git for Windows installations hard-link exactly these two commands.
// Trust that pair only if it matches the independent launcher byte for byte.
async function verifiedGitShim(folder,allowed) {
  const file=path.join(folder,'git.exe'),lfs=path.join(folder,'git-lfs.exe');
  const bin=path.join(path.dirname(folder),'bin','git.exe');
  if(!allowed(file)||!allowed(lfs)||!allowed(bin))return false;
  try {
    const shim=await fs.lstat(file,{bigint:true});
    if(!shim.isFile()||shim.nlink!==2n||!shim.ino||shim.size<2n||shim.size>1024n*1024n)return false;
    const alias=await fs.lstat(lfs,{bigint:true});
    if(!alias.isFile()||alias.nlink!==2n||alias.dev!==shim.dev||alias.ino!==shim.ino)return false;
    if(await fs.realpath(file)!==file||await fs.realpath(lfs)!==lfs)return false;
    if((await regular(bin))?.size!==Number(shim.size))return false;
    const [actual,expected]=await Promise.all([fs.readFile(file),fs.readFile(bin)]);
    return actual.length===Number(shim.size)&&actual.toString('latin1',0,2)==='MZ'&&actual.equals(expected);
  }catch{return false;}
}

async function findCommand(name,env=process.env,root,signal) {
  if (typeof name !== 'string' || !/^(svn|git)(?:\.exe)?$/i.test(name)) return '';
  const tool = name.split('.')[0].toLowerCase();
  const dirs = (env.PATH || env.Path || '').split(path.delimiter,128).map(dir=>dir.trim().replace(/^"(.+)"$/,'$1'));
  const bases = [env.ProgramFiles,env.ProgramW6432,env['ProgramFiles(x86)']];
  if (windows && tool==='git' && local(env.LOCALAPPDATA)) bases.push(path.join(env.LOCALAPPDATA,'Programs'));
  for (const base of bases) {
    if (local(base)) dirs.push(path.join(base,tool === 'svn' ? 'TortoiseSVN/bin' : 'Git/cmd'));
  }
  const allowed=file=>outside(process.cwd(),file) && outside(root,file);
  const seen=new Set();
  async function scan(folders) {
    for (const dir of folders) {
      if (signal?.aborted) return '';
      if (!local(dir)) continue;
      let folder=path.resolve(dir);
      if (!allowed(folder)) continue;
      const gitCmd=windows && tool==='git' && /[\\/]Git[\\/]cmd$/i.test(folder);
      if (gitCmd) {
        const canonical=await fs.realpath(folder).catch(()=>null);
        if (!canonical || path.relative(folder,canonical)) continue;
        folder=canonical;
      }
      const options=[folder];
      // A rejected shim may still have a safe, independent bin launcher.
      if (gitCmd) options.push(path.join(path.dirname(folder),'bin'));
      for (const base of options) {
        const file=path.join(base,tool+(windows ? '.exe' : ''));
        if (!allowed(file)||seen.has(file)) continue;
        seen.add(file);
        const stat=await regular(file);
        if (stat && !signal?.aborted && (windows || stat.mode & 0o111)) return file;
        if (gitCmd && base===folder && await verifiedGitShim(folder,allowed) && !signal?.aborted) return file;
      }
    }
    return '';
  }
  const found=await scan(dirs);
  if (found||!windows||tool!=='git'||signal?.aborted||!local(env.SystemRoot)) return found;
  const reg=path.join(env.SystemRoot,'System32','reg.exe');
  if (!allowed(reg))return '';
  const installs=await require('./desk-ide-discovery.cjs').gitInstallations(reg);
  return scan(installs.flatMap(dir=>[path.join(dir,'cmd'),path.join(dir,'bin')]));
}

// Resolve the named String field's ConstantValue. Other URLs in the same
// class include a development server that must never become the default.
function constantUrl(view,className,field) {
  if (view.getUint32(0) !== 0xcafebabe) return '';
  let at = 8;
  const word = () => view.getUint16((at+=2)-2);
  const pool = new Array(word()), decoder = new TextDecoder();
  for (let i=1;i<pool.length;i++) {
    const tag = view.getUint8(at++);
    if (tag === 1) {
      const length = word();
      pool[i] = decoder.decode(new Uint8Array(view.buffer,view.byteOffset+at,length));
      at += length;
    } else if (tag === 7 || tag === 8) pool[i] = {tag,index:word()};
    else if ([16,19,20].includes(tag)) at+=2;
    else if (tag === 15) at+=3;
    else if ([3,4,9,10,11,12,17,18].includes(tag)) at+=4;
    else if (tag === 5 || tag === 6) { at+=8; i++; }
    else return '';
  }
  at+=2;
  const owner = pool[word()];
  if (owner?.tag !== 7 || pool[owner.index] !== className) return '';
  at+=2;
  const interfaces = word();
  at += 2*interfaces;
  const fields = word();
  for (let n=0;n<fields;n++) {
    const flags=word(), name=pool[word()], type=pool[word()], attributes=word();
    for (let a=0;a<attributes;a++) {
      const attribute=pool[word()], length=view.getUint32(at);
      at+=4;
      if ((flags & 24) === 24 && name === field && type === 'Ljava/lang/String;' &&
          attribute === 'ConstantValue' && length === 2) {
        const value = pool[word()];
        return value?.tag === 8 ? pool[value.index] : '';
      }
      at+=length;
    }
  }
  return '';
}

function safeUrl(value) {
  if (typeof value !== 'string' || value.length>2048 || !/^https?:\/\/[^/?#]+\/[^?#]*$/i.test(value) ||
      /[\s\\\p{Cc}]|%(?:00|2f|5c|2e)|\/\.{1,2}(?:\/|$)/iu.test(value)) return '';
  const url = new URL(value);
  return url.username || url.password ? '' : value;
}

async function pluginUrls(file) {
  const stat = await regular(file);
  if (!stat || stat.size > 12*1024*1024) return;
  const archive = await openAsBlob(file);
  if (archive.size !== stat.size) return;
  const { directory, entryData } = require('./desk-ide-shared.cjs');
  const {entries} = await directory(archive);
  const read = name => entryData(archive,entries.find(e=>e.name===name),64*1024);
  const xml = new TextDecoder().decode(await read('META-INF/plugin.xml')).replace(/<!--[\s\S]*?-->/g,'');
  if (!/<id>\s*com\.xbh\.uploadSvn\s*<\/id>/.test(xml)) return;
  async function field(className,key) {
    const view = await read(className+'.class');
    return safeUrl(constantUrl(view,className,key));
  }
  const repository = await field('com/xbh/plugin/SvnMainAction','ROOT_URL').catch(()=>'');
  const fscp = await field('com/xbh/plugin/net/NetClient','ENV_RELEASE').catch(()=>'');
  return {repository,fscp};
}

async function names(dir,pattern) {
  if (!await regular(dir,true)) return [];
  const result=[];
  let count=0;
  for await (const entry of await fs.opendir(dir)) {
    if (++count>512) break;
    if (pattern.test(entry.name)) result.push(entry.name);
  }
  return result.sort(newest).slice(0,5);
}

async function defaults(root,env,signal) {
  if (!local(env.APPDATA)) return;
  const google = path.resolve(env.APPDATA,'Google');
  if (!outside(root,google)) return;
  for (const profile of await names(google,/^AndroidStudio(?:Preview)?\d+(?:\.\d+)*$/)) {
    const plugins = path.join(google,profile,'plugins');
    for (const jar of await names(plugins,/^svnPlugin-\d+(?:\.\d+)*-all\.jar$/i)) {
      if (signal.aborted || !outside(root,plugins)) return;
      const urls = await pluginUrls(path.join(plugins,jar)).catch(()=>null);
      if (urls) return urls;
    }
  }
}

async function metadata(file,limit=4096) {
  const stat=await regular(file);
  if (!stat || !stat.size || stat.size>limit) return '';
  const handle=await fs.open(file,'r');
  try {
    const opened=await handle.stat();
    if (opened.dev!==stat.dev || opened.ino!==stat.ino || opened.size!==stat.size || opened.nlink!==1) return '';
    const bytes=Buffer.alloc(stat.size+1);
    if ((await handle.read(bytes)).bytesRead!==stat.size) return '';
    return bytes.toString('utf8',0,stat.size).trim();
  } finally { await handle.close(); }
}

function folder(ref) {
  const first=ref.split('/',1)[0];
  return first && first!=='HEAD' && first.length<=255 && !/^\.*$|[\s\\:*?"<>|#%\p{Cc}\p{Cf}]/u.test(first) ? first : '';
}

// Consult just the current branch's literal merge setting. Do not follow
// includes, expand variables, or expose remote URLs or any other options.
function upstream(config,current) {
  let selected=false;
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      selected=/^\s*\[\s*branch\s+"([^"\\]+)"\s*\]\s*(?:[#;].*)?$/i.exec(line)?.[1]===current;
    } else if (selected) {
      const merge=/^\s*merge\s*=\s*"?refs\/heads\/([^"\s]+)"?\s*(?:[#;].*)?$/i.exec(line);
      if (merge) return folder(merge[1]);
    }
  }
  return '';
}

// Linked worktrees keep HEAD separately. Require Git's reciprocal pointer
// before reading the shared configuration, never a free-form gitdir path.
async function worktree(root,file) {
  const pointer=/^gitdir: (.+)$/.exec(await metadata(file))?.[1];
  if (!pointer || /^[\\/]{2}|\p{Cc}/u.test(pointer)) return;
  const dir=path.resolve(root,pointer),common=path.resolve(dir,'../..');
  if (!local(dir) || path.basename(common)!=='.git' || path.basename(path.dirname(dir))!=='worktrees' ||
      !await regular(dir,true) || path.resolve(dir,await metadata(path.join(dir,'gitdir')))!==file ||
      path.resolve(dir,await metadata(path.join(dir,'commondir')))!==common) return;
  return {dir,common};
}

async function gitDirectory(root) {
  if (!local(root)) return;
  root=path.resolve(root);
  if (!await regular(root,true)) return;
  const file=path.join(root,'.git');
  return await regular(file,true) ? {dir:file,common:file} : worktree(root,file);
}

async function branch(root,env,signal) {
  const dirs=await gitDirectory(root);
  if (!dirs || signal.aborted) return '';
  const file=path.join(path.resolve(root),'.git');
  const {dir,common}=dirs;
  const headFile=path.join(dir,'HEAD');
  const head=await metadata(headFile);
  if (head) {
    const current=/^ref: refs\/heads\/([^\s]+)$/.exec(head)?.[1];
    if (!current) return '';
    const config=await metadata(path.join(common,'config'),256*1024).catch(()=>'');
    return upstream(config,current) || folder(current);
  }
  // Don't let a Git fallback follow a linked HEAD or re-read an oversized one.
  if (dir!==file || signal.aborted || await fs.lstat(headFile).catch(error=>error.code!=='ENOENT')) return '';
  const git=await findCommand('git',env,root,signal);
  if (!git || signal.aborted) return '';
  // Run from the trusted binary's directory. Never inherit Git overrides,
  // use a shell, fetch a missing object or run hooks from the checkout.
  const cwd=path.dirname(git), none=windows ? 'NUL' : '/dev/null';
  const options={cwd,signal,windowsHide:true,shell:false,timeout:2500,maxBuffer:4096,
    env:{PATH:cwd,...(windows && {SystemRoot:env.SystemRoot}),GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:none,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_ALLOW_PROTOCOL:''}};
  const read = args => new Promise(resolve=>{
    childProcess.execFile(git,['--no-pager','--git-dir='+dir,'-c','core.hooksPath='+none,'-c','core.fsmonitor=false',...args],
      options,(error,stdout)=>resolve(error ? '' : stdout.trim()));
  });
  const tracking = await read(['rev-parse','--abbrev-ref','@{u}']);
  if (signal.aborted) return '';
  return folder(tracking.split('/')[1] || await read(['symbolic-ref','--short','HEAD']));
}

function parentName(apk) {
  if (typeof apk !== 'string') return '';
  const name = path.win32.basename(apk).replace(/\.apk$/i,'').split('_',1)[0];
  if (name.includes('XbhPlatformMiddleWare')) return 'XbhPlatformMiddleWare5.0';
  if (name.includes('XbhWhiteBoard')) return 'XbhWhiteBoard4.0';
  return name;
}

async function detectSvn({root,apk,signal,env=process.env}) {
  const deadline = AbortSignal.timeout(5000);
  const stop = signal ? AbortSignal.any([signal,deadline]) : deadline;
  const check = () => { if (signal?.aborted) throw Object.assign(Error('STALE'),{code:'STALE'}); };
  check();
  // A mapped drive can delay even a metadata lookup. Return the defaults
  // already detected by the deadline without starting any further probes.
  const result={repository:'',fscp:'',parent:parentName(apk),subdir:'',executable:''};
  const probes=Promise.allSettled([
    defaults(root,env,stop).then(urls=>Object.assign(result,urls)),
    branch(root,env,stop).then(value=>{result.subdir=value;}),
    findCommand('svn',env,root,stop).then(value=>{result.executable=value;}),
  ]);
  const {promise,resolve}=Promise.withResolvers();
  stop.addEventListener('abort',resolve,{once:true});
  try {
    await Promise.race([promise,probes]);
    check();
    return {...result};
  } finally { stop.removeEventListener('abort',resolve); }
}

module.exports = {detectSvn,findCommand,parentName,gitDirectory};
