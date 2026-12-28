const test=require('node:test');
const assert=require('node:assert/strict');
const {compareSessions}=require('../electron/lib/log-session-operations.cjs');

function session(id,errors=[]) {
  return {id,name:id,deviceId:'tablet-A',source:'realtime',buffers:['main','crash'],markers:[],aiTurns:[],
    retest:{scene:'Draw',beforeMs:30000,afterMs:10000,rounds:4,metrics:{cpu:33,fps:58}},
    entries:['begin',...errors,'end'].map((raw,i)=>({id:String(i),raw,level:i>0&&i<=errors.length?'E':'I',source:'realtime',
      clockBasis:'device-local-year-unknown',receivedAt:100000+i*500,deviceId:'tablet-A',pkg:'desk.app'}))};
}

test('F8 comparisons use same-window minute and per-round denominators, retain both contexts and report new signals',()=>{
  const a=session('before',['A','A','B']),b=session('after',['A','C']);
  b.retest.metrics.fps=60;
  const result=compareSessions(a,b);
  assert.equal(result.rateComparable,true);
  assert.equal(result.before.durationMs,40000);
  assert.equal(result.after.metrics.fps,60);
  const common=result.groups.find(g=>g.change==='fewer');
  assert.equal(common.beforePerMinute,3);
  assert.equal(common.afterPerRound,.25);
  assert.equal(common.beforeFirst.value,100500);
  assert.equal(common.beforeEvidence.line,2);
  assert.equal(common.beforeEvidence.context[0].text,'begin');
  assert.equal(common.afterEvidence.context[1].text,'A');
  assert.equal(result.firstDifference.position,2);
  assert.equal(result.firstDifference.before.preview.line,3);
  assert.equal(result.firstDifference.after.preview.context[1].text,'C');
  assert.deepEqual(result.summary,{added:1,absent:1,more:0,fewer:1,same:0});
});

test('identity, gap, scope, scene, rounds and clocks must agree before interpreting changes',()=>{
  for (const mutate of [
    b=>{b.deviceId='other';}, b=>{b.truncated=true;}, b=>{b.entries[0].tag='VeyloGap';}, b=>{b.buffers=['system'];},
    b=>{b.retest.beforeMs=20000;}, b=>{b.entries[1].receivedAt=null;}, b=>{b.retest.rounds=2;},
    b=>{b.retest.scene='Boot';},b=>{delete b.retest;},b=>{b.entries[0].deviceId='foreign';},b=>{b.filter={text:'error'};},
  ]) {
    const a=session('before',['timeout']),b=session('after',['timeout']);mutate(b);
    const result=compareSessions(a,b);
    assert.equal(result.rateComparable,false,String(mutate));
    assert.equal(result.firstDifference,null);
    assert.equal(result.groups[0].beforePerMinute,undefined);
    assert.equal(result.groups[0].afterPerRound,undefined);
    assert.ok(result.warnings.length);
  }
});

test('different ordering identifies the first divergent error even when totals match',()=>{
  const a=session('before',['A','B','C']),b=session('after',['A','C','B']);
  const result=compareSessions(a,b);
  assert.equal(result.firstDifference.position,2);
  assert.equal(result.summary.same,3);
  assert.equal(compareSessions(a,structuredClone(a)).firstDifference,null);
});

test('undeclared round counts never become fabricated rounds; bounded previews and group totals survive',()=>{
  const a=session('before',['before']),b=session('after',Array.from({length:130},(_,n)=>'issue '+n));
  delete a.retest.rounds;delete b.retest.rounds;
  a.retest.beforeMs=120000;b.retest.beforeMs=120000;
  const result=compareSessions(a,b);
  assert.equal(result.groups.length,100);
  assert.equal(result.groups[0].afterPerRound,undefined);
  assert.equal(result.summary.added,130);
});
