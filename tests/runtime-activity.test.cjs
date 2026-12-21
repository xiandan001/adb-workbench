const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createRuntimeActivities} = require('../electron/lib/runtime-activity.cjs');
const {createActivityRegistry} = require('../electron/lib/workbench-activity.cjs');

test('transfer activity exposes progress but no paths; retry starts a new cancellable occurrence', async () => {
  const registry = createActivityRegistry(), activities = createRuntimeActivities(registry), calls = [];
  const change = status => activities.transfer({id:'abc', direction:'upload', source:'private.file', target:'private.host',
    total:1000, bytes:707, status}, {cancelTransfer:input=>calls.push(input)});
  change('queued');change('running');
  const [row] = registry.list().items;
  assert.equal(row.progress,70);
  assert.equal(row.target.page,'ssh');
  assert.doesNotMatch(JSON.stringify(row),/private/);
  change('conflict');
  assert.equal(registry.list().items[0].status,'failed');
  change('planning');change('running');
  const [retry] = registry.list().items;
  assert.notEqual(row.id,retry.id);
  assert.equal((await registry.cancel(row.id)).ok,false);
  assert.equal((await registry.cancel(retry.id)).ok,true);
  assert.deepEqual(calls,[{transferId:'abc'}]);
  change('cancelled');
  assert.equal(registry.list().items.find(item=>item.id===retry.id).status,'cancelled');
});

test('only the live log capture can be cancelled and the log window receives its own terminal event',async()=>{
  const registry = createActivityRegistry();
  const h = require('./helpers/log-capture-harness.cjs')({activities:createRuntimeActivities(registry)});
  await h.api.startLogCapture({deviceId:'A'});
  const [first] = registry.list().items;
  await h.api.stopLogCapture();
  const second = await h.api.startLogCapture({deviceId:'B'});
  assert.equal((await registry.cancel(first.id)).ok,false);
  const active = registry.list().items.find(row=>row.deviceId==='B');
  assert.equal((await registry.cancel(active.id)).ok,true);
  const {channel,payload} = h.events.at(-1);
  assert.equal(channel,'log:capture-state');
  assert.equal(payload.running,false);
  assert.equal(payload.captureId,second.captureId);
  assert.equal(registry.list().items.find(row=>row.id===active.id).status,'cancelled');
});
