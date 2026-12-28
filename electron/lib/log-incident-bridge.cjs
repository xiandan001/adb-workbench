'use strict';
const { resolveDeviceRef, registeredDevice } = require('./device-registry.cjs');
const { runAdb } = require('./adb-runtime.cjs');

function parseForeground(text) {
  for (const line of String(text || '').split('\n')) {
    if (!/(?:mCurrentFocus|mFocusedApp|topResumedActivity|mResumedActivity)[:=]/.test(line)) continue;
    const app = /\b([a-z][\w]*(?:\.[\w]+)+)\/([\w.$]+)/i.exec(line);
    if (app) return { packageName: app[1], activity: app[2] };
  }
  return {};
}

// Some large-screen builds only expose the focused app on the display.
const foregroundQueries = [
  'dumpsys window displays | grep -E "mCurrentFocus=|mFocusedApp=|topResumedActivity=" | head -n 8',
  'dumpsys activity activities | grep -E "topResumedActivity=|mResumedActivity[:=]" | head -n 8',
  'dumpsys window windows | grep -E "mCurrentFocus=|mFocusedApp=|topResumedActivity=" | head -n 8',
];

// Only the current log window, while the original capture and its transport
// are still alive. Never send a renderer-supplied shell fragment to a device.
function createReader({ owner, analyzer, resolve = resolveDeviceRef, known = registeredDevice, adb = runAdb }) {
  let recent;
  return async (event, args) => {
    const {deviceId, sourceIdentity} = args || {};
    const window = owner();
    const valid = () => window && !window.isDestroyed() && owner() === window &&
      event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
      sourceIdentity === analyzer.getSourceIdentity() && analyzer.getLogcatProc();
    if (!valid() || typeof deviceId !== 'string' || !deviceId) return {ok:false};
    try {
      const [source,id]=JSON.parse(sourceIdentity);
      const ref=known(deviceId);
      if (source!=='realtime' || id!==deviceId || ref?.transport!=='adb' || ref.status!=='device' || !ref.transportId) return {ok:false};
      const key=JSON.stringify([sourceIdentity,ref.generation,ref.transportId,ref.serverSession]);
      if (!recent || recent.key !== key || Date.now()-recent.at > 1000) {
        const options={deviceRef:ref,queue:false,background:true,timeoutMs:1600,maxBuffer:8192};
        const read=async()=>{
          let app;
          for (const query of foregroundQueries) {
            const value=await adb(['-s',deviceId,'shell',query],options);
            if (!valid()) return {ok:false};
            resolve(deviceId,{deviceRef:ref,requireBinding:true});
            if (value.ok) app=parseForeground(value.stdout);
            if (app?.packageName) break;
          }
          if (!app?.packageName) return {ok:false};
          const result=await adb(['-s',deviceId,'shell','pidof',app.packageName],options);
          const pids=result.ok ? String(result.stdout||'').trim().split(/\s+/).filter(n=>/^[1-9]\d{0,8}$/.test(n)).map(Number).slice(0,16) : [];
          return {ok:true,...app,pids};
        };
        recent={key,at:Date.now(),result:read()};
      }
      const result=await recent.result;
      resolve(deviceId,{deviceRef:ref,requireBinding:true});
      return valid() ? result : {ok:false};
    } catch { return {ok:false}; }
  };
}
function tracePosition(report,deviceId,at) {
  const {offset,uncertainty}=report?.correlation || {};
  const summary=report?.summary;
  if (!report?.id || report.deviceId!==deviceId || !report.digest || report.source==='import' || summary?.clock!=='device-boot' ||
      !Number.isSafeInteger(offset) || !Number.isFinite(uncertainty) || uncertainty<0 || uncertainty>3000 ||
      ![at,summary.startMs,summary.endMs].every(Number.isFinite)) return null;
  const startMs=at-offset;
  if(startMs<summary.startMs || startMs>summary.endMs) return null;
  return {id:report.id,startMs,uncertainty};
}

function register(ipc) {
  const ctx=require('./app-context.cjs');
  const analyzer=require('./log-analyzer.cjs');
  ipc.handle('logIncident:context', createReader({owner:ctx.getLogAnalyzerWindow,analyzer}));
  let checking=false;
  ipc.handle('logIncident:open-trace', async(event,args)=>{
    const {deviceId,sourceIdentity,at}=args||{};
    const window=ctx.getLogAnalyzerWindow();
    const valid=()=>window && !window.isDestroyed() && ctx.getLogAnalyzerWindow()===window &&
      window.webContents===event.sender && event.senderFrame===window.webContents.mainFrame &&
      analyzer.getSourceIdentity()===sourceIdentity;
    if(checking || !valid() || !Number.isSafeInteger(at) || typeof deviceId!=='string' || !deviceId) return {ok:false};
    checking=true;
    try {
      const [origin,id]=JSON.parse(sourceIdentity);
      if(origin!=='realtime' || id!==deviceId) return {ok:false};
      const performance=require('./performance-monitor.cjs');
      const candidates=(await performance.readTraceWindows()).filter(r=>r.deviceId===deviceId &&
        r.source!=='import' && r.correlation && r.startedAt<=at+3000 &&
        at<=r.startedAt+r.seconds*1000+3000);
      for(const candidate of candidates.slice(0,10)) {
        const report=await performance.readTraceSummary(candidate.id);
        const detail=tracePosition(report,deviceId,at);
        if(!detail || !report.digest || report.digest!==candidate.digest) continue;
        const main=ctx.getMainWindow();
        if(!valid() || !main || main.isDestroyed()) return {ok:false};
        main.webContents.send('logIncident:trace',detail);
        if(main.isMinimized()) main.restore();
        main.show(); main.focus();
        return {ok:true,uncertainty:detail.uncertainty};
      }
    } catch { return {ok:false}; }
    finally { checking=false; }
    return {ok:false};
  });
}
module.exports={createReader,parseForeground,tracePosition,register};
