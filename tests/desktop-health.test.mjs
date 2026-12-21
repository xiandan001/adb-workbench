import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {createDesktopHealth} from '../electron/lib/desktop-health.cjs';
import {desktopHealth,observeDesktop,watchVitals} from '../src/shared/desktopVitals.js';

test('main event loop sampling resets each window and closes without retaining a timer',async t=>{
  const probe=createDesktopHealth();
  t.after(probe.close);
  await wait(230);
  const first=probe.sample();
  assert.ok(Number.isFinite(first.peakMs)&&first.peakMs>=0);
  assert.ok(first.busyPercent>=0&&first.busyPercent<=100);
  assert.equal(probe.sample().peakMs,null);
});

test('memory warnings require sustained growth, not brief spikes, sparse samples or route switches',()=>{
  const memory=values=>desktopHealth(values.map((workingMiB,index)=>({at:index*30000,workingMiB}))).memory;
  assert.equal(memory([]),null);
  assert.equal(memory([100,200]),null);
  assert.equal(memory([100,100,100,100,100,2000]).growing,false);
  assert.equal(memory([100,100,100,100,400,400]).growing,false);
  assert.deepEqual(memory([200,200,300,300,400,400]),{deltaMiB:200,growing:true});
  assert.equal(desktopHealth(Array.from({length:6},(_,i)=>({at:i*60025,workingMiB:200+50*i}))).memory.growing,true);
  assert.equal(memory([500,500,400,400,300,300]).growing,false);
});

test('monitor refreshes on successful samples only and stops rendering while hidden or closed',async t=>{
  const before={window:globalThis.window,document:globalThis.document};
  const source=new EventTarget();
  const sample={ok:true,rows:[],workingMiB:300,cpu:0,mainLoop:{peakMs:5,busyPercent:4}};
  globalThis.window={electronAPI:{desktopVitals:async()=>sample}};
  globalThis.document=source;
  const dispose=observeDesktop();
  t.after(()=>{watchVitals(false);dispose();Object.assign(globalThis,before);});
  const events=[];
  watchVitals(true,value=>events.push(value));
  await wait(0);
  assert.equal(events[0].current.mainLoop.peakMs,5);
  source.hidden=true;
  source.dispatchEvent(new Event('visibilitychange'));
  await wait(0);
  assert.equal(events.length,1);
  source.hidden=false;
  source.dispatchEvent(new Event('visibilitychange'));
  await wait(0);
  assert.equal(events.length,2);
  watchVitals(false);
  source.dispatchEvent(new Event('visibilitychange'));
  await wait(0);
  assert.equal(events.length,2);
});

test('stale blocking peaks expire; queue occupancy excludes interactive and waiting jobs',()=>{
  const rows=[{at:0,mainLoop:{peakMs:450}},{at:50000,mainLoop:{peakMs:2}}];
  const queue={tasks:[
    {priority:'interactive',state:'running',waitMs:50000},
    {priority:'index',state:'waiting',waitMs:26000},
    {priority:'report',state:'running',waitMs:0},
  ]};
  assert.deepEqual(desktopHealth(rows,queue),{memory:null,background:1,waitMs:26000,blocked:true});
  assert.equal(desktopHealth([...rows,{at:61000}],queue).blocked,false);
});
