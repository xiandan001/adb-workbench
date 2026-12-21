'use strict';
const { randomUUID } = require('node:crypto');
const { join, basename, extname, isAbsolute } = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { tr } = require('./localization.cjs');
const { resolveDeviceRef } = require('./device-registry.cjs');
const { runAdb } = require('./adb-runtime.cjs');
const { script, decodeProbe, harmonySnapshot, readFrame, publicLayout } = require('./device-studio-probe.cjs');
const { validateAction, execute } = require('./device-studio-actions.cjs');
const { canUseMembershipFeature } = require('./membership-entitlements.cjs');

const fail = code => { throw Object.assign(new Error(code), { code }); };
const changed = () => fail('CHANGED');

function createStudio({ resolve = resolveDeviceRef, adb = runAdb, capture = readFrame, harmony = harmonySnapshot, membership, packageDetail,
  approve, choose, launch, install, executeHarmony, assertDistinct = () => {}, now = Date.now }) {
  const samples = new Map(), active = new Set(), locks = new Set();
  function bind(binding) {
    if (!binding || typeof binding.id !== 'string' || !binding.id || binding.id.length > 256 ||
      !Number.isSafeInteger(binding.generation) || binding.generation < 0) changed();
    try {
      const ref = resolve(binding.id, { deviceRef: binding, requireBinding: true });
      if (ref.transport === 'adb' && (!binding.transportId || !binding.serverSession)) changed();
      return ref;
    }
    catch { return changed(); }
  }
  const frame = ref => capture(ref, adb);
  async function read(request, type) {
    const ref = bind(request?.binding);
    const key = type + ':' + ref.id;
    if (active.has(key) || locks.has(ref.id) || active.size >= 8) fail('BUSY');
    active.add(key);
    try {
      if (type === 'frame') {
        const result = await frame(ref);
        if (request.layout && ref.transport === 'adb') {
          const ui = await adb(['-s', ref.id, 'exec-out', 'uiautomator', 'dump', '/dev/tty'],
            { deviceRef: ref, timeoutMs: 7000, maxBuffer: 2 * 1024 * 1024 });
          if (ui.ok) result.layout = publicLayout(ui.stdout, result.width, result.height);
        }
        bind(ref);
        return { ok: true, ...result };
      }
      if (request.application !== undefined) {
        const name = validateAction({ type: 'launch', packageName: request.application }).packageName;
        const options = { deviceRef: ref, timeoutMs: 7000, maxBuffer: 1024 * 1024 };
        const detail = await packageDetail(ref.id, name, options);
        const app = { version: detail.versionName || detail.versionCode || '',
          permissions: (detail.permissions || []).map(p => p.name).filter(Boolean).slice(0, 300) };
        if (ref.transport === 'adb') {
          const output = await adb(['-s', ref.id, 'shell', 'pidof ' + name + '; echo; dumpsys meminfo ' + name +
            ' | grep TOTAL; dumpsys activity activities | grep -m 1 mResumedActivity'], options);
          const text = output.stdout || '';
          app.pids = (text.split(/\r?\n/)[0].match(/\b\d+\b/g) || []).slice(0, 10);
          app.memoryKiB = Number(/TOTAL PSS:\s*(\d+)/.exec(text)?.[1]) || null;
          app.foreground = text.split(/\r?\n/).find(line => line.includes('mResumedActivity') && line.includes(name + '/'))?.trim().slice(0, 220);
        }
        bind(ref);
        return { ok: true, ...app };
      }
      const detailed = request.detailed === true;
      let data;
      if (ref.transport === 'hdc') data = await harmony(ref, detailed);
      else {
        const result = await adb(['-s', ref.id, 'shell', script(detailed)],
          { deviceRef: ref, timeoutMs: detailed ? 12000 : 4000, maxBuffer: 2 * 1024 * 1024 });
        if (!result.ok) fail('UNAVAILABLE');
        const last = samples.get(ref.id);
        data = decodeProbe(result.stdout, detailed, last?.generation === ref.generation && now() - last.at < 90000 ? last.ticks : null);
        bind(ref);
        if (!data.ticks && !data.info?.model && !data.metrics.ramMiB) fail('UNAVAILABLE');
        samples.set(ref.id, { generation: ref.generation, ticks: data.ticks, at: now() });
        if (samples.size > 100) samples.delete(samples.keys().next().value);
        delete data.ticks;
      }
      bind(ref);
      return { ok: true, at: now(), platform: ref.platform, ...data };
    } finally { active.delete(key); }
  }

  async function apply(request, isCurrent) {
    const targets = request?.targets;
    if (!Array.isArray(targets) || !targets.length || targets.length > 16) fail('INPUT');
    const refs = targets.map(bind);
    if (new Set(refs.map(ref => ref.id)).size !== refs.length) fail('INPUT');
    if (refs.some(ref => locks.has(ref.id))) fail('BUSY');
    const action = validateAction(request.action);
    const hdc=refs.some(ref => ref.transport !== 'adb');
    if (hdc && (['environment', 'control', 'push'].includes(action.type) ||
      action.type==='install' && (!request.packages||refs.some(ref=>ref.transport!=='hdc')))) fail('UNSUPPORTED');
    if (hdc && action.type==='install')action.label=tr('安装应用');
    const assertTargets = () => { if (!isCurrent()) changed(); refs.forEach(bind); if (refs.length > 1) assertDistinct(refs); };
    const entitled = async () => {
      if (refs.length > 1 && !canUseMembershipFeature(await membership(), 'devices')) fail('MEMBERSHIP');
      assertTargets();
    };
    refs.forEach(ref => locks.add(ref.id));
    try {
      await entitled();
      if (action.type === 'install' || action.type === 'push') {
        let sources = action.type === 'install' && request.packages;
        if (!sources) {
          const path = await choose(action.type);
          if (!path) return { ok: false, cancelled: true };
          sources = [{ path }];
        }
        if (!Array.isArray(sources) || !sources.length || sources.length > 32) fail('INPUT');
        const files = new Set();
        action.files = [];
        for (const { path, size, modified } of sources) {
          if (typeof path !== 'string' || !isAbsolute(path) || /[\0-\x1f\u202a-\u202e\u2066-\u2069]/.test(path) ||
            action.type === 'install' && !(hdc?['.hap','.hsp']:['.apk']).includes(extname(path).toLowerCase())) fail('INPUT');
          const stat = await fs.lstat(path);
          if (!stat.isFile() || stat.isSymbolicLink() || size !== undefined && size !== stat.size ||
            modified !== undefined && Math.abs(stat.mtimeMs-modified)>2) fail('INPUT');
          const id = stat.dev + ':' + stat.ino;
          if (files.has(id)) fail('INPUT');
          files.add(id);
          action.files.push({ path, async verify() {
            const next = await fs.lstat(path);
            if (!next.isFile() || stat.ino!==next.ino || stat.dev!==next.dev || next.mtimeMs!==stat.mtimeMs || next.size!==stat.size) changed();
          } });
        }
        action.file = action.files[0].path;
        action.remote = '/sdcard/Download/' + randomUUID().slice(0, 8) + '-' + basename(action.file).replace(/[^\w.-]/g, '_').slice(-80);
        action.description = action.files.map(entry=>entry.path).join('\n') + (action.type === 'push' ? '\n→ ' + action.remote : '');
      }
      assertTargets();
      if (!await approve(refs, action)) return { ok: false, cancelled: true };
      await entitled();
      const results = new Array(refs.length), pending = refs.entries();
      // Small fan-out and no retries. An accepted write never moves to a
      // replacement transport, even if the serial/IP is reused mid-batch.
      async function lane() {
        for (const [index, ref] of pending) {
          const assertCurrent = () => { if (!isCurrent()) changed(); bind(ref); };
          try {
            const response = await execute(ref, action, { runAdb: adb, assertCurrent, frame, launch, install, executeHarmony });
            assertCurrent();
            results[index] = { id: ref.id, ok: response?.ok !== false, applied: response?.applied, code: response?.code };
          } catch (error) {
            results[index] = { id: ref.id, ok: false, code: error.code === 'CHANGED' ? 'CHANGED' : 'UNVERIFIED' };
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(refs.length, 3) }, lane));
      return { ok: true, results, ...(action.type === 'push' && { remote: action.remote }) };
    } finally { refs.forEach(ref => locks.delete(ref.id)); }
  }
  async function debug(request, current) {
    const ref=bind(request?.binding);
    if(ref.transport!=='adb')fail('UNSUPPORTED');
    if(locks.has(ref.id))fail('BUSY');
    locks.add(ref.id);
    try {
      if(!canUseMembershipFeature(await membership(),'packages'))fail('MEMBERSHIP');
      const guard=()=>{if(!current())changed();bind(ref);};
      guard();
      return await require('./device-apk-debug.cjs').inspectDebug(request,{ref,adb,guard,approve});
    } finally {locks.delete(ref.id);}
  }
  return { read, apply, debug };
}

function register(ipc, { getOwner, appRoot, isDev }) {
  const page = pathToFileURL(join(appRoot, 'dist/index.html')).href;
  const video = require('./device-studio-video.cjs').createVideoSessions();
  require('electron').app.once('will-quit',video.cleanup);
  const api = createStudio({
    membership: () => require('./vip.cjs').getStatusAsync(),
    packageDetail: (...args) => require('./package-manager.cjs').getPackageDetail(...args),
    launch: (...args) => require('./package-manager.cjs').launchPackage(...args),
    install: async (id, file, opts) => {
      if(opts.deviceRef.transport==='hdc')return require('./harmony-apps.cjs').installPackage(id,file,opts);
      try {
        const output = await runAdb(['-s',id,'install','-r',file],opts);
        return { ok:output.ok && /^Success\s*$/m.test(output.stdout) };
      } finally { require('./package-inventory.cjs').inventory.invalidate(id); }
    },
    assertDistinct: refs => {
      const rows = require('./device-channel-link.cjs').channelProbe().project(refs);
      for (const field of ['assetKey','boot']) {
        const ids = rows.map(r=>r.proof?.[field]).filter(Boolean);
        if (ids.length !== new Set(ids).size) fail('INPUT');
      }
    },
    executeHarmony: (...args) => require('./harmony-task-ui.cjs').performHarmonyInput(...args),
    choose: async type => {
      const result = await require('electron').dialog.showOpenDialog(getOwner(), {
        properties: ['openFile'], ...(type === 'install' && { filters: [{ name: 'APK', extensions: ['apk'] }] }),
      });
      return !result.canceled && result.filePaths[0];
    },
    approve: async (refs, action) => {
      const result = await require('./app-message-dialog.cjs').ask({ type: 'warning',
        title: tr('核对设备操作'), message: tr('{0} · {1} 台设备', { 0: action.label, 1: refs.length }),
        detail: [action.description, ...refs.map(ref => [ref.model,ref.id].filter(Boolean).join(' · '))].filter(Boolean).join('\n'),
        buttons: [tr('取消'), tr('确认执行')], defaultId: 0, cancelId: 0 });
      return result.response === 1;
    },
  });
  for (const action of ['probe', 'frame', 'apply', 'video', 'archive', 'ocr', 'debug']) {
    ipc.handle('device-studio:' + action, async (event, request) => {
      const { sender, senderFrame } = event;
      const authorized = () => {
        const owner = getOwner();
        if (!owner || owner.isDestroyed() || owner.webContents !== sender || sender.isDestroyed() || !senderFrame ||
          senderFrame !== sender.mainFrame) return false;
        const url = senderFrame.url.split('#')[0];
        return url === page || isDev && url === 'http://localhost:5173/';
      };
      try {
        if (!authorized()) return { ok: false, code: 'OWNER' };
        const resources=require('./workbench-resources.cjs');
        const result = ['archive','ocr'].includes(action) ? await resources.schedule('report',
          signal=>authorized()?require('./device-local-preview.cjs').preview(action,request,signal):fail('OWNER'),
          {source:'preview',interruptible:true,allowCancel:true})
          : action === 'debug' ? await api.debug(request,authorized)
          : action === 'video' ? await video.handle(senderFrame, authorized, request)
          : action === 'apply' ? await api.apply(request, authorized)
          : await resources.schedule(action==='probe'&&!request?.detailed?'live':'interactive',
            ()=>authorized()?api.read(request,action):fail('OWNER'),{source:'device'});
        return authorized() ? result : { ok: false, code: 'OWNER' };
      } catch (err) { return { ok: false, code: err.code || 'UNAVAILABLE' }; }
    });
  }
}
module.exports = { createStudio, register };
