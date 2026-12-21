'use strict';
// Pinned from https://get.perfetto.dev/trace_processor. Never fetch at app runtime.
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {name,version,sha256}=require('../electron/lib/trace-processor-version.cjs');
const valid=buf=>createHash('sha256').update(buf).digest('hex')===sha256;
async function prepare(){
  const dir=path.join(__dirname,'../build/perfetto');
  const file=path.join(dir,name);
  await fs.mkdir(dir,{recursive:true});
  const existing=await fs.readFile(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(existing){
    if(!valid(existing))throw Error('Trace Processor SHA-256 mismatch');
    return;
  }
  const result=await fetch('https://commondatastorage.googleapis.com/perfetto-luci-artifacts/'+version+'/windows-amd64/'+name,
    {signal:AbortSignal.timeout(120000)});
  if(!result.ok)throw Error('Trace Processor download: HTTP '+result.status);
  const data=Buffer.from(await result.arrayBuffer());
  if(!valid(data))throw Error('Trace Processor SHA-256 mismatch');
  await fs.writeFile(file,data,{flag:'wx'});
}
module.exports=prepare;
if(require.main===module)prepare().catch(e=>{console.error(e.message);process.exitCode=1;});
