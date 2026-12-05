const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

test('serial self-check and test station operations are explicit, fixed-channel preload methods', async () => {
  let api;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
    process: { argv: [] },
    require(name) {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (_key, value) => { api = value; } },
        ipcRenderer: { invoke: (...args) => { calls.push(args); } }
      };
    }
  });
  assert.deepEqual(calls, []);
  const probe = { sessionId: 'session-1' }, station = { name: 'QA' };
  await api.serialSelfCheck(probe);
  await api.testStationsList();
  await api.testStationsSave(station);
  await api.testStationsRemove('station-1');
  assert.deepEqual(structuredClone(calls), [
    ['serial:self-check', probe],
    ['workbench:test-stations:list'],
    ['workbench:test-stations:save', station],
    ['workbench:test-stations:remove', { id: 'station-1' }]
  ]);
});
