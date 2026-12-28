'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { Worker, workerData, parentPort } = require('node:worker_threads');
const invalid = () => { throw new Error('INVALID'); };
const excluded = new Set(['build','out','node_modules','target','coverage','dist','vendor']);
const limit = 256 * 1024;

function stackLocations(text) {
  if (typeof text !== 'string' || text.length > limit || !text.trim()) invalid();
  const found = new Map();
  const pattern = /([\p{Letter}\p{Number}_$.-]{1,160}\.(?:kt|kts|java|aidl|xml|gradle|js|jsx|ts|tsx|vue|dart|rs|c|cc|cpp|cs|h|hpp|py|go|swift|ets)):(\d{1,8})(?::(\d{1,6}))?\b/giu;
  for (const match of text.matchAll(pattern)) {
    const [,file,line,column] = match;
    if (+line < 1 || file.startsWith('.')) continue;
    const before = text.slice(Math.max(0,match.index-300), match.index).replaceAll('\\','/');
    const signature = /(?:^|\s)at\s+([\w.$]+)\.[\w$<>]+\($/.exec(before);
    const prefix = signature ? signature[1].split('.').slice(0,-1) : before.split(/[\s()]+/).at(-1).split('/').slice(0,-1);
    const segments = prefix.filter(segment => /^[\p{Letter}\p{Number}_$-]+$/u.test(segment)).slice(-8);
    const location = { file, line:+line, column:+column || 1, segments };
    found.set(JSON.stringify(location),location);
    if (found.size === 32) break;
  }
  return [...found.values()];
}

// Only enumerate names in the selected project. Never resolve a stack string
// as a path. Even tokens returned to this renderer are rechecked when opened.
async function findLocations(root, frames) {
  const names = new Map(frames.map(frame=>[frame.file.toLowerCase(),[]]));
  const dirs = [root];
  let count = 0, partial = false;
  while (dirs.length && !partial) {
    const dir = dirs.pop();
    if (await fs.realpath(dir).catch(()=>null) !== dir) continue;
    const items = await fs.readdir(dir,{withFileTypes:true}).catch(()=>null);
    if (!items) continue;
    for (const item of items) {
      if (++count > 150000) { partial = true; break; }
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
      const key = item.name.toLowerCase();
      if (item.isDirectory() && !excluded.has(key)) dirs.push(path.join(dir,item.name));
      else if (item.isFile() && names.has(key)) {
        const bucket = names.get(key);
        if (bucket.length < 40) bucket.push(path.relative(root,path.join(dir,item.name)));
      }
    }
  }
  const matches = [];
  for (const frame of frames) {
    const candidates = names.get(frame.file.toLowerCase());
    const suffix = [...frame.segments,frame.file].join(path.sep).toLowerCase();
    const exact = candidates.filter(name=>name.toLowerCase()===suffix || name.toLowerCase().endsWith(path.sep+suffix));
    for (const file of (exact.length ? exact : candidates)) {
      if (matches.length >= 64) { partial = true; break; }
      matches.push({file, line:frame.line, column:frame.column, token:randomUUID()});
    }
  }
  return {matches,partial};
}

function scan(root,text,signal) {
  return require('./workbench-resources.cjs').schedule('index',current=>scanFiles(root,text,current),
    {source:'ide',signal,interruptible:true,allowCancel:true});
}
function scanFiles(root,text,signal) {
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(new Error('STALE'));
    const filename = __filename.replace(path.sep+'app.asar'+path.sep,path.sep+'app.asar.unpacked'+path.sep);
    const worker = new Worker(filename,{workerData:{mode:'desktop-ide',root,text},resourceLimits:{maxOldGenerationSizeMb:96}});
    const cancel = () => { void worker.terminate(); };
    const timeout = setTimeout(cancel,45000);
    signal.addEventListener('abort',cancel,{once:true});
    worker.once('error',reject);
    worker.once('exit',()=>{
      clearTimeout(timeout);
      signal.removeEventListener('abort',cancel);
      reject(Object.assign(new Error('STALE'),{code:signal.aborted?'STALE':'TIMEOUT'}));
    });
    worker.once('message',value=>{
      if(value.code)reject(Object.assign(new Error(value.code),{code:value.code}));
      else resolve(value);
    });
  });
}
if (workerData?.mode==='desktop-ide') {
  const frames=stackLocations(workerData.text);
  if(!frames.length)parentPort.postMessage({code:'STACK'});
  else findLocations(workerData.root,frames).then(result=>parentPort.postMessage(result));
}
module.exports = { scan,stackLocations,limit };
