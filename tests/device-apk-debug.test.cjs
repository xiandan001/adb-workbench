const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,writeFile,unlink,rmdir,stat}=require('node:fs/promises');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {createHash}=require('node:crypto');
const {createStudio}=require('../electron/lib/device-studio.cjs');

const binding={id:'fixture',transport:'adb',transportId:'12',generation:3,serverSession:'local'};
const application='org.demo.fixture';
const file=Buffer.from('fixture-only APK bytes');
async function request(t){
  const dir=await mkdtemp(join(tmpdir(),'apk-auth-'));
  const path=join(dir,'test.apk');
  t.after(async()=>{await unlink(path);await rmdir(dir);});
  await writeFile(path,file);
  const attrs=await stat(path);
  return {binding,application,path,size:attrs.size,modified:attrs.mtimeMs};
}
function setup({approved=true,entitled=true,debuggable=true,mismatch=false,wrongUid=false}={}){
  const calls=[];
  const expectDigest=createHash('sha256').update(file).digest('hex');
  const api=createStudio({
    membership:async()=>({activated:entitled}),
    resolve:(_id,opts)=>{assert.equal(opts.deviceRef,binding);assert.equal(opts.requireBinding,true);return binding;},
    approve:async (targets,action)=>{
      assert.equal(targets[0],binding);
      assert.ok(action.description.includes(application));
      assert.match(action.description,/\.apk/);
      calls.push('approve');
      return approved;
    },
    adb:async(args,opts)=>{
      assert.equal(opts.deviceRef,binding);
      assert.deepEqual(args.slice(0,3),['-s',binding.id,'shell']);
      const command=args.slice(3).join(' ');
      calls.push(command);
      const data={
        ['dumpsys package '+application]:'Packages:\n  Package ['+application+'] (example):\n    userId=10243\n    flags=[ '+(debuggable?'DEBUGGABLE':'HAS_CODE')+' ]\n',
        ['pm path '+application]:'package:/data/app/~~123/foo/base.apk\npackage:/data/app/~~123/foo/split.apk',
        'sha256sum /data/app/~~123/foo/base.apk':mismatch?'other':expectDigest,
        ['run-as '+application+' id -u']:wrongUid?'0':'10243',
        ['pidof '+application]:'180 183',
        ['dumpsys meminfo '+application]:'TOTAL PSS: 2400',
      };
      if(Object.hasOwn(data,command))return {ok:true,stdout:data[command]};
      assert.match(command,/^run-as org\.demo\.fixture du -sk (?:files|cache|databases|shared_prefs)$/);
      return {ok:true,stdout:'20\t'+args.at(-1)};
    }
  });
  return {api,calls};
}
test('local debug view rechecks membership and one-shot approval before transport access',async t=>{
  const input=await request(t);
  const denied=setup({approved:false});
  assert.equal((await denied.api.debug(input,()=>true)).cancelled,true);
  assert.deepEqual(denied.calls,['approve']);
  const free=setup({entitled:false});
  await assert.rejects(free.api.debug(input,()=>true),{code:'MEMBERSHIP'});
  assert.deepEqual(free.calls,[]);
  const invalid=setup();
  await assert.rejects(invalid.api.debug({...input,application:'x; echo bad'},()=>true),{code:'INPUT'});
  assert.deepEqual(invalid.calls,[]);
});
test('non-debuggable, different APK bytes and UID changes block sandbox queries',async t=>{
  const input=await request(t);
  for(const [flags,code] of [[{debuggable:false},'NOT_DEBUGGABLE'],[{mismatch:true},'MISMATCH'],[{wrongUid:true},'NOT_DEBUGGABLE']]){
    const {api,calls}=setup(flags);
    await assert.rejects(api.debug(input,()=>true),{code});
    assert.equal(calls.some(line=>line.includes(' du ')),false);
  }
});
test('inspection returns metrics only and refuses a disappearing owner',async t=>{
  const input=await request(t);
  const {api,calls}=setup();
  const result=await api.debug(input,()=>true);
  assert.deepEqual(result,{ok:true,pids:[180,183],pss:2400,usage:{files:20,cache:20,databases:20,shared_prefs:20}});
  assert.equal(calls[0],'approve');assert.equal(calls.filter(x=>x==='approve').length,1);
  const expired=setup();
  await assert.rejects(expired.api.debug(input,()=>expired.calls.length<3),{code:'CHANGED'});
  assert.equal(expired.calls.some(line=>line.startsWith('run-as')),false);
});
