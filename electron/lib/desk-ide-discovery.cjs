'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');

const local = file => typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file);
const maxModules = 64, maxVariants = 1024;

// Query fixed keys only. reg.exe can return the current Windows code page.
function registryValues(run, reg, hive, key, value, timeout = 1500) {
  const args = ['query', hive + '\\Software\\' + key, ...(value ? ['/v',value] : ['/ve'])];
  return new Promise(resolve => {
    run(reg, args, {windowsHide:true, shell:false, timeout, maxBuffer:8192, encoding:'buffer'}, (error,output) => {
      if (error) return resolve([]);
      for (const encoding of ['utf-8','gb18030','big5','shift_jis','euc-kr','windows-1252']) {
        try {
          const text = new TextDecoder(encoding,{fatal:true}).decode(output);
          const file = /\bREG_SZ[ \t]+(.+)/.exec(text)?.[1].trim().replace(/^"|"$/g,'');
          return resolve(local(file) ? [file] : []);
        } catch { /* Try the next code page. */ }
      }
      resolve([]);
    });
  });
}

// Query only the registered Git for Windows locations if the desktop app
// inherited an older PATH. A location is not an authorization to execute.
async function gitInstallations(reg, run=execFile) {
  const installs=await Promise.all(['HKCU','HKLM'].map(hive=>
    registryValues(run,reg,hive,'GitForWindows','InstallPath',5000)));
  return installs.flat();
}

async function discoverEditors({env=process.env, run=execFile}={}) {
  const candidates = {code:new Set(), studio:new Set()};
  const add = (key,dir,...parts) => {
    if (local(dir)) candidates[key].add(path.join(dir,...parts));
  };
  for (const dir of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'Programs')]) {
    add('code',dir,'Microsoft VS Code','Code.exe');
    add('studio',dir,'Android','Android Studio','bin','studio64.exe');
    add('studio',dir,'Android Studio','bin','studio64.exe');
  }
  if (local(env.SystemRoot)) {
    const reg = path.join(env.SystemRoot,'System32','reg.exe');
    await Promise.all(['HKCU','HKLM'].map(async hive => {
      const [code,studio] = await Promise.all([
        registryValues(run,reg,hive,'Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe'),
        registryValues(run,reg,hive,'Android Studio','Path'),
      ]);
      for (const file of code) add('code',file);
      for (const dir of studio) add('studio',dir,'bin','studio64.exe');
    }));
  }
  for (const dir of (env.PATH || '').split(';',96)) {
    if (!local(dir)) continue;
    if (/[\\/]Microsoft VS Code[\\/]bin[\\/]?$/i.test(dir)) add('code',path.dirname(dir),'Code.exe');
    if (/[\\/]Android Studio[\\/]bin[\\/]?$/i.test(dir)) add('studio',dir,'studio64.exe');
  }
  const found = {};
  await Promise.all(Object.entries(candidates).map(async ([key,files]) => {
    const name = key === 'code' ? 'code.exe' : 'studio64.exe';
    for (const file of files) {
      if (path.basename(file).toLowerCase() !== name) continue;
      const real = await fs.realpath(file).catch(()=>null);
      if (real && !path.relative(file,real) && (await fs.lstat(real).catch(()=>null))?.isFile()) {
        found[key] = real;
        break;
      }
    }
  }));
  return found;
}

// Only read small regular files at known names. Do not follow project links,
// including junctions in a module's directory or its source tree.
async function directory(root,segments) {
  let dir = root;
  for (const segment of segments) {
    dir = path.join(dir,segment);
    if (!(await fs.lstat(dir).catch(()=>null))?.isDirectory()) return;
  }
  return dir;
}

async function metadata(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024 || await fs.realpath(file) !== file) return;
    const handle = await fs.open(file,'r');
    try {
      const current = await handle.stat();
      if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) return;
      const buffer = Buffer.alloc(stat.size);
      if ((await handle.read(buffer)).bytesRead === stat.size) return buffer.toString('utf8');
    } finally { await handle.close(); }
  } catch { /* Missing or unreadable metadata is not a target. */ }
}

async function gradle(dir,base) {
  const file = path.join(dir,base+'.gradle');
  return await metadata(file) ?? await metadata(file+'.kts') ?? '';
}

// Split the literal Gradle DSL into statements and nested blocks. Keep quoted
// text opaque: a brace, comment or plugin declaration in a string is not code.
function statements(source,invalid=[]) {
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|[\w]+|[^\S\n]+|./gs;
  const rows = [], stack = [rows];
  let words = [], depth = 0;
  const flush = () => {
    if (words.length) stack.at(-1).push({words});
    words = [];
  };
  for (const [token] of source.matchAll(tokens)) {
    if (token === '{') {
      flush();
      const row = stack.at(-1).at(-1);
      if (!row || row.children || stack.length >= 48) return invalid;
      row.children = [];
      stack.push(row.children);
    } else if (token === '}') {
      flush();
      if (stack.length < 2) return invalid;
      stack.pop();
    } else if (token === ';' || token === '\n' && !depth && words.at(-1) !== ',') {
      flush();
    } else if (!/^\s|^\/[/*]/.test(token)) {
      if (token === '(') depth++;
      if (token === ')') depth--;
      words.push(token);
    }
  }
  flush();
  return stack.length === 1 && !depth ? rows : invalid;
}

const quoted = token => /^(['"])([^"'$\\\r\n]*)\1$/.exec(token)?.[2];
const block = (rows,key) => rows.flatMap(row=>row.words[0] === key&&row.children?row.children:[]);
const segment = value => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(value)
  && !/\.$|^(?:aux|con|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(value);
const validPath = (name,delimiter) => name && name.length <= 240 &&
  name.split(delimiter).length <= 8 && name.split(delimiter).every(segment);

// Resolve only literal, project-local Gradle includes. "apply from" is relative
// to the target Project, even inside an already applied script.
function appliedFile(words,root,dir) {
  if(words[0]!=='apply')return;
  const args=words.slice(1);
  if(args[0]==='('&&args.at(-1)===')'){args.shift();args.pop();}
  if(args.shift()!=='from'||![':', '='].includes(args.shift()))return;
  let base=dir;
  if(args.length>1){
    if(args.at(-1)!==')')return;
    const caller=args.slice(0,-2).join('');
    if(caller==='rootProject.file(')base=root;
    else if(!['file(','project.file('].includes(caller))return;
    args.splice(0,args.length-2);
    args.pop();
  }
  const token=args[0]||'';
  if(!/^(['"])[^'"\r\n]+\1$/.test(token))return;
  let name=token.slice(1,-1);
  if(token.startsWith('"')&&/^\$(?:rootDir|\{(?:rootDir|rootProject\.(?:projectDir|rootDir))\})\//.test(name)){
    base=root;
    name=name.slice(name.indexOf('/')+1);
  }
  if(name.length>300||!name.endsWith('.gradle')&&!name.endsWith('.gradle.kts')
    ||name.split('/').some(s=>s!=='..'&&s!=='.'&&!segment(s)))return;
  const file=path.resolve(base,name);
  const relative=path.relative(root,file);
  if(path.isAbsolute(relative)||relative.split(path.sep).includes('..'))return;
  return file;
}

async function projectRows(root,dir,signal){
  const seen=new Set(),rows=[];
  async function append(source){
    for(const row of statements(source)){
      if(signal?.aborted)throw Object.assign(Error('STALE'),{code:'STALE'});
      const file=appliedFile(row.words,root,dir);
      if(!file){rows.push(row);continue;}
      if(seen.has(file)||seen.size>=24)continue;
      seen.add(file);
      const sub=path.relative(root,path.dirname(file));
      if(sub&&!await directory(root,sub.split(path.sep)))continue;
      const applied=await metadata(file);
      if(applied)await append(applied);
    }
  }
  await append(await gradle(dir,'build'));
  return rows;
}

// Some builds select platform dependencies from the first requested task.
// Inspect the same local scripts as variant discovery, including apply-from.
async function usesTaskSelection(root,dir,signal){
  const rows=await projectRows(root,dir,signal);
  const readsTasks=row=>row.words.some(word=>['getTaskRequests','getTaskNames','taskRequests','taskNames'].includes(word))
    ||row.children?.some(readsTasks);
  return rows.some(readsTasks);
}

// Resolve only direct references. Conditional overrides remain Gradle's decision.
function signingReference(rows){
  const row=rows.findLast(item=>item.words[0]==='signingConfig');
  if(!row)return;
  const value=row.words.slice(1).join('').replace(/^=/,'');
  if(value==='null')return false;
  const match=/^(?:android\.)?signingConfigs(?:\.(\w+)|\.getByName\(["']([\w-]+)["']\)|\[["']([\w-]+)["']\])$/.exec(value);
  return match ? match[1]||match[2]||match[3] : null;
}

function projectSettings(rows) {
  let name;
  const modules = new Map([[':','']]), dirs = new Map();
  for (const {words} of rows) {
    if (words.slice(0,4).join('') === 'rootProject.name=') name = quoted(words[4]);
    if (words[0] === 'include') {
      for (const word of words.slice(1)) {
        if (modules.size >= maxModules) break;
        const child = quoted(word)?.replace(/^:/,'');
        if (validPath(child,':')) modules.set(':'+child,child.replaceAll(':','/'));
      }
    }
    if (words[0] === 'project' && words.slice(3,7).join('') === ').projectDir=') {
      const child = quoted(words[2])?.replace(/^:/,'');
      if (!validPath(child,':')) continue;
      const literal = /^(?:file\(|(?:new)?File\((?:rootDir|settingsDir),)(['"])([^'"]+)\1\)$/.exec(words.slice(7).join(''))?.[2];
      // Unknown and out-of-project remaps must not fall back to a same-named folder.
      dirs.set(':'+child,validPath(literal,'/') ? literal : null);
    }
  }
  if (modules.size === 1) modules.set(':app','app');
  for (const [key,dir] of dirs) if (modules.has(key)) {
    if (dir) modules.set(key,dir);
    else modules.delete(key);
  }
  return {name,modules};
}

// No assignment means inherit; a computed expression means unknown.
function literal(rows,key) {
  const row = rows.findLast(item=>item.words[0] === key);
  if (!row) return;
  const args = row.words.slice(1);
  if (args[0] === '=') args.shift();
  if (args[0] === '(' && args.at(-1) === ')') { args.shift(); args.pop(); }
  return args.length === 1 ? quoted(args[0]) ?? null : null;
}

function application(rows,defaults) {
  const plugins = [...block(rows,'plugins'),...rows.filter(row=>row.words[0] === 'apply')];
  for (const {words} of plugins) {
    const entry = words.join('');
    if (/apply(?:\(false\)|false)$/.test(entry)) continue;
    const id = /^(?:id\(?|apply\(?plugin[:=])['"]com\.android\.([\w.-]+)['"]/.exec(entry)?.[1]
      || /^alias\(\w+\.plugins\.android\.?(\w+)\)$/i.exec(entry)?.[1]?.toLowerCase();
    if (id === 'application') return true;
    if (['library','test','dynamic-feature','dynamicfeature'].includes(id)) return false;
  }
  // Convention plugins can wrap the Android application plugin.
  return literal(defaults,'applicationId') !== undefined;
}

function namedConfigs(rows,base=[],signing=false) {
  const configs = new Map(base.map(name=>[name,[]]));
  for (const {words,children} of rows) {
    const [first] = words;
    let name;
    if (['create','register','maybeCreate','getByName','named'].includes(first)) name = quoted(words[2]);
    else if (first === 'val' && words[2] === 'by') name = words[1];
    else if (children && words.length === 1 && !['all','configureEach'].includes(first)) name = first;
    if (!name || !(signing?/^[a-zA-Z_][\w-]{0,63}$/:/^[a-zA-Z]\w{0,63}$/).test(name)) continue;
    if (!configs.has(name)) configs.set(name,[]);
    for (const row of children || []) configs.get(name).push(row);
    if (configs.size >= maxVariants) break;
  }
  return [...configs].map(([name,items])=>{
    let suffix = literal(items,'applicationIdSuffix');
    if (suffix === undefined && items.some(row=>row.words[0]==='initWith')) suffix = null;
    return {name,dimension:literal(items,'dimension'),id:literal(items,'applicationId'),suffix,signing:signingReference(items)};
  });
}

function flavorGroups(android) {
  const flavors = namedConfigs(block(android,'productFlavors'));
  if (!flavors.length) return [[]];
  const groups = new Map();
  for (const {words} of android) if (words[0] === 'flavorDimensions') {
    for (const token of words) if (quoted(token)) groups.set(quoted(token),[]);
  }
  const first = groups.keys().next().value;
  for (const flavor of flavors) {
    const key = flavor.dimension || first;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(flavor);
  }
  if (groups.size > 8) return [];
  let sets = [[]];
  for (const group of groups.values()) {
    if (!group.length) continue;
    const next = [];
    outer: for (const set of sets) for (const item of group) {
      next.push([...set,item]);
      if (next.length >= maxVariants) break outer;
    }
    sets = next;
  }
  return sets;
}

function packageId(base,configs) {
  const override = configs.find(config=>config.id !== undefined);
  let id = override ? override.id : base;
  if (!id || id.length > 200) return '';
  for (const {suffix} of configs) {
    if (suffix === null) return '';
    if (suffix) id += suffix.startsWith('.') ? suffix : '.'+suffix;
    if (id.length > 200) return '';
  }
  return /^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(id) ? id : '';
}

async function appVariants(root,dir,signal,variantDetails) {
  const rows = await projectRows(root,dir,signal);
  const android = block(rows,'android'), defaults = block(android,'defaultConfig');
  if (!application(rows,defaults)) return;
  const signingConfigs=namedConfigs(block(android,'signingConfigs'),[],true).map(item=>item.name);
  const fallbackSigning=signingReference(defaults);
  let base = literal(defaults,'applicationId');
  if (base === undefined) base = literal(android,'namespace');
  if (base === undefined) {
    const main = await directory(dir,['src','main']);
    const xml = main && await metadata(path.join(main,'AndroidManifest.xml'));
    base = /<manifest\b[^<>]*?\bpackage\s*=\s*['"]([\w.]+)['"]/.exec(xml?.replace(/<!--[\s\S]*?(?:-->|$)/g,''))?.[1];
  }
  const suffix = literal(defaults,'applicationIdSuffix');
  const types = namedConfigs(block(android,'buildTypes'),['debug','release']);
  // AGP gives debug its own key unless the build explicitly clears it.
  const debug=types.find(item=>item.name==='debug');
  if(debug.signing===undefined)debug.signing='debug';
  const variants = new Map();
  outer: for (const set of flavorGroups([...android,...defaults])) for (const type of types) {
    const configs = [...set,type];
    const name = configs.map(({name},i)=>i ? name[0].toUpperCase()+name.slice(1) : name).join('');
    if (name.length>100)continue;
    const variant={name,packageName:packageId(base,[{suffix},...configs])};
    if(signingConfigs.length||variantDetails){
      variant.buildType=type.name;
      if(variantDetails)variant.flavorNames=set.map(item=>item.name);
      variant.flavor=set.length?name.slice(0,-type.name.length):'';
      const choice=[type,...set].find(row=>row.signing!==undefined&&row.signing!==false);
      const signing=choice?choice.signing:fallbackSigning;
      if(signingConfigs.includes(signing))variant.defaultSigning=signing;
    }
    variants.set(name,variant);
    if(variants.size>=maxVariants)break outer;
  }
  return {variants:[...variants.values()],...(signingConfigs.length&&{signingConfigs})};
}

async function inspectProject(root,signal,{variantDetails=false}={}) {
  if (!local(root) || path.dirname(root) === root || await fs.realpath(root) !== root ||
    !(await fs.lstat(root)).isDirectory()) throw Object.assign(new Error('INVALID'),{code:'INVALID'});
  const {name,modules} = projectSettings(statements(await gradle(root,'settings')));
  const script = path.join(root,'gradlew.bat');
  const stat = await fs.lstat(script).catch(()=>null);
  const wrapper = Boolean(stat?.isFile() && stat.nlink === 1 && await fs.realpath(script) === script);
  const apps = [];
  for (const [target,dir] of modules) {
    if (signal?.aborted) throw Object.assign(new Error('STALE'),{code:'STALE'});
    const folder = dir ? await directory(root,dir.split('/')) : root;
    if (!folder) continue;
    const app = await appVariants(root,folder,signal,variantDetails);
    if (app?.variants.length) apps.push({path:target,dir,...app});
  }
  return {name:name?.trim().slice(0,128) || path.basename(root),wrapper,modules:apps};
}

module.exports = { gitInstallations,discoverEditors,inspectProject,projectSettings,statements,appliedFile,validPath,usesTaskSelection };
