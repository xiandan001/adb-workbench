const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createPackageInventory } = require('../../electron/lib/package-inventory.cjs');

function fixture(source, packageCount = 1000) {
  const filename = require.resolve('../../electron/lib/package-manager.cjs'), local = createRequire(filename);
  const handlers = new Map(), calls = [], model = { clock: 0, generation: 2, beforeDump: null };
  const inventory = createPackageInventory({ now: () => model.clock });
  const rows = new Map(Array.from({ length: packageCount }, (_, index) => {
    const name = `com.fixture.p${index}`; return [name, { folder: `/data/app/${name}`, uid: String(10000 + index), version: '42' }];
  }));
  async function runAdb(args) {
    calls.push(args);
    if (args.includes('list')) {
      const exact = args.at(-1).startsWith('com.') ? args.at(-1) : '';
      return { ok: true, stdout: [...rows].filter(([name]) => name.includes(exact)).map(([name, p]) => `package:${p.folder}/base.apk=${name} uid:${p.uid} versionCode:${p.version}`).join('\n') };
    }
    if (args.includes('dumpsys')) {
      if (model.beforeDump) await model.beforeDump();
      const name = args.at(-1), p = rows.get(name);
      return { ok: true, stdout: p ? `  Package [${name}]:\n    codePath=${p.folder}\n    userId=${p.uid}\n    versionName=2.0\n    versionCode=${p.version}\n    User 0: installed=true enabled=1\n` : `Unable to find package: ${name}` };
    }
    return { ok: true, stdout: 'Success' };
  }
  const mod = { exports: {} };
  vm.runInNewContext(source || fs.readFileSync(filename, 'utf8'), {
    module: mod, console, require(id) {
      if (id === 'electron') return { app: {} };
      if (id === './adb-runtime.cjs') return { runAdb };
      if (id === './device-registry.cjs') return { resolveDeviceRef: () => {
        if (model.unconfirmed) throw Object.assign(new Error('Unconfirmed fixture target'), {code:'DEVICE_UNCONFIRMED'});
        return { generation: model.generation };
      } };
      if (id === './package-inventory.cjs') return { inventory };
      if (id === './vip.cjs') return { getStatusAsync: async () => ({activated:true}) };
      if (id === './harmony-apps.cjs') return {};
      return local(id);
    }
  }, { filename });
  mod.exports.register({ handle: (name, fn) => handlers.set(name, fn) });
  const counts = () => ({ fullLists: calls.filter(args => args.includes('list') && !args.at(-1).startsWith('com.')).length,
    targetLists: calls.filter(args => args.includes('list') && args.at(-1).startsWith('com.')).length,
    details: calls.filter(args => args.includes('dumpsys')).length });
  return { model, rows, calls, counts, api: mod.exports, invoke: (op, data = {}) => handlers.get('package:' + op)({}, { deviceId:'fixture-device', ...data }) };
}
module.exports = { fixture };
