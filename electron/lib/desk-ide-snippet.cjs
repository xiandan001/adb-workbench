'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { sanitize, boundedText } = require('./ai-workspace-evidence.cjs');

const fail = code => { throw Object.assign(new Error(code),{code}); };
const sourceLimit = 2*1024*1024, logLimit = 40*1024;

async function readSource(root,file) {
  if (!path.isAbsolute(root) || path.dirname(root) === root || /^[\\/]{2}/.test(root) ||
    typeof file !== 'string' || file.length > 1024 || /[:\p{Cc}]/u.test(file) ||
    file.split(/[\\/]/).some(part=>!part || part==='.' || part==='..') ||
    !/\.(?:kt|kts|java|js|jsx|ts|tsx|vue|dart|rs|c|cc|cpp|cs|h|hpp|py|go|swift|ets)$/i.test(file)) fail('SOURCE');
  if (await fs.realpath(root) !== root) fail('SOURCE');
  let target = root, before;
  for (const part of file.split(/[\\/]/)) {
    target = path.join(target,part);
    before = await fs.lstat(target);
    if (before.isSymbolicLink()) fail('SOURCE');
  }
  if (!before.isFile() || before.nlink !== 1 || !before.size || before.size > sourceLimit ||
    await fs.realpath(target) !== target) fail('SOURCE');
  const handle = await fs.open(target,'r');
  try {
    const verify = async () => {
      const stat = await handle.stat();
      if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size ||
        stat.mtimeMs !== before.mtimeMs || await fs.realpath(target) !== target) fail('SOURCE');
    };
    await verify();
    const bytes = Buffer.alloc(before.size);
    if ((await handle.read(bytes)).bytesRead !== before.size) fail('SOURCE');
    await verify();
    const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) fail('SOURCE');
    return text.replace(/\r\n?/g,'\n');
  } finally { await handle.close(); }
}

// Only the backend's stack-match record supplies file and line. Mask a whole
// key before selecting the window, including when the header is out of view.
async function sourceSnippet(root,match) {
  const {file,line} = match || {};
  if (!Number.isSafeInteger(line) || line < 1 || line > 100000) fail('SOURCE');
  const source = await readSource(root,file).catch(()=>fail('SOURCE'));
  const masked = source.replace(/-----BEGIN [A-Z\d ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z\d ]*PRIVATE KEY-----|$)/g,
    key=>key.replace(/[^\n]+/g,'[REDACTED]'));
  const lines = masked.replace(/\n$/,'').split('\n',line+12);
  if (line > lines.length) fail('SOURCE');
  const start = Math.max(1,line-12), end = Math.min(lines.length,line+12);
  const text = lines.slice(start-1,end).map((row,i)=>{
    if (Buffer.byteLength(row) > 4096) fail('SOURCE');
    return (start+i)+': '+sanitize(row);
  }).join('\n');
  if (Buffer.byteLength(text) > 32*1024) fail('SOURCE');
  return {file,line,start,end,text};
}

// PID reuse is common. A crash belongs to the named process in that crash
// record, not to a package currently running with the same PID.
function relevantLogs(text,packageName,pids,crash) {
  const lines = text.split(/\r?\n/).filter(line=>line && !line.startsWith('---------'));
  if (!packageName) return lines.join('\n');
  const mentions = new RegExp('(?:^|[^\\w.])'+packageName.replaceAll('.','\\.')+'(?![\\w.])');
  const records = new Map(), selected = [];
  for (const line of lines) {
    const pid = /^(?:\d{4}-)?\d\d-\d\d\s+\d\d:\d\d:\d\d\.\d+\s+(\d+)\s+\d+\s+\w\s/.exec(line)?.[1];
    if (!crash) {
      if (pids.has(pid) || mentions.test(line)) selected.push(line);
      continue;
    }
    const start = /\bFATAL EXCEPTION\b|\*\*\* \*\*\* \*\*\*/.test(line);
    const owner = /(?:\bProcess:|\bCmdline:|>>>)\s*([\w.]+)/.exec(line)?.[1];
    let record = records.get(pid);
    if (!record || start || owner && record.owner && owner !== record.owner) {
      record = {};
      records.set(pid,record);
    }
    if (owner) record.owner = owner;
    selected.push({line,record});
  }
  if (!crash) return selected.join('\n');
  return selected.filter(({line,record})=>record.owner ? record.owner === packageName : mentions.test(line))
    .map(item=>item.line).join('\n');
}

async function logContext({deviceId,packageName='',resolve,adb,current=()=>true,signal}) {
  if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 256) fail('OFFLINE');
  if (typeof packageName !== 'string' || packageName.length > 200 ||
    packageName && !/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(packageName)) fail('LOGS');
  const stale = () => signal?.aborted || !current();
  if (stale()) fail('STALE');
  let ref;
  try { ref = resolve(deviceId); } catch { fail('OFFLINE'); }
  if (ref?.transport !== 'adb' || !ref.transportId || !ref.serverSession) fail('OFFLINE');
  function guard() {
    if (stale()) fail('STALE');
    try { resolve(deviceId,{deviceRef:ref,requireBinding:true}); } catch { fail('STALE'); }
  }
  async function read(...args) {
    guard();
    const result = await adb(['-s',deviceId,...args],{deviceRef:ref,background:true,
      signal,isCancelled:stale,timeoutMs:6000,maxBuffer:1024*1024}).catch(()=>null);
    guard();
    return result?.ok ? result.stdout : '';
  }
  const running = packageName ? await read('shell','pidof',packageName) : '';
  const pids = new Set(running.trim().split(/\s+/).filter(pid=>/^[1-9]\d{0,8}$/.test(pid)));
  const crash = await read('logcat','-b','crash','-d','-t','300','-v','threadtime');
  const recent = await read('logcat','-b','main','-b','system','-d','-t','600','-v','threadtime');
  const errors = sanitize(relevantLogs(crash,packageName,pids,true));
  const logs = sanitize(relevantLogs(recent,packageName,pids,false));
  if (!errors.trim() && !logs.trim()) fail('LOGS');
  const room = logLimit - 1;
  const first = boundedText(errors,room-Math.min(Math.floor(room/2),Buffer.byteLength(logs)));
  const second = boundedText(logs,room-Buffer.byteLength(first.text));
  return {text:[first.text,second.text].filter(Boolean).join('\n'),truncated:first.truncated || second.truncated};
}

module.exports = { sourceSnippet,logContext };
