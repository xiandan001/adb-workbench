// Metadata is a synthetic file tree; evidence jumps open a real, disposable archive.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const repo = path.resolve(__dirname, '..');

function load(variant, name, stubs = {}) {
  const relative = `electron/lib/${name}.cjs`, filename = path.join(repo, relative);
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename));
  const req = m.require.bind(m); m.require = key => Object.hasOwn(stubs, key) ? stubs[key] : req(key);
  m._compile(variant === 'before' ? execFileSync('git', ['show', `v5.0.13:${relative}`], { cwd: repo, encoding: 'utf8' }) : fs.readFileSync(filename, 'utf8'), filename);
  return m.exports;
}

async function list(variant) {
  const user = path.resolve('fixture-artifacts'), base = path.join(user, 'task-center-artifacts');
  const counts = { lstat: 0, realpath: 0, readdir: 0 }, stat = directory => ({isFile:()=>!directory, isDirectory:()=>directory, isSymbolicLink:()=>false, size:100,mtime:new Date(0),birthtime:new Date(0)});
  const directory = p => !path.extname(p);
  const virtualFs = {existsSync:p=>p===base||p.startsWith(base+path.sep)&&path.basename(p)==='run-result.json',
    readFileSync:()=>'{"id":"fixture","scriptName":"Fixture"}', readdirSync:()=>Array.from({length:250},()=>stat(false)), promises:{
      stat:async p=>stat(directory(p)), lstat:async p=>{counts.lstat++;return stat(directory(p));}, realpath:async p=>{counts.realpath++;return p;},
      readdir:async(p,options)=>{if(options?.withFileTypes)return Array.from({length:100},(_,i)=>({...stat(true),name:`task-${i}`}));counts.readdir++;return Array.from({length:250},(_,i)=>`${i}.log`);}
    }};
  const ex = load(variant,'artifact-export',{fs:virtualFs}), preview=load(variant,'artifact-preview',{'./artifact-export.cjs':ex});
  const mod=load(variant,'artifact-center',{fs:virtualFs,electron:{app:{getPath:()=>user}},'./artifact-preview.cjs':preview,
    './reproduction-store.cjs':{createReproductionStore:()=>({list:async()=>({sessions:[]})})},'./evidence-review.cjs':{registerEvidenceReview(){}}});
  const handlers = new Map();mod.register({handle:(name,fn)=>handlers.set(name,fn)});
  const frame={},event={sender:{mainFrame:frame},senderFrame:frame};
  const result = await handlers.get('artifacts:list')(event,{deferSizes:true}); assert.equal(result.items.length,100);
  const ready={...counts};
  if(variant==='after') {const value=await handlers.get('artifacts:measureSizes')(event,{token:result.sizeToken,ids:result.items.slice(0,30).map(item=>item.id)});
    assert.ok(value.ok&&value.sizes.length===30&&value.sizes.every(row=>row.bytes===25000));}
  else assert.ok(result.items.every(item=>item.sizeBytes===25000));
  return {beforeShowingList:ready,afterFirst30Sizes:{...counts}};
}

async function lineJumps(variant, archive) {
  const zip = load(variant,'evidence-zip'), member = 'evidence/device-timeline.jsonl';
  const meter={inflations:0,bytes:0};
  const review=load(variant,'evidence-review',{'./evidence-timeline.cjs':load(variant,'evidence-timeline'), './evidence-zip.cjs':{...zip,
    openEvidenceZip: async name=>{ const opened=await zip.openEvidenceZip(name);return {...opened,stream:(key,consume,signal)=>{
      if(key===member)meter.inflations++;return opened.stream(key,chunk=>{if(key===member)meter.bytes+=chunk.length;return consume(chunk);},signal);
    }};}}});
  const session=await review.openEvidenceReview(archive);
  try {
    assert.ok(session.metadata.timeline.events.length>=10);meter.inflations=meter.bytes=0;
    const start=performance.now();
    for(let i=1;i<=10;i++){const read=await session.read(member,i);assert.equal(read.highlightedLine,i);assert.ok(read.text.includes(`row-${i}-`));}
    return {...meter,elapsedMs:+(performance.now()-start).toFixed(2)};
  } finally {await session.close();}
}

(async()=>{
  const parent=await fs.promises.realpath(os.tmpdir()),root=await fs.promises.mkdtemp(path.join(parent,'awb-artifact-bench-'));assert.equal(path.dirname(root),parent);
  try {
    const dir=path.join(root,'source'), archive=path.join(root,'offline.zip');await fs.promises.mkdir(dir);
    const log = Array.from({length:4096},(_,i)=>JSON.stringify({offsetMs:i,sourceTime:'host-receipt',text:`row-${i+1}-`+'x'.repeat(960)})).join('\n');
    const size=Buffer.byteLength(log);
    const manifest={schemaVersion:1,title:'Fixture',status:'completed',id:'12345678-1234-4123-8123-123456789abc',deviceId:'fixture',startedAt:1,endedAt:5000,
      warnings:[],markers:[],clockBasis:'host-monotonic',files:[{name:'device-timeline.jsonl',label:'Fixture',bytes:size,truncated:false}]};
    await fs.promises.writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest));await fs.promises.writeFile(path.join(dir,'device-timeline.jsonl'),log);
    await require('../electron/lib/artifact-export.cjs').exportArtifact({type:'reproduction',title:'Benchmark fixture',deletePath:dir},archive,{temporaryDirectory:root});
    for(const variant of ['before','after']) console.log(JSON.stringify({variant,fixture:{artifacts:100,filesEach:250,logBytes:size,jumps:10},list:await list(variant),jumps:await lineJumps(variant,archive)}));
  } finally {await fs.promises.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
