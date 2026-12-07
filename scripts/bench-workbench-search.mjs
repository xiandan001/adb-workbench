// Exercise the real search effect and task-state handlers without touching user history or devices.
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { searchRecords } from '../src/shared/workbenchSearch.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const tasks=fileURLToPath(new URL('../electron/lib/task-center.cjs',import.meta.url));
const require=createRequire(tasks), contents={mainFrame:{}}, window={isDestroyed:()=>false,webContents:contents};
const event={sender:contents,senderFrame:contents.mainFrame};
const history=Array.from({length:100},(_,n)=>({id:`task-${n}`,scriptName:`Fixture ${n}`,status:'success',createdAt:new Date(1765000000000+n*1000).toISOString(),
  deviceRuns:[{deviceId:'fixture',steps:Array.from({length:20},(_,i)=>({id:`step-${i}`,status:'success',output:'sample '.repeat(24)}))}]}));
const state={module:{exports:{}},Buffer,AbortController,console,process,setTimeout,clearTimeout,history,
  require(id){if(id==='electron')return {app:{getPath(){throw Error('Unexpected disk access');}}};
    if(id==='./app-context.cjs')return {getMainWindow:()=>window};
    if(['./vip.cjs','./inspection.cjs','./performance-monitor.cjs','./ai-analyze.cjs'].includes(id))return {};
    return require(id);}};
vm.runInNewContext(fs.readFileSync(tasks,'utf8')+'\n;readHistory=()=>history;',state,{filename:tasks});
const handlers=new Map();state.module.exports.register({handle:(c,fn)=>handlers.set(c,fn)});
const location='src/components/useWorkbenchSearch.js';
async function measure(source){
  let bytes=0, used='', rows;
  const call=async channel=>{ used=channel; const value=await handlers.get(channel)(event); bytes+=Buffer.byteLength(JSON.stringify(value));return structuredClone(value);};
  const api={taskState:()=>call('task-center:state'), taskActivityState:()=>call('task-center:activity-state')};
  vm.runInNewContext(source.replace(/^import .*;\r?\n/gm,'').replace('export default function','function')+'\nuseWorkbenchSearch(true);',{
    window:{electronAPI:api},tr:s=>s,useLocale:()=> 'zh-CN',useEffect:fn=>fn(),
    useState:initial=>[initial,value=>{if(Array.isArray(value))rows=value;}],searchRecords});
  await new Promise(r=>setImmediate(r));assert.equal(rows.length,100);return {used,bytes,rows};
}
const before=await measure(execFileSync('git',['show','v5.0.13:'+location],{cwd:root,encoding:'utf8'}));
const after=await measure(fs.readFileSync(new URL('../'+location,import.meta.url),'utf8'));
assert.deepEqual(after.rows,before.rows);
console.log(JSON.stringify({histories:100,stepsPerRun:20,beforeAPI:before.used,afterAPI:after.used,beforeJsonBytes:before.bytes,afterJsonBytes:after.bytes,identicalSearchResults:after.rows.length}));
