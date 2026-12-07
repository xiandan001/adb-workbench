const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./fixtures/package-manager-runtime.cjs');
const { createPackageInventory } = require('../electron/lib/package-inventory.cjs');

test('detail reads use main-owned list basics while permissions and exports never trust cached or caller data', async () => {
  const f = fixture(null, 12), name = 'com.fixture.p1';
  assert.equal((await f.invoke('list')).packages.length, 12);
  for (let i = 0; i < 10; i++) {
    const res = await f.invoke('detail', {packageName:`com.fixture.p${i}`, path:'BAD-FIXTURE'});
    assert.equal(res.detail.path, `/data/app/com.fixture.p${i}/base.apk`);
    assert.equal(res.detail.uid,String(10000+i));
  }
  assert.deepEqual(f.counts(), { fullLists:1, targetLists:0, details:10 });
  await f.invoke('permissions',{ packageName:name });
  await f.invoke('exportApk',{ packageName:name,localPath:'fixture-output.apk' });
  assert.deepEqual(f.counts(), { fullLists:1, targetLists:2, details:12 });
});

test('replacement, expiry, disconnect/rebind, and explicit refresh never silently reuse stale inventory', async () => {
  const f = fixture(null,12), name = 'com.fixture.p1', query = () => f.invoke('detail', {packageName:name});
  await f.invoke('list');
  f.rows.get(name).folder='/data/app/~~pad==/pkg==';
  const changed = await query(); assert.equal(changed.detail.path,'/data/app/~~pad==/pkg==/base.apk');
  assert.equal(f.counts().targetLists,1, 'target filter is substring based but result must match exactly');
  await f.invoke('list'); await query(); assert.equal(f.counts().targetLists,1);
  f.model.clock=16000; await query(); assert.equal(f.counts().targetLists,2);
  await f.invoke('list'); f.model.generation++; await query(); assert.equal(f.counts().targetLists,3);
  f.model.unconfirmed=true; assert.equal((await query()).ok,false); f.model.unconfirmed=false;
  const cold = await f.invoke('detail',{deviceId:'another-fixture',packageName:name});
  assert.equal(cold.detail.path,'/data/app/~~pad==/pkg==/base.apk'); assert.equal(f.counts().targetLists,4);
  let finish; f.model.beforeDump = () => new Promise(r => {finish=r;}); const old = query();
  f.model.generation++; finish(); assert.equal((await old).ok,false);
});

test('completed install/uninstall invalidates inventory before the next detail without bypassing a live target read', async () => {
  const f = fixture(null,12), name='com.fixture.p1'; await f.invoke('list');
  await f.api.installPackage('fixture-device','fake-test-only');
  await f.invoke('detail',{packageName:name}); assert.equal(f.counts().targetLists,1);
  await f.invoke('list'); await f.invoke('uninstall',{packageName:name}); f.rows.delete(name);
  const result = await f.invoke('detail',{packageName:name}); assert.equal(result.detail.path,undefined);
  assert.equal(f.counts().targetLists,2);
});

test('late list completions cannot overwrite newer work, and retained inventories are bounded', () => {
  const c=createPackageInventory({ maxEntries:2,maxDevices:1 }); const first=c.begin('a',0), newer=c.begin('a',0);
  c.finish('a',newer,[{packageName:'right'}]); c.finish('a',first,[{packageName:'stale'}]);
  assert.ok(c.get('a',0,'right')); assert.equal(c.get('a',0,'stale'),undefined);
  const other=c.begin('b',0); c.finish('b',other,[{packageName:'n'},{packageName:'n1'},{packageName:'n2'}]);
  assert.equal(c.get('a',0,'right'),undefined); assert.equal(c.get('b',0,'n'),undefined);
  c.invalidate('b'); c.finish('b',other,[{packageName:'n'}]); assert.equal(c.get('b',0,'n'),undefined);
});
