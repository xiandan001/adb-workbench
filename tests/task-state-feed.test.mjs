import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webcrypto } from 'node:crypto';
import { subscribeTaskState } from '../src/shared/taskStateFeed.js';
import { createTaskActivityProjection, prepareActivityItems } from '../src/shared/activityDismissals.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const full = (revision, activeTasks = [], history = []) => ({ revision, ok: true, activeTasks, history });
const delta = (revision, ...ids) => ({ revision, upserts: ids.map(id => ({ id, status: 'running', progress: revision })) });
function fixture() {
  const requests = [], observe = [], listeners = new Set();
  const api = {
    taskState: () => new Promise(resolve => requests.push(resolve)),
    taskObserve(active) { observe.push(active); return active ? api.taskState() : Promise.resolve(); },
    onTaskCenterUpdate(cb) { listeners.add(cb); return () => listeners.delete(cb); }
  };
  return { api, requests, observe, emit: event => listeners.forEach(cb => cb(event)), listeners };
}

test('per-window detail listener merges progress without touching history; terminal, clear and unsubscribe are immediate', async () => {
  const f = fixture(), events = [], off = subscribeTaskState(f.api, v => events.push(v));
  f.emit(delta(5, 'B')); const history = [{ id:'done' }];
  f.requests.shift()(full(4, [{id:'A'}], history)); await settle();
  assert.deepEqual(events.at(-1).activeTasks.map(t => t.id), ['A', 'B']);
  const same = [], off2 = subscribeTaskState(f.api, s => same.push(s)); assert.equal(f.listeners.size, 1);
  f.emit(delta(6, 'A')); assert.equal(same.at(-1).history, history); assert.equal(same.at(-1).activeTasks[0].progress, 6);
  assert.equal(events.at(-1).activeTasks[1], events.at(-2).activeTasks[1]);
  const terminal = { task: {id:'A',status:'failed'}, ...full(7, [{id:'B'}], [{id:'A',status:'failed'}, ...history]) };
  f.emit(terminal); assert.equal(events.at(-1).task, terminal.task); assert.deepEqual(events.at(-1).activeTasks, [{id:'B'}]);
  f.emit(full(8, [{id:'B'}], [])); assert.deepEqual(events.at(-1).history, []);
  off(); assert.deepEqual(f.observe, [true]); off2(); assert.deepEqual(f.observe, [true,false]); assert.equal(f.listeners.size,0);
});

test('a gap fetches a fresh snapshot without applying out-of-sequence rows, stale reads cannot roll back completion', async () => {
  const f = fixture(), events = [], off=subscribeTaskState(f.api,s=>events.push(s));
  f.requests.shift()(full(10)); await settle();
  f.emit(delta(12,'A')); f.emit(delta(13,'B'));
  assert.equal(events.at(-1).revision,10); assert.equal(f.requests.length,1);
  f.requests.shift()(full(12,[{id:'A'}])); await settle(); assert.deepEqual(events.at(-1).activeTasks.map(t=>t.id),['A','B']);
  f.emit(delta(16,'C')); f.emit(full(17,[],[{id:'C',status:'cancelled'}]));
  f.requests.shift()(full(15)); await settle(); assert.equal(events.at(-1).revision,17); assert.equal(f.requests.length,0);
  off(); const later=[], off2=subscribeTaskState(f.api,s=>later.push(s));
  f.requests.shift()(full(23,[],[{id:'latest'}])); await settle(); assert.deepEqual(later[0].history,[{id:'latest'}]); off2();
});

test('sidebar does not enable detailed task observation and digest keys are reused for unchanged identities', async () => {
  const f=fixture(), results=[], history=[{id:'done',status:'success'}];
  const api={...f.api,taskActivityState:f.api.taskState,onTaskActivityUpdate:f.api.onTaskCenterUpdate};
  const project=createTaskActivityProjection(), off=subscribeTaskState(api,s=>results.push(project(s)),true);
  f.requests.shift()(full(1,[{id:'a',status:'running',completedSteps:1}],history)); await settle();
  f.emit(delta(2,'a')); assert.equal(results[1], results[0]); assert.ok(!('completedSteps' in results[0][0]));
  assert.deepEqual(f.observe,[]); off();
  let digests=0;
  const crypto={subtle:{digest(...args){digests++;return webcrypto.subtle.digest(...args);}},randomUUID:()=>webcrypto.randomUUID()};
  const map=new Map(), input=[{identity:'t',active:true,through:1},{identity:'done',active:false,through:2}];
  await Promise.all([prepareActivityItems(input,map,crypto),prepareActivityItems(input,map,crypto)]);
  await prepareActivityItems(input.map(x=>({...x,through:3})),map,crypto);
  assert.equal(digests,2);
});

test('failed bootstrap can be repaired on next event, with a single in-flight read', async () => {
  const f=fixture(), results=[], off=subscribeTaskState(f.api, state=>results.push(state));
  f.requests.shift()({ok:false}); await settle(); assert.equal(results.length,0);
  f.emit(delta(34,'a')); f.emit(delta(35,'a')); assert.equal(f.requests.length,1);
  f.requests.shift()(full(34,[],[{id:'done'}])); await settle();
  assert.deepEqual(f.observe,[true,true]); assert.equal(results.at(-1).revision,35);
  assert.equal(results.at(-1).history[0].id,'done'); off();
});
