// Real package:list/detail handlers with deterministic ADB output; no external processes other than read-only Git.
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { fixture } = require('../tests/fixtures/package-manager-runtime.cjs');
async function run(source) {
  const f = fixture(source,1000), details = [];
  assert.equal((await f.invoke('list')).packages.length,1000);
  for (let i=0;i<10;i++) {
    const res=await f.invoke('detail',{packageName:`com.fixture.p${i}`}); assert.ok(res.ok); details.push(res.detail);
  }
  return { output: JSON.stringify(details), calls:f.calls.length, ...f.counts() };
}
(async()=>{
  const before=await run(execFileSync('git',['show','v5.0.13:electron/lib/package-manager.cjs'],{encoding:'utf8'}));
  const after=await run(); assert.equal(after.output,before.output); delete before.output;delete after.output;
  console.log(JSON.stringify({packages:1000,selections:10,before,after,identicalResults:true}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
