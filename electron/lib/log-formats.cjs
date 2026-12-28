'use strict';
// A timestamp is trusted only for ordering within its declared clock basis.
// Monotonic boot ticks and hh:mm:ss alone must never become epoch time.
function clock(timestamp, basis) {
  const ts = Date.parse(timestamp);
  return Number.isFinite(ts) ? { timestamp, ts, clockBasis:basis } : {};
}
const severities = { debug:'D', info:'I', log:'I', warning:'W', warn:'W', error:'E', fatal:'F' };
const failure = /(?:\berror\b|\bfailed\b|exception|panic|fatal|timeout|fail\b)/i;
const knownSources = /^(session|tool|mirror|code|updater|ipc|performance|renderer|diagnostic|window|process|runtime|startup)$/;
function veylo(raw) {
  if (raw.length > 256*1024 || !raw.startsWith('{') || !raw.includes('"event"')) return;
  let value;
  try { value = JSON.parse(raw); } catch { return; }
  if (typeof value.source !== 'string' || !knownSources.test(value.source) || typeof value.event !== 'string' ||
      typeof value.time !== 'string' || !/^\d{4}-\d\d-\d\dT\S{8,32}(?:Z|[+-]\d\d:\d\d)$/.test(value.time)) return;
  const tag = typeof value.tool === 'string' ? value.tool.slice(0,60) : value.source;
  const message = typeof value.message === 'string' ? value.message.trimEnd() :
    [value.event,value.operation,value.reason,value.phase].filter(s=>typeof s==='string').join(' · ');
  const level = Object.hasOwn(severities,value.level) ? severities[value.level] :
    (value.exitCode || value.event === 'failure' || failure.test(message)) ? 'E' : 'I';
  return { logFormat:'veylo', tag, level, message, ...clock(value.time,'utc') };
}

function parseSpecialLine(raw) {
  const prefix=raw.slice(0,4096);
  if (raw[0]==='{') return veylo(raw);
  const gap=/^\[VeyloGap\] (\S+) \/ (\S+) \/ (\d+) ms$/.exec(prefix);
  if(gap)return {logFormat:'gap',tag:'VeyloGap',level:'W',...clock(gap[2],'utc')};
  const kernel=/^(?:<([0-7])>)?\[\s*(\d+\.\d+)\]\s*(.*)/.exec(prefix);
  if(kernel)return {logFormat:'kernel',tag:'Kernel',level:kernel[1]?'FFEEWNID'[Number(kernel[1])].replace('N','I'):failure.test(prefix)?'E':'I', timestamp:kernel[2]+' s'};
  if(/^(?:U-Boot\b|DDR Version\b|Boot\d*(?:ing)?\s+(?:Linux|from)\b|BL\d+:|NOTICE:\s+BL\d|UART[:\s]|\[UART\]|\[BOOT\])/i.test(prefix))
    return {logFormat:'uart',tag:'UART',level:failure.test(prefix)?'E':'I'};
  const anr=/^----- pid (\d+) at (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/.exec(prefix);
  if(anr)return {logFormat:'anr',tag:'ANR',level:'W',pid:Number(anr[1]),...clock(anr[2],'device-local')};
  if(/^(?:Cmd line:|DALVIK THREADS|----- end \d+|"[^"]{1,140}" .{0,120}tid=\d+)/.test(prefix))
    return {logFormat:'anr',tag:'ANR',...(/^Cmd line: (\S+)/.test(prefix)?{pkg:prefix.slice(10).split(/\s/)[0]}:{})};
  if(/^(?:\*\*\* \*\*\* \*\*\*|signal \d+ \(SIG|Abort message:|backtrace:|pid: \d+, tid: |\s*#\d+\s+pc\s+[0-9a-f]+)/i.test(prefix))
    return {logFormat:'tombstone',tag:'Tombstone',level:/^(signal |Abort message)/.test(prefix)?'F':undefined};
  if(/^(?:Caused by:|\s*at [\w.$]+\(|\s*Suppressed:|Exception in thread |[\w.$]+(?:Exception|Error):)/.test(prefix))
    return {logFormat:'stack',tag:'Java',level:/^\s*at /.test(prefix)?undefined:'E'};
  const mtk=/^(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d:\d\d\.\d{3}) SPFlashToolV6\[(\d+)\]\[(\d+)\]\[([A-Z])\]:\s*/i.exec(prefix);
  if(mtk)return {logFormat:'mtk',tag:'SPFlashToolV6',pid:Number(mtk[5]),tid:Number(mtk[6]),
    level:failure.test(prefix)?'E':mtk[7],message:raw.slice(mtk[0].length),
    ...clock(mtk[3]+'-'+mtk[1]+'-'+mtk[2]+'T'+mtk[4],'host-local')};
  if(/(?:RKDevTool|RKUpgrade|Rockusb|Maskrom|Upgrade[ _]Tool|Run Loader|Download (?:Boot|Firmware)|Test Device|Check Chip|Wait For Loader)/i.test(prefix))
    return {logFormat:'rk',tag:'RK',level:failure.test(prefix)?'E':'I',timestamp:/\b\d\d:\d\d:\d\d(?:\.\d+)?/.exec(prefix)?.[0]};
  const scrcpy=/^(?:\[server\]\s*)?(?:scrcpy \d+|adb(?:\.exe)?: |(INFO|WARN|ERROR|DEBUG): )/i.exec(prefix);
  if(scrcpy)return {logFormat:'scrcpy',tag:'scrcpy',level:failure.test(prefix)?'E':scrcpy[1]?.charAt(0)||'I'};
  if(/^------ .+ ------/.test(prefix)||/^(?:Build fingerprint:|DUMP OF SERVICE |== dumpstate:)/.test(prefix))
    return {logFormat:'bugreport',tag:'Bugreport'};
}

module.exports={parseSpecialLine};
