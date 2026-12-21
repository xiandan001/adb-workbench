import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verificationNotice, watchIdeVerification } from '../src/shared/ideVerification.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const args = {
  deviceId:'D1', binding:{id:'D1',generation:0,transportId:'2',serverSession:'main'},
  packageName:'com.demo', durationMs:30000, retestOf:'base', ideRetest:true,
  selection:{logs:true,performance:true,video:false,serial:[],ssh:[]},
};
const job = {id:'build', deploy:true, deviceId:'D1', packageName:'com.demo'};
const result = {packageName:'com.demo', activity:'com.demo/.Main'};
const complete = {...job, result, stage:'completed', ended:100};
const running = {id:'new', status:'recording', retestOf:'base'};
const saved = {...running, status:'completed', endedAt:200};
const sample = {lines:100, samples:5, elapsedMs:30000};
const review = {ok:true, now:{...sample,id:'new'}, previous:{...sample,id:'base'},
  comparison:{comparable:true,before:{packageName:'com.demo'},after:{packageName:'com.demo'}}};

function harness(t) {
  const handlers = new Set(), starts = [], reviews = [], messages = [], opens = [];
  const api = {
    onWorkbenchActivity(callback) { handlers.add(callback); return () => handlers.delete(callback); },
    deskIde:async () => ({ok:true,job}),
    reproductionStart:async input => { starts.push(input); return {ok:true,session:running}; },
    reproductionOpen:async () => ({ok:true,session:running}),
    reproductionReview:async id => { reviews.push(id);return review; },
  };
  globalThis.window = {electronAPI:api};
  t.after(() => { delete globalThis.window; });
  const fire = id => handlers.forEach(callback => callback({items:[{id,endedAt:90}]}));
  const run = (build=job,input=args) => watchIdeVerification(build, {args:input}, {
    showToast:message=>messages.push(message), onStart:session=>opens.push(session.id),
  });
  return {api,handlers,starts,reviews,messages,opens,fire,run};
}

test('only a matching successful launch starts exactly one pinned capture; terminal save triggers automatic review', async t => {
  const h = harness(t);
  const finish = h.run();
  h.fire('another-build');
  await tick();
  assert.deepEqual(h.starts, []);
  h.api.deskIde = async () => ({ok:true,job:complete});
  h.fire('build'); h.fire('build');
  await tick();
  assert.deepEqual(h.starts,[args]);
  assert.deepEqual(h.opens,['new']);
  h.fire('reproduction:base');
  await tick();
  assert.deepEqual(h.reviews,[]);
  h.api.reproductionOpen = async () => ({ok:true,session:saved});
  h.fire('reproduction:new');
  await finish;
  assert.deepEqual(h.reviews,['new']);
  assert.match(h.messages.at(-1),/未命中不代表已修复/);
  assert.equal(h.handlers.size,0);
});

test('failed or cancelled jobs, no launcher, stale target and unbound plans fail closed',async t => {
  const h = harness(t);
  for (const patch of [{stage:'cancelled'}, {stage:'failed'}, {deploy:false}, {items:[]}, {deviceId:'D2'},
    {id:'another'}, {result:{...result,noLauncher:true}}, {result:{...result,activity:'com.other/.Main'}},
    {result:{...result,packageName:'com.other'}}]) {
    h.api.deskIde = async () => ({ok:true,job:{...complete,...patch}});
    await h.run();
  }
  await h.run(job,{...args,binding:{id:'D1'}});
  await h.run(job,{...args,selection:{logs:true}});
  assert.equal(h.handlers.size,0);
  assert.deepEqual(h.starts,[]);
});

test('interrupted, non-comparable, truncated or prematurely stopped evidence has no success verdict', () => {
  for (const patch of [{comparison:null}, {previous:null}, ...[{partial:true},{lines:0},{samples:0},{elapsedMs:7000}]
    .map(update=>({now:{...review.now,...update}}))]) {
    assert.match(verificationNotice({...review,...patch},args),/证据不足/);
  }
});
