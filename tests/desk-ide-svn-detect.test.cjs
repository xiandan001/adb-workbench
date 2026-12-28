'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { zipSync } = require('fflate');
const { detectSvn,findCommand,parentName } = require('../electron/lib/desk-ide-svn-detect.cjs');

const windows=process.platform==='win32';
const exe=name=>windows ? name+'.exe' : name;
const action='com/xbh/plugin/SvnMainAction',client='com/xbh/plugin/net/NetClient';
const repo='https://svn.example.invalid:8443/releases/';
const release='https://publish.example.invalid/fscp-api';

// Java class metadata with a decoy URL before the selected String constant.
function java(owner,field,value) {
  const word=n=>[n>>>8,n&255];
  const text=s=>[1,...word(Buffer.byteLength(s)),...Buffer.from(s)];
  return Buffer.from([0xca,0xfe,0xba,0xbe,0,0,0,52,...word(10),
    ...text(owner),7,...word(1),...text('http://dev.example.invalid/not-used'),8,...word(3),
    ...text(field),...text('Ljava/lang/String;'),...text('ConstantValue'),...text(value),8,...word(8),
    ...word(1),...word(2),...word(0),...word(0),...word(1),
    ...word(26),...word(5),...word(6),...word(1),...word(7),0,0,0,2,...word(9),0,0,0,0]);
}

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'svn-detect-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const root=path.join(dir,'project'),bin=path.join(dir,'bin');
  const env={APPDATA:dir,PATH:bin,ProgramFiles:path.join(dir,'Program Files')};
  await fs.mkdir(path.join(root,'.git'),{recursive:true});
  async function tool(folder,name) {
    const file=path.join(folder,exe(name));
    await fs.mkdir(folder,{recursive:true});
    await fs.writeFile(file,'fixture',{mode:0o700});
    return file;
  }
  async function plugin(changes={},version='2.1.8') {
    const plugins=path.join(dir,'Google','AndroidStudio2026.1.3','plugins');
    await fs.mkdir(plugins,{recursive:true});
    const file=path.join(plugins,'svnPlugin-'+version+'-all.jar');
    await fs.writeFile(file,zipSync({
      'META-INF/plugin.xml':Buffer.from('<idea-plugin><id>com.xbh.uploadSvn</id></idea-plugin>'),
      [action+'.class']:java(action,'ROOT_URL',repo),
      [client+'.class']:java(client,'ENV_RELEASE',release),
      ...changes,
    }));
  }
  const detect=options=>detectSvn({root,env,apk:'out/release/Lab_1.0.apk',...options});
  return {root,bin,env,tool,plugin,detect};
}

test('detects only published static defaults from the identified plugin; never runs jars or SVN',async t=>{
  const h=await fixture(t);
  t.mock.method(childProcess,'execFile',()=>assert.fail('no executable expected'));
  const executable=await h.tool(path.join(h.env.ProgramFiles,'TortoiseSVN','bin'),'svn');
  await h.plugin();
  await h.plugin({'META-INF/plugin.xml':Buffer.from('<id>other</id><!-- <id>com.xbh.uploadSvn</id> -->'),
    [action+'.class']:java(action,'ROOT_URL','https://unused.example.invalid/')},'2.1.9');
  assert.deepEqual(await h.detect(),{repository:repo,fscp:release,parent:'Lab',subdir:'',executable});
});

test('wrong class, credentials, oversized data and development fields never supply defaults',async t=>{
  const h=await fixture(t);
  for (const [svn,api] of [
    [java('wrong/Class','ROOT_URL',repo),java(client,'ENV_DEVELOP',release)],
    [java(action,'ROOT_URL','https://user:pw@example.invalid/test/'),Buffer.alloc(65537)],
    [java(action,'ROOT_URL','file:///unsafe'),java(client,'ENV_RELEASE','https://pub.example.invalid/?token=secret')],
  ]) {
    await h.plugin({[action+'.class']:svn,[client+'.class']:api});
    const result=await h.detect();
    assert.equal(result.repository,'');
    assert.equal(result.fscp,'');
  }
});

test('derives plugin folder names without requiring a checkout, tools or a server',async()=>{
  for (const [apk,parent] of [['dir_with_under/app.apk','app'],['x\\Lab_Test_1.apk','Lab'],
    ['XbhPlatformMiddleWare5.2_17.apk','XbhPlatformMiddleWare5.0'],['demoXbhWhiteBoard_1.apk','XbhWhiteBoard4.0']]) {
    assert.equal(parentName(apk),parent);
    assert.deepEqual(await detectSvn({apk,env:{}}),{repository:'',fscp:'',parent,subdir:'',executable:''});
  }
});

test('command detection ignores project, relative and linked executables',async t=>{
  const h=await fixture(t);
  const unsafe=await h.tool(h.root,'svn');
  await fs.mkdir(h.bin);
  await fs.link(unsafe,path.join(h.bin,exe('svn')));
  h.env.PATH=['.',h.root,h.bin].join(path.delimiter);
  assert.equal(await findCommand('svn',h.env,h.root),'');
  const valid=await h.tool(path.join(h.env.ProgramFiles,'TortoiseSVN','bin'),'svn');
  assert.equal(await findCommand('svn.exe',h.env,h.root),valid);
  assert.equal(await findCommand('cmd',h.env,h.root),'');
});

test('Git for Windows prefers the independent bin launcher over unrelated later PATH entries', {skip:!windows},async t=>{
  const h=await fixture(t);
  const home=path.join(h.env.APPDATA,'Tools','Git'), cmd=path.join(home,'cmd'),bin=path.join(home,'bin');
  const shim=await h.tool(cmd,'git');
  const next=await h.tool(h.bin,'git');
  const env={Path:'"'+cmd.toLowerCase()+'";'+h.bin};
  assert.equal(await findCommand('git',env,h.root),shim);
  await fs.link(shim,path.join(cmd,'git-lfs.exe'));
  assert.equal(await findCommand('git',env,h.root),next);
  const alternate=await h.tool(bin,'git');
  assert.equal(await findCommand('git.exe',env,h.root),alternate);
  assert.equal(await findCommand('git',env,home),next);
  await fs.link(alternate,path.join(h.root,'linked.exe'));
  assert.equal(await findCommand('git',env,h.root),next);
});

test('Git for Windows uses the PATH shim only for a verified git-lfs pair with an identical independent launcher', {skip:!windows},async t=>{
  const h=await fixture(t);
  const home=path.join(h.env.APPDATA,'Custom Git Tools','Git'),cmd=path.join(home,'cmd'),bin=path.join(home,'bin');
  const shim=await h.tool(cmd,'git'),alternate=await h.tool(bin,'git'),next=await h.tool(h.bin,'git');
  const env={Path:'"'+cmd.toLowerCase()+'";'+h.bin};
  await fs.writeFile(shim,'MZ launcher A');
  await fs.link(shim,path.join(cmd,'git-lfs.exe'));
  await fs.writeFile(alternate,'MZ launcher B');
  assert.equal(await findCommand('git',env,h.root),alternate);
  await fs.writeFile(alternate,'MZ launcher A');
  assert.equal(await findCommand('git.exe',env,h.root),shim);
  assert.equal(await findCommand('git',env,home),next);
  assert.equal(await findCommand('git',env,bin),next);
  await fs.link(shim,path.join(h.root,'third.exe'));
  assert.equal(await findCommand('git',env,h.root),alternate);
});

test('unrelated hard links or a redirected sibling never authorize a Git shim', {skip:!windows},async t=>{
  const h=await fixture(t);
  const home=path.join(h.env.APPDATA,'Tools','Git'),cmd=path.join(home,'cmd'),bin=path.join(home,'bin');
  const shim=await h.tool(cmd,'git'),alternate=await h.tool(bin,'git');
  const env={Path:cmd};
  for(const f of [shim,alternate,await h.tool(cmd,'git-lfs')])await fs.writeFile(f,'MZ launcher');
  await fs.link(shim,path.join(h.root,'wrong.exe'));
  assert.equal(await findCommand('git',env,h.root),alternate);
  const other=path.join(h.env.APPDATA,'Other','Git'),otherCmd=path.join(other,'cmd');
  const linked=await h.tool(otherCmd,'git');
  await fs.writeFile(linked,'MZ launcher');
  await fs.link(linked,path.join(otherCmd,'git-lfs.exe'));
  await fs.symlink(bin,path.join(other,'bin'),'junction');
  assert.equal(await findCommand('git',{Path:otherCmd},h.root),'');
});

test('Git registry fallback is bounded, queries only installation paths and handles a custom drive', {skip:!windows},async()=>{
  const reg=path.join(process.env.SystemRoot,'System32','reg.exe');
  const queries=[];
  const paths=await require('../electron/lib/desk-ide-discovery.cjs').gitInstallations(reg,(file,args,options,done)=>{
    assert.equal(file,reg);
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert.ok(options.timeout>=3000&&options.timeout<=5000);
    queries.push(args);
    if(args[1].startsWith('HKCU'))return done(Error('not registered'));
    done(null,Buffer.from('    InstallPath    REG_SZ    D:\\Apps\\Git Tools\\Git\r\n'));
  });
  assert.deepEqual(paths,['D:\\Apps\\Git Tools\\Git']);
  assert.deepEqual(queries,['HKCU','HKLM'].map(hive=>['query',hive+'\\Software\\GitForWindows','/v','InstallPath']));
});

test('the registered Git install works without PATH and cannot redirect into a project', {skip:!windows},async t=>{
  const h=await fixture(t);
  const home=path.join(h.env.APPDATA,'Custom Apps','Git');
  const cmd=path.join(home,'cmd');
  await fs.link(await h.tool(cmd,'git'),path.join(cmd,'git-lfs.exe'));
  const alternate=await h.tool(path.join(home,'bin'),'git');
  await h.tool(path.join(h.root,'cmd'),'git');
  const env={SystemRoot:process.env.SystemRoot,PATH:''};
  const registry=t.mock.method(require('../electron/lib/desk-ide-discovery.cjs'),'gitInstallations',async reg=>{
    assert.equal(reg,path.join(env.SystemRoot,'System32','reg.exe'));
    return [h.root,home];
  });
  assert.equal(await findCommand('svn',env,h.root),'');
  assert.equal(await findCommand('git',env,h.root),alternate);
  assert.equal(registry.mock.callCount(),1);
  assert.equal(await findCommand('git',env,h.root,AbortSignal.abort()),'');
  assert.equal(registry.mock.callCount(),1);
});

test('Git fallback rejects a junction into the project even when it supplies a regular bin launcher', {skip:!windows},async t=>{
  const h=await fixture(t);
  const home=path.join(h.env.APPDATA,'Other','Git');
  await fs.mkdir(path.join(home,'cmd'),{recursive:true});
  await h.tool(path.join(h.root,'bin'),'git');
  await fs.symlink(path.join(h.root,'bin'),path.join(home,'bin'),'junction');
  assert.equal(await findCommand('git',{Path:path.join(home,'cmd')},h.root),'');
});

test('Git runs from its own directory with a bounded clean environment and upstream precedence',async t=>{
  const h=await fixture(t);
  const git=await h.tool(h.bin,'git');
  await h.tool(h.root,'git');
  h.env.PATH=[h.root,h.bin].join(path.delimiter);
  h.env.GIT_CONFIG_COUNT='10';
  const replies=['origin/feature/topic\n',null,'local-branch\n',null,null];
  const calls=[];
  t.mock.method(childProcess,'execFile',(file,args,options,done)=>{
    calls.push({file,args,options});
    const value=replies.shift();
    done(value ? null : Error('not found'),value);
  });
  assert.equal((await h.detect()).subdir,'feature');
  assert.equal((await h.detect()).subdir,'local-branch');
  assert.equal((await h.detect()).subdir,'');
  assert.equal(calls.length,5);
  const {file,args,options}=calls[0];
  assert.equal(file,git);
  assert.ok(args.includes('--git-dir='+path.join(h.root,'.git')));
  assert.deepEqual(args.slice(-3),['rev-parse','--abbrev-ref','@{u}']);
  assert.ok(args.some(value=>value.startsWith('core.hooksPath=')));
  assert.equal(options.cwd,h.bin);
  assert.equal(options.shell,false);
  assert.ok(options.timeout>0 && options.maxBuffer<=4096);
  assert.equal(options.env.GIT_CONFIG_COUNT,undefined);
  assert.equal(options.env.GIT_OPTIONAL_LOCKS,'0');
  assert.equal(options.env.GIT_TERMINAL_PROMPT,'0');
  assert.equal(options.env.GIT_ALLOW_PROTOCOL,'');
});

test('cancellation stops the Git probe and does not attempt the fallback',async t=>{
  const h=await fixture(t);
  await h.tool(h.bin,'git');
  const controller=new AbortController();
  const run=t.mock.method(childProcess,'execFile',(_file,_args,options,done)=>{
    options.signal.addEventListener('abort',()=>done(Error('cancelled')),{once:true});
    controller.abort();
  });
  await assert.rejects(h.detect({signal:controller.signal}),{code:'STALE'});
  await assert.rejects(h.detect({signal:controller.signal}),{code:'STALE'});
  assert.equal(run.mock.callCount(),1);
});

test('direct HEAD lookup works without Git, commits, remotes or user configuration',async t=>{
  const h=await fixture(t);
  const dir=path.join(h.root,'.git');
  await fs.writeFile(path.join(dir,'HEAD'),'ref: refs/heads/develop_5.3\n');
  assert.equal((await h.detect({env:{}})).subdir,'develop_5.3');
  await fs.writeFile(path.join(dir,'HEAD'),'ref: refs/heads/topic/nested\n');
  await fs.writeFile(path.join(dir,'config'),'[branch "topic/nested"]\nmerge = refs/heads/other\n'+' '.repeat(256*1024));
  assert.equal((await h.detect({env:{}})).subdir,'topic');
  await fs.writeFile(path.join(dir,'HEAD'),'a'.repeat(40)+'\n');
  assert.equal((await h.detect({env:{}})).subdir,'');
});

test('only the current upstream supplies the folder even when the Git executable would stall',async t=>{
  const h=await fixture(t);
  await h.tool(h.bin,'git');
  const run=t.mock.method(childProcess,'execFile',()=>{});
  const dir=path.join(h.root,'.git');
  await fs.writeFile(path.join(dir,'HEAD'),'ref: refs/heads/local/alias\n');
  await fs.writeFile(path.join(dir,'config'),[
    '[remote "origin"]','url = https://user:secret@example.invalid/',
    '[branch "local"]','merge = refs/heads/not-current',
    '[branch "local/alias"]','remote = origin','merge = "refs/heads/develop_5.3/release" # selected',
    '[branch "another"]','merge = refs/heads/other',
  ].join('\r\n'));
  const info=await h.detect();
  assert.equal(info.subdir,'develop_5.3');
  assert.doesNotMatch(JSON.stringify(info),/secret|origin/);
  await fs.link(path.join(dir,'HEAD'),path.join(dir,'linked-head'));
  assert.equal((await h.detect()).subdir,'');
  assert.equal(run.mock.callCount(),0);
});

test('linked worktrees require a verified back-pointer to use common branch settings',async t=>{
  const h=await fixture(t);
  const file=path.join(h.root,'.git'),common=path.join(h.env.APPDATA,'main','.git');
  const dir=path.join(common,'worktrees','project');
  await fs.mkdir(path.dirname(common));
  await fs.rename(file,common);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(file,'gitdir: '+path.relative(h.root,dir)+'\n');
  await fs.writeFile(path.join(dir,'HEAD'),'ref: refs/heads/test-local\n');
  await fs.writeFile(path.join(dir,'commondir'),'../..\n');
  await fs.writeFile(path.join(common,'config'),'[branch "test-local"]\nmerge = refs/heads/remote\n');
  await fs.writeFile(path.join(dir,'gitdir'),file+'-different\n');
  assert.equal((await h.detect()).subdir,'');
  await fs.writeFile(path.join(dir,'gitdir'),file+'\n');
  assert.equal((await h.detect()).subdir,'remote');
});
