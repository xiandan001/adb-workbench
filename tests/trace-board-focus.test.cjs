const {test}=require('node:test');
const assert=require('node:assert/strict');
const {targetProfile,profileCommand}=require('../electron/lib/performance-trace-target.cjs');

test('Android 17: window list alone does not contain the display-level focus',()=>{
  assert.match(profileCommand,/dumpsys window 2>/);
  assert.match(profileCommand,/mCurrentFocus=/);
  const lines=['IFPD','build','__display','16666666','Physical size: 3840x2160','__focus',
    '  mFocusedApp=ActivityRecord{5 u0 com.android.launcher3/.Launcher t34}',
    '  mCurrentFocus=Window{b u0 com.xbh.whiteboard/.MainActivity}',
    '__process',' PID NAME','   431 com.xbh.whiteboard','   820 com.android.launcher3'];
  const result=targetProfile(lines);
  assert.equal(result.packageName,'com.xbh.whiteboard');
  assert.equal(result.targetPid,431);
  assert.equal(targetProfile(lines,'com.android.launcher3').targetPid,820);
  assert.equal(targetProfile(lines,'',true).packageName,'');
});


test('input capture is opt-in by target, source and supported OS and always redacted',()=>{
  const {traceConfig,probeResult}=require('../electron/lib/performance-trace.cjs');
  const spec={packageName:'com.xbh.whiteboard',sdk:37};
  const src=['linux.ftrace','android.input.inputevent'];
  const plan=traceConfig('ui',10,src,spec);
  assert.match(plan,/android_input_event_config/);
  assert.match(plan,/TRACE_MODE_USE_RULES/);
  assert.match(plan,/TRACE_LEVEL_REDACTED/);
  assert.match(plan,/match_any_packages: "com.xbh.whiteboard"/);
  assert.match(plan,/match_secure: false/);
  assert.doesNotMatch(plan,/TRACE_LEVEL_COMPLETE|TRACE_MODE_TRACE_ALL/);
  assert(probeResult({sdk:37,sources:src},'ui').sources.includes(src[1]));
  for(const cfg of [traceConfig('boot',10,src,spec),traceConfig('ui',10,[],spec),traceConfig('ui',10,src,{}),
    traceConfig('ui',10,src,{...spec,sdk:32})])assert.doesNotMatch(cfg,/android_input_event_config/);
});


test('high traffic: 15 seconds fit 96 MiB, but constrained hosts and rolling captures keep a small cap',()=>{
  const {traceConfig,captureBudget,shortCapture}=require('../electron/lib/performance-trace.cjs');
  assert.match(traceConfig('ui',15,['linux.ftrace']),/max_file_size_bytes: 100663296/);
  assert.equal(captureBudget(15,false,{freeKiB:65536,hostFreeKiB:1000000}),33554432);
  assert.equal(captureBudget(600,true),33554432);
  const job={bytes:33513949,limitBytes:33554432,seconds:15,capture:{},summary:{startMs:1234,endMs:9999.594}};
  assert.equal(shortCapture(job),true);
  assert.equal(shortCapture({...job,stop:true}),false);
  assert.equal(shortCapture({...job,trigger:{}}),false);
  assert.equal(shortCapture({...job,summary:{startMs:10,endMs:15001}}),false);
});
