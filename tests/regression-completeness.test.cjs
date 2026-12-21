const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createRequire } = require('node:module');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-r01-'));
  t.after(() => {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('quality-r01-')) {
      fs.rmSync(root, {recursive:true, force:true});
    }
  });
  const files = path.resolve(__dirname, '../electron/lib/regression-report.cjs');
  const nodeRequire = createRequire(files);
  const state = { generation: 1, counts: {}, fail: new Set(), logs: '', boot: '12345678-abcd-4012-8900-000000000001',
    packages: [{ packageName: 'com.example.system', system:true, path:'/system/app/A.apk', versionCode:'23' }] };
  function read(key, data) {
    state.counts[key] = (state.counts[key] || 0) + 1;
    if (state.fail.has(key)) throw new Error('timeout');
    return data;
  }
  const mocks = {
    electron: {app:{ getPath:()=>root }},
    './version.cjs': {getAppVersion:()=> 'fixture'},
    './device-registry.cjs': {resolveDeviceRef: id=>({id,status:'device',generation:state.generation,transportId:8})},
    './package-manager.cjs': {listPackages:async()=>read('packages',state.packages)},
    './performance-monitor.cjs': {collectSnapshot:async()=>read('performance',{cpu:{usage:13},memory:{usage:22},disk:[]})},
    './adb-runtime.cjs': {runAdb:async args=>{
      assert.ok(!args.includes('-c'));
      const key = args.includes('get-state')?'online':args.includes('getprop')?'props':
        args.includes('logcat')?(args.includes('crash')?'crash':'logcat'):'boot';
      const value = {online:'device',props:'[ro.product.model]: [Fixture]\n[ro.build.display.id]: [Build]',boot:state.boot,
        crash: state.logs,logcat:''}[key];
      try {return {ok:true, stdout:read(key,value)};} catch { return {ok:false,error:'timeout',stdout:''}; }
    }}
  };
  const context = {module:{exports:{}},require:key=>mocks[key] || nodeRequire(key), Buffer,process,console,structuredClone,AbortController, setTimeout, clearTimeout};
  vm.runInNewContext(fs.readFileSync(files,'utf8'),context,{filename:files});
  const handlers = {};
  context.module.exports.register({ handle:(name,fn)=>{handlers[name]=fn;} });
  const deviceId = 'unit-01';
  const baseline = await context.module.exports.captureBaseline(deviceId, {includePerformance:false});
  const run = async extra => {
    const response = await handlers['regression:run']({sender:{id:4}}, {deviceId, baselinePath:baseline.path, includePerformance:false,...extra});
    assert.equal(response.ok,true,response.error);
    return response.result;
  };
  return {state,run,baseline,context,handlers};
}
test('E01: 81 mixed baselines + damaged file; selected report, UI, Markdown, stored JSON and MCP agree, eligibility never trusts a missing sample',async t=>{
  const {state,run,baseline,context,handlers}=await fixture(t);
  const folder=path.dirname(baseline.path),original=JSON.parse(fs.readFileSync(baseline.path,'utf8'));
  for(let i=0;i<80;i++){
    const other={...original,id:'A-'+i,deviceId:'unit-02',snapshot:{...original.snapshot,deviceId:'unit-02'},capturedAt:new Date(Date.parse(original.capturedAt)+1000*(i+1)).toISOString()};
    fs.writeFileSync(path.join(folder,'A-'+i+'.json'),JSON.stringify(other));
  }
  fs.writeFileSync(path.join(folder,'damaged.json'),'{');
  const page=await handlers['regression:listBaselines']({sender:{id:4}},{deviceId:'unit-01',requestId:'e01',selectedPath:baseline.path,limit:20});
  assert.equal(page.total,1);assert.equal(page.selected.id,baseline.id);assert.equal(page.issueCount,1);
  const mcp=await require('./helpers/mcp-scoped-fixture.cjs').fixture(t,{'./regression-report.cjs':context.module.exports});
  await mcp.start();
  const sid=(await mcp.post('initialize',{},'review')).sid;
  const ask=async reportId=>(await mcp.post('tools/call',{name:'workbench_review',arguments:{area:'quality',reportId}},'review',sid)).result.structuredContent;
  const {renderToStaticMarkup}=require('react-dom/server'),{createElement}=require('react'),{transformSync}=require('rolldown/utils');
  const {tr}=await import('../src/shared/i18n.js');
  const source=fs.readFileSync(path.join(__dirname,'../src/components/RegressionCoverage.jsx'),'utf8')
    .replace(/^import .+;\r?\n/gm,'').replaceAll('export function','function');
  const icon=()=>null;
  const view=vm.runInNewContext(transformSync('RegressionCoverage.jsx',source,{jsx:{runtime:'classic',pragma:'jsx'}}).code+'\nRegressionCoverage',{
    tr,useLocale:()=> 'zh-CN',jsx:createElement,CheckCircle2:icon,AlertCircle:icon,Loader2:icon,RefreshCw:icon,FileText:icon,FolderOpen:icon,
  });
  const {observeRound,newEvidence}=require('../electron/lib/comparable-baseline.mjs');
  const {decide}=require('../electron/lib/quality-trends.cjs');
  for(const [key,status,label,gate] of [['packages','unverified','未验证','review'],['empty','failed','失败','block'],['logcat','unverified','未验证','review']]){
    state.fail.clear();state.packages=key==='empty'?[]:original.snapshot.packages;
    if(key!=='empty')state.fail.add(key);
    const result=await run(),counts=JSON.stringify(state.counts);
    const md=fs.readFileSync(result.reportPath,'utf8'),saved=JSON.parse(fs.readFileSync(result.summaryPath,'utf8'));
    const html=renderToStaticMarkup(createElement(view,{result}));
    const agent=await ask(result.id);
    assert.equal(result.status,status);assert.equal(saved.diff.status,status);assert.equal(agent.status,status);
    assert.equal(agent.decision,gate);
    assert.equal(agent.removed,key==='empty'?1:key==='packages'?null:0);
    assert.ok(html.includes(label)&&html.includes(result.id));
    assert.ok(md.includes(status==='failed'?'未通过':'未验证'));
    assert.equal(JSON.stringify(state.counts),counts);
    assert.ok(!JSON.stringify(agent).includes('unit-01'));
    const proof=newEvidence();
    observeRound(proof,{targetIndex:0,index:1,status:'success',steps:[],warnings:result.diff.coverageMissing?[{fail:true,type:'collection'}]:[]},[]);
    const decision=decide({issues:proof.issues,actual:1,success:1,failed:0,cancelled:0,uncovered:0,hardBlock:status==='failed'},{revision:1,minRate:99,minSamples:1});
    assert.equal(decision.decision,gate);
    t.diagnostic(JSON.stringify({case:key,records:81,damaged:page.issueCount,result:result.status,stored:saved.status,html:label,agent:agent.status,gate,removed:agent.removed}));
  }
  assert.equal((await ask('../outside')).ok,false);
  assert.equal(mcp.actions(),0);
});
test('AC-01-1 package timeout is not an empty inventory', async t=>{
  const {state,run} = await fixture(t);
  state.fail.add('packages');
  const missed = await run();
  assert.equal(missed.diff.packageDiff.removed.length,0);
  assert.equal(missed.status,'unverified');
  state.fail.clear();
  state.packages = [];
  const empty = await run();
  assert.equal(empty.diff.packageDiff.removed.length,1);
  assert.equal(empty.status,'failed');
});
test('AC-01-2 log failure cannot pass; explicit performance skip is not a failure', async t=>{
  const {state,run} = await fixture(t);
  state.fail.add('logcat');
  const result = await run();
  assert.equal(result.status,'unverified');
  assert.doesNotMatch(fs.readFileSync(result.reportPath,'utf8'),/未发现回归差异|未在当前日志尾部发现/);
  state.fail.clear();
  const complete = await run();
  assert.equal(complete.status,'passed');
  assert.equal(complete.diff.coverage.find(s=>s.key==='performance').verdict,'skipped');
  assert.equal(state.counts.performance,undefined);
});
test('AC-01-3 retain confirmed crash and original result; retry only missing data',async t=>{
  const {state,run} = await fixture(t);
  state.fail.add('packages');
  state.logs='FATAL EXCEPTION: simulated';
  const first = await run();
  assert.equal(first.status,'failed');
  assert.ok(first.retryId);
  const previous = fs.readFileSync(first.summaryPath,'utf8');
  state.fail.clear();
  state.counts={};
  const second = await run({retryId:first.retryId});
  assert.equal(second.status,'failed');
  assert.equal(second.parentRunId,first.id);
  assert.notEqual(first.summaryPath,second.summaryPath);
  assert.equal(previous,fs.readFileSync(first.summaryPath,'utf8'));
  assert.equal(state.counts.packages,1);
  for (const key of ['props','logcat','crash','performance']) assert.equal(state.counts[key],undefined);
  await assert.rejects(run({retryId:first.retryId}));
});

test('changed generation, reboot and baseline edits invalidate single-use retry handles', async t=>{
  const {state,run,baseline} = await fixture(t);
  state.fail.add('packages');
  for (const change of [
    ()=>{ state.generation++; },
    ()=>{ state.boot='12345678-abcd-4012-8900-000000000002'; },
    ()=>{ const file=JSON.parse(fs.readFileSync(baseline.path)); file.name='changed'; fs.writeFileSync(baseline.path,JSON.stringify(file)); }
  ]) {
    const {retryId} = await run();
    assert.ok(retryId);
    const reads=state.counts.packages;
    change();
    await assert.rejects(run({retryId}), /补采/);
    assert.equal(state.counts.packages,reads);
  }
});

test('a separate log retry has its own time window; legacy records cannot silently pass', async t=>{
  const {state,run,context} = await fixture(t);
  state.fail.add('logcat');
  const original=await run();
  state.fail.clear();
  state.counts={};
  const next=await run({retryId:original.retryId});
  assert.equal(next.parentRunId,original.id);
  assert.equal(next.current.checks.logcat.state,'collected');
  assert.equal(next.current.checks.crash.from,original.current.checks.crash.from);
  assert.equal(next.current.checks.props.from,original.current.checks.props.from);
  assert.equal(state.counts.logcat,1);
  assert.equal(state.counts.crash,undefined);
  assert.equal(state.counts.packages,undefined);
  const legacy={ ...original.current, checks:undefined };
  assert.equal(context.compareSnapshots(legacy,next.current).status,'unverified');
});
