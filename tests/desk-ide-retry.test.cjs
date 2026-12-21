'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {retryInput}=require('../electron/lib/desk-ide-retry.cjs');

test('bulk retries prefer failures, explicit cancellation retries remain available',async()=>{
  const items=['completed','failed','cancelled'].map(stage=>({variant:stage,stage,packageName:''}));
  const job={ended:1,root:'project',module:':app',items};
  const module={path:':app',variants:items.map(({variant})=>({name:variant}))};
  const retry=async variant=>(await retryInput({job,variant,root:{file:job.root},module})).items.map(item=>item.variant);
  assert.deepEqual(await retry(),['failed']);
  assert.deepEqual(await retry('cancelled'),['cancelled']);
  await assert.rejects(retry('completed'),{code:'VARIANT'});
  job.items=[items[2]];
  assert.deepEqual(await retry(),['cancelled']);
});
