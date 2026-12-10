const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('desktop flashing bridge offers explicit preparation and cancellation but no legacy target operations', async () => {
  let api; const calls = [];
  vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
    process: { argv: [] }, require: () => ({
      contextBridge: { exposeInMainWorld(_key, value) { api = value; } },
      ipcRenderer: { invoke: (...args) => { calls.push(args); return Promise.resolve({ok:true}); } },
    }),
  });
  for (const name of ['firmwareDirectChoose','firmwareDirectRegisterTarget','firmwareDirectEnterLoader']) {
    assert.equal(Object.hasOwn(api, name), false, name);
  }
  assert.equal(calls.length, 0);
  for (const [platform, mode] of [['rk','upgrade'], ['mtk','format-all-download']]) {
    const request = { firmwareId:'selected-image',mode,coldStart:true };
    await api.firmwareDirectArm(platform,request);
    await api.firmwareDirectCancel(platform,'this-job');
    assert.deepEqual(calls.splice(0), [
      ['firmware:direct:arm',platform,request], ['firmware:direct:cancel',platform,'this-job'],
    ]);
  }
});
