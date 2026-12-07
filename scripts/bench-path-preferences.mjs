// Runs the tagged and current path-save logic against identical in-memory settings storage. No device or profile IO.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPathPreferences } from '../src/shared/pathPreferences.js';

const root = fileURLToPath(new URL('../', import.meta.url)), sample = 'D:/QA/Case01/screenshots';
const load = (baseline, filename) => baseline ? execFileSync('git', ['show', `v5.0.13:${filename}`], { cwd:root, encoding:'utf8' }) : fs.readFileSync(path.join(root,filename), 'utf8');
async function bench(baseline) {
  const module = {exports:{}}, handlers = {}, native = createRequire(new URL('../electron/lib/settings.cjs',import.meta.url));
  let body = '{}', tmp = '', writes = 0, syncs = 0;
  const io = { promises: { readFile:async () => body, mkdir:async () => {}, open:async () => ({
    writeFile:async data => { tmp = data; writes++; }, sync:async () => { syncs++; }, close:async () => {},
  }), rename:async () => { body = tmp; }, unlink:async () => {} } };
  vm.runInNewContext(load(baseline, 'electron/lib/settings.cjs'), { module, console, require: n => n === 'fs' ? io : n === 'electron' ? { app:{getPath:()=>'/mock'} } : native(n) });
  module.exports.register({handle:(name,fn)=>{handlers[name]=fn;}});
  let edit, flush;
  if (baseline) {
    const effect = load(true,'src/App.jsx').match(/const saveScreenshotPath = async \(\) => \{([\s\S]*?)\n    \};/)[1];
    const api={electronAPI:{saveScreenshotPath:v=>handlers['settings:saveScreenshotPath']({},v)}};
    const call=vm.runInNewContext(`async(screenshotPath,window)=>{${effect}}`); edit=v=>call(v,api); flush=async()=>{};
  } else {
    const form=createPathPreferences({ save:v=>handlers['settings:savePatch']({},v), onChange:()=>{},onError:()=>{throw Error('Save failed');},schedule:()=>1,cancel:()=>{} });
    form.hydrate(await module.exports.readSettings());edit=v=>form.edit('screenshotPath',v);flush=form.flush;
  }
  for(let n=1;n<=sample.length;n++) await edit(sample.slice(0,n)); await flush();
  const typed={writes,syncs};await edit('');await flush();
  return {sampleLength:sample.length,typed,clearWrites:writes-typed.writes,restored:(await module.exports.readSettings()).screenshotPath || '(default)'};
}
console.log(JSON.stringify({before:await bench(true),after:await bench(false)}));
