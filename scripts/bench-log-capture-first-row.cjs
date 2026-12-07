// Run with Electron: electron scripts/bench-log-capture-first-row.cjs <app.asar|dist> [trials] [--expect-current] [--backlog] [--single-chunk]
// Real capture/parser/batching/IPC/renderer/Worker. Only synthetic stdout; no ADB, AI or archive.
const { app, BrowserWindow, ipcMain, ipcRenderer, contextBridge } = require('electron');
if (process.type === 'renderer') installBridge();
else main().catch(error => { console.error(error); app.exit(1); });

function installBridge() {
  const invoke = channel => (...args) => ipcRenderer.invoke(channel, ...args);
  const listen = channel => callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.off(channel, listener);
  };
  contextBridge.exposeInMainWorld('electronAPI', {
    initialLanguage: 'zh-CN', loadCustomThemes: async () => [], logAnalyzerGetContext: async () => null,
    adbListDevices: async () => [{ id: 'fixture-log', model: 'Synthetic USB device', status: 'device' }],
    vipGetStatus: async () => ({ activated: true, scope: 'vip' }), logDocumentState: async () => ({ ok: true }),
    mcpGetInfo: async () => ({ running: false }), autoDiagnoseStatus: async () => ({ ok: true, enabled: false }),
    adbStartLog: invoke('adb:startLog'), adbStopLog: invoke('adb:stopLog'), logGetState: invoke('log:getState'),
    onLogReset: listen('log:reset'), onLogAppendBatch: listen('log:appendBatch'), onLogCaptureState: listen('log:capture-state'),
    onLogArchiveState: listen('log:archive-state'),
  });
  contextBridge.exposeInMainWorld('bench', { input: invoke('bench:input'), cpu: invoke('bench:cpu') });
}

function capture(root, window, backlog) {
  const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
  const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
  const assert = require('node:assert/strict');
  const filename = path.join(root, 'electron/lib/log-analyzer.cjs');
  const unit = new Module(filename); unit.filename = filename;
  const local = Module.createRequire(filename);
  let child, starts = 0, stops = 0, postStartCopies = 0, postStartRows = 0;
  let lastSent = 0, firstWriteMs = 0, finishedWriteMs = 0, chunksWritten = 0;
  const chunkSize = process.argv.includes('--single-chunk') ? Infinity : 64 * 1024;
  // Build the identical byte stream before the click. Simulate immediately readable stdout,
  // delivering one real pipe-sized chunk per event-loop turn (no inter-chunk delay).
  const spool = backlog && Buffer.from(Array.from({ length: 80000 }, (_, i) =>
    '12-07 12:00:00.000 1234 1234 I Bench: backlog-row-' + String(i).padStart(5, '0') +
    (i % 10 === 0 ? '-needle' : '-context') + '\n').join(''));
  function pump() {
    if (!firstWriteMs) firstWriteMs = Date.now();
    const end = Math.min(lastSent + chunkSize, spool.length);
    const flow = child.stdout.write(spool.subarray(lastSent, end));
    chunksWritten++; lastSent = end;
    if (end === spool.length) finishedWriteMs = Date.now();
    else if (flow) setImmediate(pump);
    else child.stdout.once('drain', () => setImmediate(pump));
  }
  const blocked = () => { throw Error('Unexpected fixture operation'); };
  const overrides = {
    electron: { app: { getPath: blocked }, dialog: {} },
    './log-window-close.cjs': { isQuitting: () => false }, './log-sessions.cjs': { register() {} },
    './auto-diagnose.cjs': { autoDiagnoseOnLine() {}, resetAutoDiagnoseLastFire() {} },
    './harmony-log.cjs': { buildHiLogArgs: blocked, spawnHiLog: blocked, clearHiLog: blocked },
    './app-context.cjs': { isDev: false, getLogAnalyzerWindow: () => window, getMainWindow: () => null,
      broadcastToAllWindows: (channel, data) => window.webContents.send(channel, data) },
    './adb-runtime.cjs': {
      runAdb: async argv => { assert.equal(argv[0], '-s'); assert.equal(argv[1], 'fixture-log'); assert.equal(argv[2], 'shell');
        assert.match(argv[3], /^ps /); return { ok: true, stdout: '1234 fixture.app\n' }; },
      spawnAdb(argv) {
        assert.deepEqual(argv.slice(0, 3), ['-s','fixture-log','logcat']); assert.ok(!argv.includes('-c'));
        starts++; child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.kill = () => { stops++; };
        if (backlog) setImmediate(pump);
        return child;
      },
    },
  };
  unit.require = name => Object.hasOwn(overrides, name) ? overrides[name] : local(name);
  unit._compile(fs.readFileSync(filename, 'utf8'), filename);
  const handlers = new Map();
  unit.exports.register({ handle: (channel, cb) => handlers.set(channel, cb) });
  const routes = ['adb:startLog', 'adb:stopLog', 'log:getState', 'bench:input', 'bench:cpu'];
  const emit = (kind, count) => {
    assert.equal(starts, 1);
    const t = Date.now();
    const row = (message, level = 'I') => '12-07 12:00:00.000 1234 1234 ' + level + ' Bench: ' + message + '\n';
    if (kind === 'first') child.stdout.write(row('bench-first-record'));
    else if (kind === 'burst' && count === 12000) {
      for (let i=0; i<count; i+=100) {
        let lines = ''; for (let j=i;j<i+100;j++) lines += j % 6 === 1 ? row('bench-repeated-error', 'E') : row((j % 10 === 0 ? 'bench-match-' : 'bench-other-') + j);
        child.stdout.write(lines);
      }
    } else if (kind === 'paused') child.stdout.write(row('bench-match-paused-row'));
    else throw Error('Unsupported fixture input');
    return t;
  };
  for (const channel of routes) ipcMain.handle(channel, async (event, ...args) => {
    assert.equal(event.sender, window.webContents);
    if (channel === 'bench:input') return emit(...args);
    if (channel === 'bench:cpu') {
      const metric = app.getAppMetrics().find(item => item.pid === window.webContents.getOSProcessId());
      const cpu = process.cpuUsage();
      return { mainMs: (cpu.system + cpu.user) / 1000, rendererMs: metric?.cpu?.cumulativeCPUUsage * 1000 };
    }
    if (channel === 'adb:startLog') assert.notEqual(args[0]?.archive?.enabled, true);
    const result = await handlers.get(channel)(event,...args);
    if (channel === 'log:getState' && starts && Array.isArray(result.entries)) { postStartCopies++; postStartRows += result.entries.length; }
    return result;
  });
  return { reset() { for (const route of routes) ipcMain.removeHandler(route); },
    stats: () => ({ starts, stops, postStartCopies, postStartRows, ...(backlog ? { firstWriteMs, finishedWriteMs, chunksWritten, bytesSent: lastSent } : {}) }) };
}

async function scenario(backlog) {
  const norm = text => String(text).replace(/\s+/g,' ').trim();
  const button = label => [...document.querySelectorAll('button')].find(b => b.getClientRects().length && norm(b.textContent) === label);
  const section = () => document.querySelector('section[aria-label="日志显示信息"]');
  const rows = () => document.querySelector('.log-workbench-rows');
  const stats = () => norm(section()?.textContent || '').replace(/[,，]/g,'');
  const counts = (total, visible) => stats().includes('已加载 ' + total + ' 条 · 当前显示 ' + visible + ' 条');
  const wait = async (fn, note) => {
    const until = performance.now() + (backlog ? 60000 : 22000);
    while (performance.now() < until) { const v = fn(); if (v) return v; await new Promise(r=>setTimeout(r,8)); }
    throw Error(note + ': ' + stats() + ' / ' + norm(document.body.innerText).slice(0,420));
  };
  const click = async s => (await wait(()=>{const b=button(s); return b && !b.disabled && b;},s)).click();
  const select = await wait(()=>document.querySelector('button[aria-label="采集设备"]'),'device selector');
  select.click();
  (await wait(()=>[...document.querySelectorAll('[role="option"]')].find(el=>el.textContent.includes('fixture-log')), 'device option')).click();
  const startButton = await wait(()=>{ const b=button('开始抓取'); return b&&!b.disabled&&b; }, 'start');
  if (backlog) {
    let first, full, reachedLatest = false, frames = 0;
    const countsAtPaint = [];
    const clickAt = Date.now();
    startButton.click();
    await new Promise((resolve, reject) => {
      function paint() {
        try {
          const t = Date.now(), table = rows(), box = table?.getBoundingClientRect();
          const labels = /已加载 (\d+) 条 · 当前显示 (\d+) 条/.exec(stats());
          const onscreen = [];
          if (box) for (const row of table.querySelectorAll('[data-log-id]')) {
            const rect = row.getBoundingClientRect(), match = /backlog-row-(\d{5})/.exec(row.textContent);
            if (match && rect.height && rect.top < box.bottom && rect.bottom > box.top) onscreen.push(Number(match[1]));
          }
          frames++;
          if (onscreen.length && labels) {
            const loaded = Number(labels[1]), shown = Number(labels[2]), timeMs = t-clickAt;
            const mark = { timeMs, loaded, shown, firstVisible:onscreen[0], lastVisible:onscreen.at(-1) };
            first ??= mark;
            if (!countsAtPaint.length || countsAtPaint.at(-1).shown !== shown || countsAtPaint.at(-1).loaded !== loaded) countsAtPaint.push(mark);
            if (loaded === 50000 && shown === 50000) {
              full ??= mark;
              if (onscreen.includes(79999)) { reachedLatest = true; resolve(); return; }
            }
          }
          if (t-clickAt > 45000) return reject(Error('No final visible row after backlog: ' + JSON.stringify({first,full,countsAtPaint,stats:stats(),rendered:table?.textContent.slice(-240)})));
          requestAnimationFrame(paint);
        } catch (error) { reject(error); }
      }
      requestAnimationFrame(paint);
    });
    const scope = await wait(()=>document.querySelector('input[aria-label="包含文本"]'),'filter');
    const setQuery = value => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(scope,value);
      scope.dispatchEvent(new Event('input',{bubbles:true}));
    };
    setQuery('-needle');
    await wait(()=>counts(50000,5000),'retained 5000 matching rows');
    await click('停止抓取'); await wait(()=>button('开始抓取') && counts(50000,5000),'stopped and filtered');
    setQuery('backlog-row-29999');
    await wait(()=>counts(50000,0),'evicted row leaked into final window');
    setQuery('backlog-row-30000');
    await wait(()=>counts(50000,1) && rows()?.innerText.includes('backlog-row-30000-needle'),'first retained row was lost');
    setQuery('-needle');
    await wait(()=>counts(50000,5000),'final filtered window');
    return {backlog:true, visibility:document.visibilityState, clickAt, first, full, countsAtPaint, distinctPaintedSizes: [...new Set(countsAtPaint.map(m=>m.shown))],
      frames, reachedLatest, oldestRetained:30000, filteredAtStop:5000};
  }
  const clickAt = Date.now(); startButton.click();
  await wait(()=>button('停止抓取'), 'starting capture');
  const empty = document.querySelector('[data-log-empty]');
  const runningEmpty = empty?.getAttribute('data-log-empty') || 'legacy';
  const dataAt = await window.bench.input('first');
  await wait(()=>rows()?.innerText.includes('bench-first-record'), 'first log');
  const shown = Date.now();
  const beforeBurst = await window.bench.cpu(), burstAt = await window.bench.input('burst',12000);
  await wait(()=>counts(12001,12001), 'initial steady count');
  const burstMs = Date.now()-burstAt, afterBurst = await window.bench.cpu();
  const issues = await wait(()=>document.querySelector('button[data-log-panel-trigger="issues"]'),'issues trigger');
  issues.click();
  await wait(()=>document.querySelector('section[aria-label="本地问题收件箱"] article')?.textContent.includes('×2000'),'exact issue count');
  issues.click();
  const input = await wait(()=>document.querySelector('input[aria-label="包含文本"]'),'search input');
  const searchAt = Date.now();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'bench-match-');
  input.dispatchEvent(new Event('input',{bubbles:true}));
  await wait(()=>counts(12001,1200),'exact filtered count');
  const filterMs = Date.now()-searchAt;
  await click('暂停查看'); await window.bench.input('paused');
  const resume = await wait(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('回到最新')), 'paused pending count');
  if (rows().innerText.includes('bench-match-paused-row')) throw Error('Pause did not freeze the view');
  resume.click();
  await wait(()=>counts(12002,1201),'resume');
  await click('停止抓取'); await wait(()=>button('开始抓取')&&counts(12002,1201),'stop retains rows');
  return { runningEmpty, clickToFirstDomMs:shown-clickAt, inputToFirstDomMs:shown-dataAt, burstMs, filterMs,
    burstMainCpuMs: Math.round(afterBurst.mainMs - beforeBurst.mainMs), burstRendererCpuMs: Math.round(afterBurst.rendererMs - beforeBurst.rendererMs),
    repeatedIssueCount:2000, shownAfterFilter:1200, shownAfterResume:1201 };
}

async function main() {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
  if (!process.argv[2]) throw Error('Pass an app.asar or dist path');
  const target = path.resolve(process.argv[2]), packed = target.endsWith('.asar');
  const html = path.join(target,...(packed?['dist']:[]),'log-analyzer.html');
  await fs.access(html);
  const trials = Number(process.argv[3] || 3); assert.ok(Number.isInteger(trials) && trials>0 && trials<=10);
  const backlog = process.argv.includes('--backlog');
  const tempRoot = await fs.realpath(os.tmpdir()), temporary = await fs.mkdtemp(path.join(tempRoot,'veylo-log-first-row-'));
  app.setPath('userData',temporary); app.on('window-all-closed',()=>{});
  await app.whenReady();
  try {
    for (let i=0;i<trials;i++) {
      const win = new BrowserWindow({show:false,width:1400,height:860,webPreferences:{partition:'fixture-'+i,offscreen:true,
        sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,preload:__filename}});
      let outside = 0;
      win.webContents.session.webRequest.onBeforeRequest({ urls:['http://*/*','https://*/*','ws://*/*','wss://*/*'] }, (_event, reply)=>{outside++;reply({cancel:true});});
      const fixture = capture(packed ? target : path.resolve(__dirname,'..'),win,backlog);
      try {
        await win.loadFile(html);
        const result=await win.webContents.executeJavaScript('('+scenario+')('+backlog+')');
        assert.equal(outside,0); const info=fixture.stats(); assert.equal(info.starts,1);assert.equal(info.stops,1);
        console.log(JSON.stringify({trial:i+1,...result,...info,networkRequests:outside}));
        if (process.argv.includes('--expect-current')) {
          if (backlog) {
            assert.ok(result.first.shown > 0 && result.first.shown < 50000 && result.distinctPaintedSizes.length > 1,
              'The first frame containing visible log rows already jumped to the window limit');
          } else assert.equal(result.runningEmpty, 'waiting');
          assert.equal(info.postStartCopies, 0, 'capture startup requested a full log snapshot');
        }
      } finally { fixture.reset(); win.destroy(); }
    }
  } finally {
    assert.equal(path.dirname(temporary),tempRoot); assert.ok(path.basename(temporary).startsWith('veylo-log-first-row-'));
    await fs.rm(temporary,{recursive:true,force:true}).catch(error=>{if(!['EBUSY','EPERM'].includes(error.code)) throw error;});
  }
  app.exit(0);
}
