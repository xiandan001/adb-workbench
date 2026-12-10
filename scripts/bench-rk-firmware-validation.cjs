// Offline A/B of picker checks and reviewed RK staging. No ADB, USB or vendor executable.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream, readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
const imageSize = 64 * 1024 * 1024;

async function makeImage(file, fill) {
  const part = Buffer.alloc(1024 * 1024, fill), head = Buffer.from(part);
  head.write('RKFW'); head.writeUInt16LE(102, 4); head.writeUInt32LE(0x33353736, 21);
  head.writeUInt32LE(102, 25); head.writeUInt32LE(4, 29); head.writeUInt32LE(106, 33);
  head.writeUInt32LE(imageSize - 106 - 32, 37);
  const writer = await fs.open(file, 'wx', 0o600), hash = createHash('sha256');
  try {
    for (let pos = 0; pos < imageSize; pos += part.length) {
      const data = pos === 0 ? head : part;
      await writer.writeFile(data); hash.update(data);
    }
  } finally { await writer.close(); }
  return hash.digest('hex');
}

function moduleFor(name, old, deps) {
  const rel = `electron/lib/${name}.cjs`, file = path.join(root, rel);
  const source = old ? execFileSync('git', ['show', `v5.0.13:${rel}`], { cwd: root, encoding: 'utf8' }) : readFileSync(file, 'utf8');
  const requireFromFile = createRequire(file), target = { exports: {} };
  Function('require', 'module', 'exports', '__dirname', '__filename', source)(
    id => Object.hasOwn(deps, id) ? deps[id] : requireFromFile(id), target, target.exports, path.dirname(file), file);
  return target.exports;
}

async function trial(old, base, sources, expectedB) {
  const counts = { sourceStreamBytes: 0, sourceHeaderBytes: 0 };
  const io = { ...fs, async open(filename, ...args) {
    const handle = await fs.open(filename, ...args);
    if (!sources.includes(filename)) return handle;
    const read = handle.read.bind(handle), stream = handle.createReadStream.bind(handle);
    let streaming = false;
    handle.read = async (...params) => {
      const result = await read(...params);
      if (!streaming) counts.sourceHeaderBytes += result.bytesRead;
      return result;
    };
    handle.createReadStream = options => {
      // Node may implement the stream using this same handle.read. Count payload only once.
      streaming = true;
      const reader = stream(options);
      reader.once('end', () => { counts.sourceStreamBytes += reader.bytesRead; });
      return reader;
    };
    return handle;
  } };
  const deps = { 'node:fs/promises': io };
  const preflight = moduleFor('firmware-preflight', old, deps); deps['./firmware-preflight.cjs'] = preflight;
  const receipt = moduleFor('firmware-direct-receipt', old, deps); deps['./firmware-direct-receipt.cjs'] = receipt;
  const { registerFirmwareDirectWorkspace } = moduleFor('firmware-direct-workspace', old, deps);
  const handlers = new Map(), frame = {}, owner = {}, controller = new AbortController();
  const forbid = () => { throw Error('A hardware or write operation must never happen in this benchmark'); };
  const prompts = [], syntheticTarget = 'BENCH-NO-USB';
  let id, stagedDigest, stagedBytes, preparationEndedAt, preparations = 0;
  const api = registerFirmwareDirectWorkspace({ handle:(channel, fn) => handlers.set(channel, fn) }, {
    ownerFor: () => owner, getOwnerFrame: () => frame, canStart: () => true, isWindows: true,
    toolsIdle: async () => true, toolRoot: async () => 'fixture-tool', runAdb: forbid,
    backend: { inspect: async () => ({ ok:true, tool:{ version:'2.46' } }), listRk: async () => ({ok:true, devices:[]}), prepareRk: forbid, write: forbid },
    targetProvider: { queryDirectUsb: async () => ({ok:true, rk:[], mtk:[], adb:[]}) },
    ask: async dialog => {
      prompts.push(dialog);
      if (!dialog.detail.includes('SHA-256')) return { response:0, checkboxChecked:false };
      assert.ok(dialog.checkboxLabel);
      if (!old) assert.ok(dialog.detail.includes(expectedB), 'review must show the digest of the actual image bytes');
      return { response:1, checkboxChecked:true };
    },
    firmware: { ...preflight, ...receipt, prepareStagedDirectFirmware(platform, file, options) {
      preparations++; return receipt.prepareStagedDirectFirmware(platform, file, { ...options, stagingBase:base });
    } },
    createFlow: ({ services }) => ({ active: () => false, isProtected: () => false, status: () => ({}),
      async arm(args) {
        const plan = await services.prepare(args, {signal:controller.signal});
        preparationEndedAt = performance.now();
        assert.equal(plan.ok, true, plan.code);
        const copy = plan.preparedCopy;
        try {
          assert.ok(copy && copy.firmware.path !== args.filePath);
          const context = { owner:frame, signal:controller.signal }, target = old ? { serial:syntheticTarget } : null;
          if (!old) {
            assert.equal(prompts.length, 0, 'do not solicit blind approval before sealing the image');
            assert.equal(await services.confirm(plan, target, context), false, 'reject unreviewed sealed image');
            assert.ok((await services.reviewSealedRk(plan, context)).ok);
          }
          assert.equal(prompts.length, 1, 'exactly one firmware trust review');
          assert.equal(await services.confirm(plan, target, context), false, 'operator declined before writing');
          assert.equal(prompts.length, 2);
          if (old) assert.ok(prompts[1].detail.includes(syntheticTarget));
          else {
            assert.equal(plan.autoPowerOn, true);
            assert.ok(prompts[1].checkboxLabel && prompts[1].detail.includes(plan.profile.board));
            assert.equal(prompts[1].cancelId, prompts[1].defaultId);
          }
          stagedDigest = copy.firmware.sha256;
          stagedBytes = (await fs.stat(copy.firmware.path)).size;
          assert.equal(copy.firmware.contentSha256, expectedB);
          const oracle = createHash('sha256');
          for await (const data of createReadStream(copy.firmware.path)) oracle.update(data);
          assert.equal(oracle.digest('hex'), expectedB, 'staged bytes differ from fixture B');
        } finally { await copy.release(); }
        await assert.rejects(fs.lstat(copy.firmware.path), { code:'ENOENT' });
        return { ok:true };
      } }),
  });
  const invoke = (name, payload) => handlers.get(`firmware:direct:${name}`)({ senderFrame:frame }, 'rk', payload);
  async function select(file) {
    // The normal outer picker does its own small structural read before minting a new ticket.
    assert.ok((await preflight.preflightFirmware('rk', file)).ok);
    id = api.rememberFile('rk', file, frame);
    const result = await invoke('validate-file', { firmwareId:id });
    assert.ok(result.ok && result.reviewRequired, result.code);
    return result;
  }
  const t0 = performance.now();
  for (const file of [sources[0], sources[1], sources[0]]) await select(file);
  const browsing = {...counts, elapsedMs:Math.round(performance.now() - t0)};
  assert.equal(browsing.sourceStreamBytes, old ? 3 * imageSize : 0); assert.equal(preparations, 0);
  assert.ok(browsing.sourceHeaderBytes > 0 && browsing.sourceHeaderBytes < 65536); assert.equal(prompts.length, 0);
  counts.sourceHeaderBytes = counts.sourceStreamBytes = 0;
  const t1 = performance.now();
  const selected = await select(sources[1]);
  if (!selected.quickReview) assert.ok((await invoke('review-file', { firmwareId:id, mode:'upgrade' })).ok);
  assert.ok((await invoke('arm', { firmwareId:id, mode:'upgrade', coldStart:true })).ok);
  assert.equal(preparations, 1); assert.equal(stagedBytes, imageSize);
  assert.equal(counts.sourceStreamBytes, (old ? 2 : 1) * imageSize);
  assert.ok(!(await fs.readdir(base)).some(name => name.startsWith('veylo-flash-')));
  return { browsing, selectingAndPreparingB:{...counts, stagedBytes, elapsedMs:Math.round(preparationEndedAt - t1)}, stagedDigest };
}

(async () => {
  const parent = await fs.realpath(os.tmpdir()), base = await fs.mkdtemp(path.join(parent,'awb-rk-review-bench-'));
  assert.equal(path.dirname(base), parent);
  try {
    const sources = ['A.img','B.img'].map(n => path.join(base,n));
    await makeImage(sources[0], 0x13); const hash = await makeImage(sources[1], 0x05);
    const before = await trial(true, base, sources, hash), after = await trial(false, base, sources, hash);
    assert.equal(before.stagedDigest, after.stagedDigest);
    console.log(JSON.stringify({ imageSize, before, after, hardwareCommands:0, stagedBytesVerified:true, retainedTempCopies:0 }, null, 2));
  } finally {
    if (path.dirname(base) !== parent || !path.basename(base).startsWith('awb-rk-review-bench-') || await fs.realpath(base) !== base) throw Error('Unexpected benchmark directory');
    await fs.rm(base, { recursive:true, force:true });
  }
})().catch(cause => { console.error(cause); process.exitCode = 1; });
