'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const dialog=require('../electron/lib/app-message-dialog.cjs');
const {normalizeOptions}=require('../electron/lib/app-message-dialog-service.cjs');
const {confirmPull}=require('../electron/lib/desk-ide.cjs');

const base={root:'C:/project',branch:'main',upstream:'origin/main',restore:[],clean:[]};
const dirty={...base,restore:['gradle.properties'],clean:['draft/']};
const cleanup={...dirty,cleanup:true};
function fixture(t,...responses){
  const prompts=[];
  t.mock.method(dialog,'ask',async options=>{
    prompts.push(normalizeOptions(options));
    assert.equal(options.defaultId,0);
    assert.equal(options.cancelId,0);
    assert.equal(options.buttons[0],'取消');
    assert.ok(responses.length);
    return {response:responses.shift()};
  });
  return prompts;
}

test('clean checkout keeps a single rebase confirmation',async t=>{
  const prompts=fixture(t,1,0);
  assert.equal(await confirmPull(base),true);
  assert.equal(await confirmPull(base),false);
  assert.deepEqual(prompts[0].buttons,['取消','拉取最新代码']);
  assert.match(prompts[0].detail,/git pull --rebase/);
});

test('manual cleanup requires one explicit choice and shows the full sequence',async t=>{
  const prompts=fixture(t,0,1,2,99);
  for(const expected of [false,'keep','clean',false])assert.equal(await confirmPull(cleanup),expected);
  assert.equal(prompts.length,4);
  for(const prompt of prompts){
    assert.equal(prompt.type,'warning');
    assert.deepEqual(prompt.buttons,['取消','保留修改并拉取','确认清理并拉取']);
    assert.match(prompt.message,/还原所有未暂存修改.*永久删除.*拉取失败也不会恢复/);
    assert.match(prompt.detail,/C:\/project\nmain  ←  origin\/main/);
    assert.match(prompt.detail,/git checkout \.  →  git clean -fd  →  git pull --rebase --no-stat/);
    assert.match(prompt.detail,/gradle\.properties[\s\S]*draft\//);
  }
});

test('batch cleanup cannot accidentally select keep or authorize an unknown response',async t=>{
  const prompts=fixture(t,2,0,1);
  for(const expected of [false,false,'clean'])assert.equal(await confirmPull({...cleanup,automatic:true}),expected);
  for(const prompt of prompts){
    assert.equal(prompt.type,'warning');
    assert.deepEqual(prompt.buttons,['取消','确认清理并拉取']);
    assert.doesNotMatch(prompt.message,/快进更新/);
  }
});

test('unverified binary reports never open a destructive dialog or authorize cleanup',async t=>{
  const prompts=fixture(t);
  const restore=Array.from({length:106},(_,i)=>'src/'+i+'.java');
  const issue={...cleanup,uncertain:true,restore};
  assert.equal(await confirmPull(issue),'keep');
  assert.equal(await confirmPull({...issue,automatic:true}),false);
  assert.equal(await confirmPull({...issue,scoped:true}),'keep');
  assert.deepEqual(prompts,[]);
});

test('scoped confirmation names only verified changes and excludes unnecessary commands',async t=>{
  const prompts=fixture(t,2,1,1);
  const scoped={...cleanup,scoped:true};
  assert.equal(await confirmPull({...scoped,clean:[]}),'clean');
  assert.equal(await confirmPull({...scoped,restore:[],automatic:true}),'clean');
  assert.equal(await confirmPull(scoped),'keep');
  assert.equal(await confirmPull({...scoped,restore:[],clean:[]}),false);
  assert.equal(prompts.length,3);
  const [tracked,loose,both]=prompts;
  assert.match(tracked.message,/仅还原列出的未暂存修改/);
  assert.match(tracked.detail,/git --literal-pathspecs checkout --pathspec-from-file=- --pathspec-file-nul  →  git pull --rebase --no-stat/);
  assert.match(tracked.detail,/gradle\.properties/);
  assert.doesNotMatch(tracked.message+tracked.detail,/永久删除|git clean|draft\/|\.java/);
  assert.match(loose.message,/永久删除.*不进入回收站/);
  assert.match(loose.detail,/git clean -fd  →  git pull --rebase --no-stat/);
  assert.doesNotMatch(loose.message+loose.detail,/还原|checkout|gradle\.properties/);
  assert.match(both.detail,/--pathspec-file-nul  →  git clean -fd/);
  for(const prompt of prompts){
    assert.doesNotMatch(prompt.message+prompt.detail,/还原所有|git checkout \./);
    assert.match(prompt.message,/拉取失败也不会恢复/);
  }
});

test('large verified cleanups prioritize configuration files and disclose bounded previews',async t=>{
  const prompts=fixture(t,0);
  const restore=[...Array.from({length:879},(_,i)=>'src/'+i+'.java'),'gradle.properties'];
  const clean=Array.from({length:50},(_,i)=>'draft-'+i+'x'.repeat(4000));
  assert.equal(await confirmPull({...cleanup,restore,clean}),false);
  const [prompt]=prompts;
  assert.doesNotMatch(prompt.message,/二进制文件或误报/);
  assert.match(prompt.detail,/仅预览 20 项，清理将作用于全部 880 项。\ngradle\.properties/);
  assert.match(prompt.detail,/仅预览 20 项，清理将作用于全部 50 项。/);
  assert.ok(prompt.detail.length<64000);
  assert.equal(restore.at(-1),'gradle.properties');
});

test('keeping edits selects only fast-forward pull and lists actual changes',async t=>{
  const prompts=fixture(t,1);
  assert.equal(await confirmPull(dirty),'keep');
  assert.equal(prompts.length,1);
  assert.deepEqual(prompts[0].buttons,['取消','保留修改并拉取','清理并拉取']);
  assert.match(prompts[0].detail,/gradle\.properties[\s\S]*draft\/[\s\S]*--ff-only --no-autostash --no-stat/);
  assert.doesNotMatch(prompts[0].detail,/git checkout|git clean|丢弃/);
});

test('cleanup is authorized only after a second destructive confirmation',async t=>{
  const prompts=fixture(t,0,2,0,2,1);
  assert.equal(await confirmPull(dirty),false);
  assert.equal(await confirmPull(dirty),false);
  assert.equal(await confirmPull(dirty),true);
  assert.equal(prompts.length,5);
  for(const index of [2,4]){
    assert.equal(prompts[index].type,'warning');
    assert.match(prompts[index].message,/永久清除/);
    assert.deepEqual(prompts[index].buttons,['取消','确认清理并拉取']);
    assert.match(prompts[index].detail,/gradle\.properties[\s\S]*draft\//);
  }
});

test('preserve-only blocks cleanup even for invalid answers and empty paths',async t=>{
  const prompts=fixture(t,2,1);
  assert.equal(await confirmPull({...dirty,preserveOnly:true}),false);
  assert.equal(await confirmPull({...base,preserveOnly:true}),'keep');
  for(const prompt of prompts){
    assert.deepEqual(prompt.buttons,['取消','保留修改并拉取']);
    assert.doesNotMatch(prompt.detail+prompt.message,/工作区干净|丢弃|git checkout|git clean/);
  }
});

test('only preserve-only previews may omit paths beyond the first 30',async t=>{
  const prompts=fixture(t,1);
  const restore=Array.from({length:879},(_,i)=>'path-'+i+'-'+ 'x'.repeat(100));
  assert.equal(await confirmPull({...base,restore,preserveOnly:true}),'keep');
  assert.match(prompts[0].detail,/879 项/);
  assert.match(prompts[0].detail,/path-29-/);
  assert.doesNotMatch(prompts[0].detail,/path-30-/);
  await assert.rejects(confirmPull({...base,restore}),{code:'GIT_LIMIT'});
});
