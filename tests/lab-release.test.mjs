import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRelease, crossChecks } from '../src/shared/labRelease.js';

const run = {taskId:'task-1', decision:'pass', failed:0, success:50};
const stable = {key:'B', station:'B', firmware:'v1', decision:'pass', checks:{complete:true,enough:true}, failed:0, runs:[run]};
const selected = {...stable,key:'A',station:'A',failed:1,decision:'block',runs:[{...run,decision:'block',failed:1}]};
const report = {axis:'station', excluded:[], groups:[selected,stable]};
test('single-condition controls require distinct axes and a passing complete sample',()=>{
  assert.deepEqual(crossChecks(report,selected)[0],{kind:'station',value:'B',observed:true});
  for (const patch of [{checks:{complete:false}},{firmware:'v8'},{failed:1},{decision:'review'}]) {
    assert.equal(crossChecks({...report,groups:[selected,{...stable,...patch}]},selected).some(r=>r.observed),false);
  }
  assert.ok(crossChecks(report,{...selected,success:8}).some(r=>r.kind==='repeat'));
});
test('release summaries do not promote missing data, narrow queries, or contradictory evidence to passed',()=>{
  assert.equal(assessRelease(report,stable).verdict,'pass');
  assert.equal(assessRelease(report,selected).verdict,'block');
  for(const patch of [{command:'input'},{from:'2026-03-08'},{excluded:[{firmware:'v1'}]},{excluded:[{}]}]) {
    assert.equal(assessRelease({...report,...patch},stable).verdict,'review');
  }
  assert.equal(assessRelease(report,{...stable,runs:[{...run,decision:'block'}]}).verdict,'block');
});
