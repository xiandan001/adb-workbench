const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { register } = require('../electron/lib/firmware-workspace.cjs');
const { register: registerDrop } = require('../electron/lib/workbench-drop.cjs');
const { recentFileId } = require('../electron/lib/firmware-recent.cjs');

async function workspace(t, extra = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'firmware-recent-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const handlers = new Map(), ipc = { handle: (name, callback) => handlers.set(name, callback) };
  const sender = { mainFrame: {}, isDestroyed: () => false };
  const owner = { webContents: sender, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  let picked;
  const dialogs = [];
  const options = {
    hostPlatform: 'win32', tools: {}, getMainWindow: () => owner,
    electron: { app: { getPath: () => root }, dialog: { showOpenDialog: async (_owner, config) => {
      dialogs.push(config);
      return picked ? { filePaths: [picked] } : { canceled: true };
    } } },
    ...extra,
  };
  const reopen = () => register(ipc, options);
  reopen();
  registerDrop(ipc, options);
  const call = (name, ...args) => handlers.get('firmware:' + name)(event, ...args);
  return { root, dialogs, call, reopen, sender,
    choose(file) { picked = file; return call('chooseFile', 'auto'); },
    drop(file) { return handlers.get('desktop:dropped')(event, [file]); },
  };
}

async function rkPackage(root, name = 'upgrade.IMG', chip = 0x33353736) {
  const file = path.join(root, name);
  const bytes = Buffer.alloc(222);
  bytes.write('RKFW');
  bytes.writeUInt16LE(102, 4);
  bytes.writeUInt32LE(chip, 21);
  bytes.writeUInt32LE(102, 25);
  bytes.writeUInt32LE(24, 29);
  bytes.writeUInt32LE(126, 33);
  bytes.writeUInt32LE(64, 37);
  bytes.write('BOOT', 102);
  bytes.write('RKAF', 126);
  await fs.writeFile(file, bytes);
  return file;
}

async function mtkPackage(root, project = 'aiot8391p2_64_bsp') {
  const file = path.join(root, 'FLASH.xml');
  await fs.writeFile(file, '<flash-mode><project>' + project + '</project><dagent>da.bin</dagent><scatter>scatter.xml</scatter></flash-mode>');
  await fs.writeFile(path.join(root, 'scatter.xml'),
    '<root><platform>MT8189</platform><partition is_download="true" file_name="boot.img"/></root>');
  await fs.writeFile(path.join(root, 'da.bin'), 'agent');
  await fs.writeFile(path.join(root, 'boot.img'), 'partition');
  return file;
}

test('automatic picker accepts complete RK and MTK packages offline, never unrelated XML or partitions', async t => {
  const f = await workspace(t);
  const rk = await rkPackage(f.root), mtk = await mtkPackage(f.root);
  for (const [platform, file] of [['rk', rk], ['mtk', mtk]]) {
    const result = await f.choose(file);
    assert.equal(result.platform, platform);
    assert.ok(result.firmwareId);
    assert.deepEqual(f.dialogs.at(-1).filters[0].extensions, ['img', 'xml']);
  }
  await fs.copyFile(mtk, path.join(f.root, 'other.xml'));
  for (const name of ['other.xml', 'boot.img']) {
    const result = await f.choose(path.join(f.root, name));
    assert.equal(result.code, 'unsupported-format');
    assert.equal(result.firmwareId, undefined);
  }
  f.reopen();
  const { items } = await f.call('recentFiles');
  assert.equal(items.length, 2);
  assert.ok(items.every(item => !item.match && !item.firmwareId && item.available));
  assert.deepEqual(new Set(items.map(item => item.filePath)), new Set([rk, mtk]));
});

test('drop tokens require the right platform, can only be used once and do not open a dialog', async t => {
  const f = await workspace(t);
  const file = await rkPackage(f.root);
  const [{ token, kind }] = await f.drop(file);
  assert.equal(kind, 'rk');
  assert.equal((await f.call('chooseFile', 'mtk', { dropToken: token })).ok, false);
  assert.equal((await f.call('chooseFile', kind, { dropToken: token })).filePath, file);
  assert.equal((await f.call('chooseFile', kind, { dropToken: token })).ok, false);
  assert.equal(f.dialogs.length, 0);
  assert.equal((await f.call('recentFiles')).items.length, 1);
});

test('recommendations require exact profile evidence and reject contradictory device hints and misleading names', async t => {
  const f = await workspace(t);
  await f.choose(await rkPackage(f.root));
  await f.choose(await mtkPackage(f.root));
  await f.choose(await rkPackage(f.root, 'IFPD3576_Pro_rk3576.img', 0x12345678));
  const list = async hints => (await f.call('recentFiles', hints)).items;
  const [board, ...others] = await list({ board: 'ifpd3576_pro', chip: 'RK3576' });
  assert.equal(board.match, 'board');
  assert.equal(board.fileName, 'upgrade.IMG');
  assert.ok(others.every(row => row.match === ''));
  for (const chip of ['rk3576', '0x33353736', 'mt8189']) {
    const [item] = await list({ chip });
    assert.equal(item.match, 'chip');
    assert.equal(item.board, chip === 'mt8189' ? 'IFPD-G520' : 'IFPD3576_Pro');
    const [model] = await list({ board: chip.toUpperCase() });
    assert.equal(model.match, 'chip');
    assert.equal(model.id, item.id);
  }
  for (const hints of [{ chip: 'rk' }, { board: 'rk3576_board' }, { board: 'IFPD-G520', chip: 'rk3576' },
    { board: 'RK3576', chip: 'MT8189' }, { board: 'unknown', chip: 'mt8189' }]) {
    assert.ok((await list(hints)).every(item => !item.match));
  }
  await mtkPackage(f.root, 'another_project');
  assert.ok((await list({ chip: 'mt8189' })).every(item => !item.match));
});

test('recent lookup checks the local history, reissues receipts and rechecks packages on each selection', async t => {
  const f = await workspace(t);
  const file = await mtkPackage(f.root), unknown = await rkPackage(f.root);
  const selected = await f.choose(file);
  const [entry] = (await f.call('recentFiles')).items;
  assert.equal(entry.id, recentFileId('mtk', file));
  for (const forged of [file, { filePath: file }, recentFileId('rk', unknown)]) {
    const result = await f.call('chooseRecent', forged);
    assert.equal(result.ok, false);
    assert.equal(result.firmwareId, undefined);
  }
  f.reopen();
  const again = await f.call('chooseRecent', entry.id);
  assert.ok(again.firmwareId && again.firmwareId !== selected.firmwareId);
  assert.equal(again.filePath, file);
  assert.equal((await f.call('recentFiles')).items.length, 1);
  await fs.unlink(path.join(f.root, 'da.bin'));
  const broken = await f.call('chooseRecent', entry.id);
  assert.equal(broken.code, 'missing-files');
  assert.equal(broken.firmwareId, undefined);
  const [changed] = (await f.call('recentFiles', { board: 'IFPD-G520' })).items;
  assert.equal(changed.available, false);
  assert.equal(changed.match, '');
  assert.equal((await f.call('direct:validate-file', 'mtk', { firmwareId: again.firmwareId })).cancelled, true);
  await fs.unlink(file);
  assert.equal((await f.call('chooseRecent', entry.id)).code, 'file-unavailable');
  assert.equal(f.dialogs.length, 1);
});

test('legacy paths migrate into a bounded MRU list; replaced frames and non-Windows hosts have no access', async t => {
  const f = await workspace(t);
  const legacy = await rkPackage(f.root);
  const pref = path.join(f.root, 'firmware-recent-file.rk.v1.json');
  await fs.writeFile(pref, JSON.stringify({ version: 1, filePath: legacy }));
  const [first] = (await f.call('recentFiles')).items;
  assert.equal(first.filePath, legacy);
  for (let index = 0; index < 6; index++) await f.choose(await rkPackage(f.root, index + '.img'));
  const items = (await f.call('recentFiles')).items;
  assert.equal(items.length, 6);
  assert.equal(items[0].fileName, '5.img');
  assert.equal((await f.call('chooseRecent', first.id)).ok, false);
  f.sender.mainFrame = {};
  for (const denied of [f, await workspace(t, { hostPlatform: 'linux' })]) {
    assert.equal((await denied.call('recentFiles')).ok, false);
    assert.equal((await denied.call('chooseRecent', items[0].id)).ok, false);
  }
});

test('the picker excludes a concurrent start and does not save a selection after a renderer change', async t => {
  let canStart, ready, finish;
  const entered = new Promise(resolve => { ready = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  const f = await workspace(t, {
    direct: { createFlow({ services }) {
      canStart = services.canStart;
      return { active: () => false };
    } },
    preflight: async () => { ready(); await pending; return { ok: true }; },
  });
  assert.equal(canStart(), true);
  const picking = f.choose(await rkPackage(f.root));
  await entered;
  assert.equal(canStart(), false);
  assert.equal((await f.call('chooseRecent', 'a'.repeat(64))).cancelled, true);
  f.sender.mainFrame = {};
  finish();
  assert.equal((await picking).cancelled, true);
  assert.equal(canStart(), true);
  assert.equal(await fs.stat(path.join(f.root, 'firmware-recent-file.rk.v1.json')).catch(error => error.code), 'ENOENT');
});

test('unsafe or oversized preferences cannot initiate file reads', async t => {
  let reads = 0;
  const f = await workspace(t, { preflight: async () => { reads++; return { ok: true }; } });
  const pref = path.join(f.root, 'firmware-recent-file.rk.v1.json');
  for (const filePath of ['//invalid/share/a.img', 'relative.img', path.join(f.root, 'NUL.img'),
    path.join(f.root, 'a:stream.img'), path.join(f.root, 'flash.xml')]) {
    await fs.writeFile(pref, JSON.stringify({ version: 1, filePath }));
    assert.deepEqual((await f.call('recentFiles')).items, []);
  }
  await fs.writeFile(pref, JSON.stringify({ version: 1, filePath: path.join(f.root, 'rk.img'), ignored: 'a'.repeat(33000) }));
  assert.equal((await f.call('restoreFile', 'rk')).empty, true);
  assert.equal(reads, 0);
});

test('clearing an unavailable selection never replaces it with another package, even after restart', async t => {
  const f = await workspace(t);
  const first = await rkPackage(f.root, 'older.img');
  const last = await rkPackage(f.root, 'last.img');
  await f.choose(first);
  await f.choose(last);
  await fs.rename(last, path.join(f.root, 'moved.img'));
  f.reopen();
  const invalid = await f.call('restoreFile', 'rk');
  assert.equal(invalid.code, 'file-unavailable');
  assert.equal(invalid.recentId, recentFileId('rk', last));
  assert.deepEqual(await f.call('clearInvalid', [invalid.recentId]), { ok: true, removed: [invalid.recentId] });
  f.reopen();
  assert.equal((await f.call('restoreFile', 'rk')).empty, true);
  const { items } = await f.call('recentFiles');
  assert.deepEqual(items.map(row => row.filePath), [first]);
  assert.ok((await f.call('chooseRecent', items[0].id)).firmwareId);
  f.reopen();
  assert.equal((await f.call('restoreFile', 'rk')).filePath, first);
});

test('batch cleanup is scoped to stored IDs, rechecks restored files and leaves firmware bytes alone', async t => {
  const f = await workspace(t);
  const valid = await rkPackage(f.root, 'keep.img');
  const broken = await rkPackage(f.root, 'broken.img');
  const manifest = await mtkPackage(f.root);
  const a = await f.choose(broken), b = await f.choose(manifest), c = await f.choose(valid);
  const original = await fs.readFile(manifest);
  await fs.unlink(path.join(f.root, 'da.bin'));
  await fs.writeFile(broken, 'not firmware');
  await fs.rename(valid, valid + '.old');
  assert.equal((await f.call('recentFiles')).items.filter(row => !row.available).length, 3);
  await fs.rename(valid + '.old', valid);
  for (const ids of [[broken], [null], ['x'], [], [a.recentId, broken], [a.recentId].concat(Array(12).fill(b.recentId))]) {
    assert.equal((await f.call('clearInvalid', ids)).ok, false);
  }
  const result = await f.call('clearInvalid', [a.recentId, b.recentId, c.recentId]);
  assert.deepEqual(new Set(result.removed), new Set([a.recentId, b.recentId]));
  assert.equal(await fs.readFile(broken, 'utf8'), 'not firmware');
  assert.deepEqual(await fs.readFile(manifest), original);
  assert.equal((await f.call('direct:validate-file','mtk',{firmwareId:b.firmwareId})).cancelled, true);
  assert.notEqual((await f.call('direct:validate-file','rk',{firmwareId:c.firmwareId})).cancelled, true);
  f.reopen();
  assert.equal((await f.call('restoreFile','mtk')).empty, true);
  assert.equal((await f.call('restoreFile','rk')).filePath, valid);
  assert.equal((await f.call('recentFiles')).items.length, 1);
});

test('clearing rechecks the owner frame and excludes pickers while a stale file is checked', async t => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const f = await workspace(t, { preflight: async () => { entered.resolve(); await resume.promise; return {ok:false}; } });
  const filePath = path.join(f.root, 'missing.img');
  const pref = path.join(f.root, 'firmware-recent-file.rk.v1.json');
  const previous = JSON.stringify({version:1, filePath});
  await fs.writeFile(pref,previous);
  const ids = [recentFileId('rk', filePath)];
  const pending = f.call('clearInvalid', ids);
  await entered.promise;
  assert.equal((await f.call('clearInvalid', ids)).cancelled, true);
  assert.equal((await f.choose(filePath)).cancelled, true);
  f.sender.mainFrame = {};
  resume.resolve();
  assert.equal((await pending).cancelled,true);
  assert.equal((await f.call('clearInvalid',ids)).code,'invalid-request');
  assert.equal(await fs.readFile(pref,'utf8'),previous);
});

test('clearing a valid recent row preserves the other selection and never deletes or loads firmware', async t => {
  let reads = 0;
  const f = await workspace(t, { preflight: async () => { reads++; return {ok:true}; } });
  const older = await rkPackage(f.root,'older.img'), live = await rkPackage(f.root,'active.img');
  const first = await f.choose(older), second = await f.choose(live);
  const original = await Promise.all([fs.readFile(older), fs.readFile(live)]);
  for (const id of [live, [second.recentId], { filePath: older }, 'a'.repeat(64)]) {
    assert.equal((await f.call('clearRecent',id)).ok,false);
  }
  assert.equal((await f.call('clearRecent',second.recentId,first.firmwareId)).ok,false);
  assert.deepEqual(await f.call('clearRecent',first.recentId),{ok:true,removed:[first.recentId]});
  assert.equal(reads,2);
  assert.notEqual((await f.call('direct:validate-file','rk',{firmwareId:second.firmwareId})).cancelled,true);
  f.reopen();
  const chosen = await f.call('restoreFile','rk');
  assert.equal(chosen.filePath,live);
  assert.deepEqual(await f.call('clearRecent',chosen.recentId,chosen.firmwareId),{ok:true,removed:[chosen.recentId]});
  assert.equal((await f.call('direct:validate-file','rk',{firmwareId:chosen.firmwareId})).cancelled,true);
  f.reopen();
  assert.equal((await f.call('restoreFile','rk')).empty,true);
  assert.deepEqual((await f.call('recentFiles')).items,[]);
  assert.deepEqual(await Promise.all([fs.readFile(older), fs.readFile(live)]),original);
});

test('clearing the current package never auto-selects an older one or touches MTK dependencies', async t => {
  const f = await workspace(t);
  const older = await rkPackage(f.root,'older.img'), live = await rkPackage(f.root);
  const mtk = await mtkPackage(f.root);
  const files = [older,live,mtk,...['da.bin','scatter.xml','boot.img'].map(name=>path.join(f.root,name))];
  const contents = () => Promise.all(files.map(file=>fs.readFile(file)));
  const before = await contents();
  await f.choose(older);
  const current = await f.choose(live);
  const xml = await f.choose(mtk);
  assert.equal((await f.call('clearRecent',current.recentId,current.firmwareId)).ok,true);
  assert.equal((await f.call('restoreFile','rk')).empty,true);
  assert.deepEqual((await f.call('recentFiles')).items.map(x=>x.filePath).sort(),[older,mtk].sort());
  assert.equal((await f.call('clearRecent',xml.recentId,xml.firmwareId)).ok,true);
  f.reopen();
  assert.equal((await f.call('restoreFile','rk')).empty,true);
  assert.equal((await f.call('restoreFile','mtk')).empty,true);
  assert.deepEqual((await f.call('recentFiles')).items.map(x=>x.filePath),[older]);
  assert.deepEqual(await contents(),before);
  assert.ok((await f.choose(mtk)).firmwareId);
});

test('only the live window may clear a valid selection, and not during flashing',async t=>{
  let active=false;
  const f=await workspace(t,{direct:{createFlow:()=>({active:()=>active})}});
  const chosen=await f.choose(await rkPackage(f.root));
  active=true;
  assert.equal((await f.call('clearRecent',chosen.recentId)).cancelled,true);
  active=false;
  const main=f.sender.mainFrame;
  f.sender.mainFrame={};
  assert.equal((await f.call('clearRecent',chosen.recentId)).code,'invalid-request');
  f.sender.mainFrame=main;
  assert.equal((await f.call('recentFiles')).items.length,1);
});

test('one click clears recent metadata across platforms but preserves both receipts, files and flash history', async t => {
  let reads = 0;
  const f = await workspace(t, {preflight:async () => { reads++; return {ok:true}; }});
  const paths = [];
  for (let i=0; i<5; i++) paths.push(await rkPackage(f.root, 'build-'+i+'.img'));
  paths.push(await mtkPackage(f.root));
  const chosen = [];
  for (const file of paths) chosen.push(await f.choose(file));
  const history = path.join(f.root, 'firmware-history.v1.json');
  await fs.writeFile(history, '{"version":1,"items":[]}');
  const retained = [...paths, history, ...['da.bin','boot.img','scatter.xml'].map(name=>path.join(f.root,name))];
  const contents = () => Promise.all(retained.map(file=>fs.readFile(file)));
  const before = await contents();
  assert.equal((await f.call('clearAllRecent')).ok,true);
  assert.equal(reads,paths.length, 'no file preflight on bulk clear');
  assert.deepEqual((await f.call('recentFiles')).items,[]);
  assert.deepEqual(await contents(),before);
  for (const current of chosen.slice(-2)) {
    const {platform,firmwareId,recentId} = current;
    assert.equal((await f.call('chooseRecent',recentId)).ok,false);
    assert.notEqual((await f.call('direct:validate-file',platform,{firmwareId})).cancelled,true);
  }
  const rk = chosen.at(-2);
  assert.equal((await f.call('clearRecent',rk.recentId,rk.firmwareId)).ok,true);
  f.reopen();
  for (const platform of ['rk','mtk']) assert.equal((await f.call('restoreFile',platform)).empty,true);
  assert.deepEqual((await f.call('recentFiles')).items,[]);
  assert.equal((await f.call('clearAllRecent')).ok,true);
  assert.ok((await f.choose(paths[0])).firmwareId);
  assert.deepEqual((await f.call('recentFiles')).items.map(item=>item.filePath),[paths[0]]);
});

test('bulk clear rejects paths, background callers and active flashes, then forgets inaccessible legacy entries',async t=>{
  let active=false;
  const f=await workspace(t,{direct:{createFlow:()=>({active:()=>active})}});
  const pref=path.join(f.root,'firmware-recent-file.rk.v1.json');
  const legacy=JSON.stringify({version:1,filePath:path.join(f.root,'missing.img')});
  await fs.writeFile(pref,legacy);
  assert.equal((await f.call('clearAllRecent',pref)).code,'invalid-request');
  active=true;
  assert.equal((await f.call('clearAllRecent')).cancelled,true);
  active=false;
  const main=f.sender.mainFrame;
  f.sender.mainFrame={};
  assert.equal((await f.call('clearAllRecent')).code,'invalid-request');
  f.sender.mainFrame=main;
  assert.equal(await fs.readFile(pref,'utf8'),legacy);
  assert.equal((await f.call('clearAllRecent')).ok,true);
  f.reopen();
  assert.equal((await f.call('restoreFile','rk')).empty,true);
});
