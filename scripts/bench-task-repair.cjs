// Run using Electron with an existing Vite production output path (or app.asar).
// The isolated, offscreen renderer uses only fixed fixtures; no device or backend commands.
const { app, BrowserWindow, contextBridge } = require('electron');
const values = [0, 1, 50, 99, 100];
const caseHex = n => `FE09584248434D440303${n.toString(16).toUpperCase().padStart(2, '0')}CF`;
const action = n => ({ id: 'lango-042', hex: caseHex(n) });
const station = { id: 'qa-station', name: 'QA Station', revision: 1, deviceId: '', serial: null, ip: null };
const script = { id: 'fixture-rows', name: 'QA volume cases', mode: 'stress', loop: { count: 2, intervalMs: 1000 },
  steps: [{ id: 'volume', label: 'QA set/read', type: 'rs232Query', rs232CommandId: 'lango-042', rs232Command: action(0),
    rs232Readback: { queryId: 'lango-043', format: 'byte', rows: values.map(n => ({ action: action(n), expected: String(n) })) } }] };
if (process.type === 'renderer') {
  localStorage.setItem('lastAppVersion', '5.0.12'); localStorage.setItem('autoUpdateEnabled', 'false');
  localStorage.setItem('adb-workbench.ui-motion.v1', JSON.stringify({ version: 1, reducedMotion: true, startupAnimation: false }));
  const checks = []; let runs = 0, session = 'serial-before';
  const connection = () => ({ status: 'connected', path: 'COM_QA', baudRate: 115200, sessionId: session, active: true, busy: false });
  const noop = async () => ({ success: true, ok: true });
  contextBridge.exposeInMainWorld('repairFixture', { stats: () => ({ checks, runs }), repair: () => { session = 'serial-after'; } });
  contextBridge.exposeInMainWorld('electronAPI', {
    initialLanguage: 'zh-CN', getVersion: async () => '5.0.12', checkChangelog: async () => ({ needsShow: false }), getDevices: async () => [],
    loadAllSettings: async () => ({ success: true, data: { settings: { taskCenterOnboarding: { status: 'completed' } } } }), loadConnectionHistory: async () => [], loadTerminalHistory: async () => [],
    testStationsList: async () => ({ ok: true, items: [station] }), taskState: async () => ({ ok: true, activeTasks: [], history: [] }), taskScriptsList: async () => ({ ok: true, scripts: [script] }),
    taskRs232Connection: async () => ({ ok: true, connection: connection() }), serialListPorts: async () => ({ success: true, ports: [{ path: 'COM_QA' }] }),
    serialSnapshot: async () => ({ success: true, snapshot: {} }), serialSubscribe: async () => ({ success: true, snapshots: {} }),
    taskPreflight: async args => {
      checks.push({ station: args.stationId, session: args.serialSessionId, task: args.script.id, targets: args.deviceIds });
      return { ok: true, preflight: { ok: true, issues: [], checked: { files: 0, devices: 0 }, fingerprint: (session === 'serial-before' ? 'a' : 'b').repeat(64),
        rs232ReviewId: `ticket-${checks.length}`, rs232Commands: values.map((n, index) => ({ stepIndex: 0, caseNumber: index + 1, stepId: `volume:case:${index+1}:write`, commandId: 'lango-042', readbackId: 'lango-043',
          requiresConfirmation: true, attempts: 2, hex: caseHex(n), expected: String(n), format: 'byte' })) } };
    },
    taskRun: async () => { runs++; return { ok: false }; },
    ...Object.fromEntries(['saveCustomThemes', 'saveScreenshotPath','saveScreenRecordPath','saveInspectionPath','savePerformancePath','saveTaskCenterPath','saveQualityCenterPath','savePushRemotePathHistory','configureAutoUpdates'].map(key=>[key, noop]))
  });
} else run().catch(error => { console.error(error.message); app.exit(1); });

async function run() {
  const path = require('node:path'), fs = require('node:fs/promises'), os = require('node:os');
  const root = path.resolve(process.argv[2]), base = await fs.realpath(os.tmpdir()), tmp = await fs.mkdtemp(path.join(base, 'awb-review-bench-'));
  if (path.dirname(tmp) !== base) throw Error('Invalid fixture root');
  app.on('window-all-closed', () => {}); app.setPath('userData', tmp); await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, preload: __filename, backgroundThrottling: false, partition: 'qa-task-repair' } });
  let network = 0;
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*','https://*/*','ws://*/*','wss://*/*'] }, (_req, reply) => { network++; reply({ cancel: true }); });
  try {
    await win.loadFile(path.join(root, ...(root.endsWith('.asar') ? ['dist'] : []), 'index.html'));
    const metrics = await win.webContents.executeJavaScript(`(${scenario})()`);
    if (network) throw Error('Unexpected external network call');
    console.log(JSON.stringify({ ...metrics, network }));
  } finally {
    win.destroy(); await fs.rm(tmp,{ recursive:true,force:true }).catch(error=>{if (!['EBUSY','EPERM'].includes(error.code)) throw error;});
  }
  app.exit(0);
}

async function scenario() {
  const wait = async (get, label) => { for(let n=0;n<200;n++){const v=get(); if(v)return v; await new Promise(r=>setTimeout(r,30));} throw Error(label); };
  const hit = async (get, label) => (await wait(() => {const node=get();return node && !node.disabled && node;},label)).click();
  const button = (text,scope=document) => [...(scope?.querySelectorAll('button')||[])].find(e=>e.innerText.trim()===text && e.getClientRects().length);
  const dialog = () => document.querySelector('dialog[open]');
  const run = () => button('运行',button('QA volume cases')?.closest('li'));
  const checks = () => [...(dialog()?.querySelectorAll('input[aria-label^="确认第"]')||[])];
  const selectStation = async () => {
    await hit(()=>dialog()?.querySelector('[data-task-station] [aria-label="测试工位"]'), 'station picker missing');
    await hit(()=>[...document.querySelectorAll('[role="option"]')].find(n=>n.textContent.includes('QA Station')), 'station option missing');
    await wait(()=>window.repairFixture.stats().checks.at(-1)?.station==='qa-station' && checks().length===5,'station preflight missing');
  };
  await hit(()=>document.querySelector('[data-sidebar-destination="test-center"]'),'test center missing');
  await hit(()=>document.getElementById('workbench-center-tab-tasks'),'task route missing');
  await hit(run,'fixture unavailable');await selectStation();
  const boxes=checks(); const distinctWriteLabels=new Set(boxes.map(node=>node.getAttribute('aria-label'))).size;
  const fieldset=boxes[0].closest('fieldset'); const defaultHexLines=[...fieldset.querySelectorAll('code')].filter(node=>node.getClientRects().length && !node.closest('details:not([open])')).length;
  const remainingBefore=dialog().querySelector('footer [role="status"]')?.innerText||'';
  if (fieldset.querySelector('details')) {
    if (!boxes[2].getAttribute('aria-label').includes('设置音量 50 → 获取音量 = 50')) throw Error('Parameter or readback label is not accurate');
    const details=fieldset.querySelectorAll('details')[2]; details.querySelector('summary').click();
    await wait(()=>details.open && details.querySelector('code').innerText.replace(/\s/g,'')==='FE09584248434D44030332CF','Exact write bytes not recoverable');
    if (checks().some(node=>node.checked)) throw Error('Inspecting exact bytes authorized a write');
  }
  boxes[0].click();await wait(()=>checks()[0]?.checked,'could not check a row');
  if(!button('确认目标并运行',dialog()).disabled)throw Error('One approval bypassed the remaining writes');
  await hit(()=>button('高级连接参数',dialog()),'missing serial repair');
  await wait(()=>!dialog(),'old review retained'); window.repairFixture.repair();
  let returnClicks=0;
  if(document.querySelector('[data-task-repair-return]')) {
    await hit(()=>document.querySelector('[data-task-repair-return]'),'no return button');returnClicks++;
  } else {
    await hit(()=>document.querySelector('[data-sidebar-destination="test-center"]'),'no test center return');returnClicks++;
    await hit(run,'could not reopen task');returnClicks++;
    await selectStation();returnClicks+=2;
  }
  await wait(()=>checks().length===5 && window.repairFixture.stats().checks.at(-1)?.station==='qa-station','lost station');
  const fresh=window.repairFixture.stats().checks.at(-1);
  if(fresh.session!=='serial-after' || fresh.task!=='fixture-rows' || fresh.targets.length || checks().some(n=>n.checked))throw Error('Stale authorization or changed target');
  for(const box of checks()){box.click();await wait(()=>box.checked,'write not confirmed');}
  await wait(()=>!button('确认目标并运行',dialog()).disabled,'five separate confirmations did not enable Run');
  if(window.repairFixture.stats().runs)throw Error('Unexpected auto-run');
  return { returnClicks,distinctWriteLabels,defaultHexLines,rows:5,requiredChecks:5,remainingBefore,stationRestored:true,oldApprovalDiscarded:true };
}
