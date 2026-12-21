'use strict';
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { openLoopback } = require('./protocol-simulation-endpoint.cjs');
const { createSimulation, previewSample } = require('./protocol-simulator.cjs');
const { simulationCatalog } = require('./protocol-simulation-rules.cjs');

let currentService;
const denied = (code='SIM_UNAVAILABLE') => ({ok:false,simulated:true,code});
const hardwareRecord = medium => (medium === 'rs232' ? require('./serial.cjs') : require('./ip-control-ipc.cjs')).readProtocolPanel(1)?.rows?.[0];
const loadPreferences = () => require('./mcp-draft-catalog.cjs').readDesktopPreferences();

function createSimulationService({ preferences=loadPreferences, readSample=hardwareRecord, open=openLoopback, notify=()=>{} } = {}) {
  const live = new Map(), retained = new Map();
  async function stop(slot) {
    if (!slot) return;
    if (live.get(slot.medium) === slot) live.delete(slot.medium);
    clearTimeout(slot.timer);
    await slot.endpoint?.close();
  }
  function view(slot) {
    const endpoint = slot.endpoint?.listening() ? { address:slot.endpoint.address, port:slot.endpoint.port } : null;
    return { ok:true,simulated:true,endpoint,report:slot.host.report() };
  }
  async function handle(args) {
    const { medium, owner, action } = args || {};
    if (!['rs232','ip-control'].includes(medium) || typeof owner !== 'string' || !/^[a-f0-9-]{36}$/.test(owner)) return denied();
    const slot = live.get(medium);
    if (action === 'start') {
      const next = { medium, owner, sessionId:randomUUID() };
      live.set(medium,next);
      await stop(slot);
      let prefs;
      try {
        prefs = await preferences();
        if (live.get(medium) !== next) return denied();
        next.host = createSimulation({medium,model:args.model,seed:args.seed},prefs);
        const commands = simulationCatalog(prefs).map(({ command:ignored, ...row }) => row);
        retained.set(medium,next);
        return { ...view(next),commands };
      } catch {
        await stop(next);
        return denied('SIM_CONFIG');
      }
    }
    if (slot?.owner !== owner) return denied();
    if (action === 'stop') {
      await stop(slot);
      return { ok:true, simulated:true };
    }
    if (!slot.host) return denied();
    if (action === 'read') return view(slot);
    if (action === 'run') {
      if (slot.opening || slot.endpoint?.listening()) return denied('SIM_LISTENING');
      slot.host.run(args);
      return view(slot);
    }
    if (action === 'preview' && args.consent === true) {
      const scenario = previewSample(readSample(medium));
      if (!scenario) return denied('SIM_NO_SAMPLE');
      slot.preview = {scenario,token:randomUUID(),until:Date.now()+60000};
      return {ok:true,simulated:true,scenario,token:slot.preview.token};
    }
    if (action === 'confirm' && slot.preview && args.token === slot.preview.token && slot.preview.until > Date.now()) {
      const {scenario} = slot.preview;
      slot.preview = null;
      return {ok:true,simulated:true,scenario};
    }
    if (action === 'listen' && args.confirm === true && !slot.opening && !slot.endpoint?.listening() && slot.host.state().connected) {
      slot.opening = true;
      try {
        const endpoint = await open(slot.host,{fault:args.fault,delay:args.delay},() => {
          if (slot.timer || live.get(medium) !== slot) return;
          slot.timer = setTimeout(() => { slot.timer = null; if (live.get(medium) === slot) notify(medium); },100);
        });
        if (live.get(medium) !== slot) { await endpoint.close(); return denied(); }
        slot.endpoint = endpoint;
        return view(slot);
      } finally { slot.opening = false; }
    }
    if (action === 'unlisten' && !slot.opening) {
      await slot.endpoint?.close();
      return view(slot);
    }
    return denied();
  }
  return {
    request:args => handle(args).catch(() => denied('SIM_INVALID')),
    review(medium, limit, id) {
      const slot = retained.get(medium);
      if (!slot) return null;
      const rows = slot.host.report().rows.reverse().filter(row => id === undefined || row.transactionId === id).slice(0,limit);
      return {sessionId:slot.sessionId,rows};
    },
    async dispose() {
      retained.clear();
      await Promise.all([...live.values()].map(stop));
    },
  };
}

function registerSimulation(ipc, { getOwner, appRoot, isDev, preferences }) {
  const page = pathToFileURL(resolve(appRoot,'dist/index.html')).href;
  let current, frame;
  const dispose = () => {
    const previous = current;
    current = null; frame = null;
    currentService = null;
    if (previous) void previous.dispose();
  };
  ipc.handle('protocol-simulation:request', (event,args) => {
    const win = getOwner();
    if (!win || win.isDestroyed() || win.webContents !== event.sender || event.sender.isDestroyed() ||
        !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return denied();
    let url;
    try { url = new URL(event.senderFrame.url); url.hash = ''; } catch { return denied(); }
    if (url.href !== page && !(isDev && url.href === 'http://localhost:5173/')) return denied();
    if (!current || frame !== event.senderFrame) {
      dispose();
      frame = event.senderFrame;
      const contents = event.sender;
      const owner = createSimulationService({ preferences, notify: medium => {
        if (current === owner && !contents.isDestroyed() && contents.mainFrame === frame && !win.isDestroyed() && win.isVisible()) {
          contents.send('protocol-simulation:changed',medium);
        }
      } });
      current = owner; currentService = owner;
      const leave = () => {
        contents.removeListener('did-start-navigation',navigation);
        contents.removeListener('render-process-gone',leave);
        contents.removeListener('destroyed',leave);
        if (current === owner) dispose();
      };
      const navigation = detail => { if (detail.isMainFrame && !detail.isSameDocument) leave(); };
      contents.on('did-start-navigation',navigation);
      contents.once('render-process-gone',leave);
      contents.once('destroyed',leave);
    }
    return current.request(args);
  });
  return dispose;
}

module.exports = { createSimulationService, registerSimulation,
  review:(medium,limit,id) => currentService?.review(medium,limit,id) ?? null };
