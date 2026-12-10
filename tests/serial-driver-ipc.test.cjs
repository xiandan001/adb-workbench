const test = require('node:test');
const assert = require('node:assert/strict');
const { createSerialController } = require('../electron/lib/serial.cjs');
const { summarizeFtdi, registerSerialDrivers } = require('../electron/lib/serial-driver-ipc.cjs');
const { queryWindowsFtdi, installWindowsFtdi } = require('../electron/lib/serial-driver-windows.cjs');

const complete = {
  packages: [{ name: 'ftdibus.inf', published: 'oem21.inf', version: '2.14.1.8' },
    { name: 'ftdiport.inf', published: 'oem22.inf', version: '2.14.1.8' }],
  devices: [{ productId: '6010', role: 'converter', problemCode: 0 },
    { productId: '6010', role: 'port', port: 'COM7', problemCode: 0, ignored: 'SECRET_SERIAL' },
    { productId: '6010', role: 'port', port: 'COM6', problemCode: 0 }],
};
const missing = { packages: [], devices: [{ productId: '6010', role: 'converter', problemCode: 28 }] };

test('FTDI detection separates ready channels, driver pack, Code 28, partial and no USB', () => {
  const ready = summarizeFtdi(complete);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.installed, true);
  assert.deepEqual(ready.ports, ['COM6', 'COM7']);
  assert.deepEqual(ready.packages.map(entry => entry.version), ['2.14.1.8', '2.14.1.8']);
  assert.doesNotMatch(JSON.stringify(ready), /SECRET_SERIAL|oem21/);
  assert.equal(summarizeFtdi({ ...complete, devices: [] }).state, 'installed');
  assert.equal(summarizeFtdi(missing).state, 'missing');
  assert.deepEqual(summarizeFtdi(missing).problemCodes, [28]);
  assert.equal(summarizeFtdi({ packages: [complete.packages[0]], devices: [] }).state, 'partial');
  assert.equal(summarizeFtdi({ packages: [], devices: [] }).state, 'not-detected');
  assert.equal(summarizeFtdi({ devices: missing.devices }).state, 'unknown');
});

function fixture(overrides = {}) {
  const handlers = new Map(), calls = [];
  const sender = { mainFrame: {} };
  const owner = { webContents: sender, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  let next = missing;
  registerSerialDrivers({ handle: (key, fn) => handlers.set(key, fn) }, {
    host: 'win32', getOwner: () => owner, query: () => next, isBusy: () => false,
    chooseDirectory: async () => ({ filePaths: ['C:/native-driver-selection'], canceled: false }),
    openExternal: async url => { calls.push(url); },
    reserveInstall: () => { calls.push('reserve'); return () => calls.push('release'); },
    install: async (directory, products) => {
      calls.push({ directory, products });
      next = complete;
      return { ok: true, code: 'installer-exited' };
    },
    ...overrides,
  });
  return { event, sender, calls, call: (name, ...args) => handlers.get('serial-driver:' + name)(event, ...args), handlers };
}

test('driver install acts only on native selection after main-frame gate and confirms by observing Windows again', async () => {
  const f = fixture();
  assert.equal((await f.call('status')).state, 'missing');
  assert.equal((await f.call('install', 'C:/supplied-by-renderer')).code, 'forbidden');
  assert.equal((await f.handlers.get('serial-driver:install')({ ...f.event, senderFrame: {} })).code, 'forbidden');
  assert.deepEqual(f.calls, []);
  const result = await f.call('install');
  assert.equal(result.success, true);
  assert.equal(result.status.state, 'ready');
  assert.deepEqual(f.calls, ['reserve', { directory: 'C:/native-driver-selection', products: ['6010'] }, 'release']);
  assert.equal((await f.call('source', 'https://untrusted.invalid')).code, 'forbidden');
  assert.equal((await f.call('source')).success, true);
  assert.equal(f.calls.at(-1), 'https://ftdichip.com/drivers/vcp-drivers/');
});

test('successful pnputil exit without binding is not reported as installation success', async () => {
  const f = fixture({ install: async () => ({ ok: true, code: 'installer-exited' }) });
  const result = await f.call('install');
  assert.equal(result.code, 'not-confirmed');
  assert.equal(result.status.state, 'missing');
});

test('a stale native selection or newly opened serial workspace never gets to installer', async () => {
  let f;
  f = fixture({ chooseDirectory: async () => {
    f.sender.mainFrame = {};
    return { filePaths: ['C:/native-driver-selection'], canceled: false };
  } });
  assert.equal((await f.call('install')).code, 'forbidden');
  assert.deepEqual(f.calls, []);
  const locked = fixture({ reserveInstall: () => null });
  assert.equal((await locked.call('install')).code, 'busy');
  assert.deepEqual(locked.calls, []);
  const unsupported = fixture({ host: 'linux' });
  assert.equal((await unsupported.call('status')).state, 'unsupported');
  assert.equal((await unsupported.call('install')).code, 'unsupported');
});

test('closed-port reservation prevents either workspace opening during maintenance', async () => {
  const states = { rs232: 'disconnected', terminal: 'connecting' }, calls = [], handlers = new Map();
  const sender = {};
  const controller = createSerialController({
    getOwner: () => ({ webContents: sender, isDestroyed: () => false }),
    workspaces: {
      get: workspace => ({ hasActiveConnection: () => false, connect: async () => calls.push(workspace) }),
      statusMetadata: () => Object.fromEntries(Object.entries(states).map(([key, status]) => [key, { status }])),
      snapshot: () => ({}),
    },
  });
  controller.register({ handle: (key, fn) => handlers.set(key, fn) });
  assert.equal(controller.reserveDriverMaintenance(), null);
  states.terminal = 'disconnected';
  const release = controller.reserveDriverMaintenance();
  assert.equal(typeof release, 'function');
  for (const workspace of ['rs232', 'terminal']) {
    assert.equal((await handlers.get('serial:connect')({ sender }, { workspace })).success, false);
  }
  assert.deepEqual(calls, []);
  release();
  assert.equal((await handlers.get('serial:connect')({ sender }, { workspace: 'terminal' })).success, true);
  assert.deepEqual(calls, ['terminal']);
});

test('Windows helper binds exact FTDI signed catalogs and only fixed OS commands', async () => {
  let script;
  const run = async source => { script = source; return { ok: true }; };
  assert.equal((await installWindowsFtdi('\\\\host\\unsafe', ['6010'], { run })).code, 'untrusted-package');
  assert.equal((await installWindowsFtdi('C:/root', ['6010;evil'], { run })).code, 'untrusted-package');
  assert.equal(script, undefined);
  await queryWindowsFtdi({ run });
  assert.match(script, /Present = TRUE.*VID_0403/);
  assert.match(script, /SetupGetInfPublishedName/);
  assert.match(script, /SetupVerifyInfFile/);
  await installWindowsFtdi('C:/native-driver-selection', ['6010'], { run });
  assert.match(script, /HoldDirectory/);
  assert.match(script, /HoldFile\(\$file\)/);
  assert.match(script, /REPARSE_POINT/);
  assert.match(script, /UNTRUSTED_FTDI_INF/);
  assert.match(script, /'ftdibus\.inf', 'ftdiport\.inf'/);
  assert.match(script, /'\/add-driver' \(Join-Path \$r \$name\) '\/install'/);
  assert.match(script, /-Verb RunAs/);
  assert.doesNotMatch(script, /\/delete-driver|\/uninstall|\/force|\/add-driver[^\n]*\*/);
});
