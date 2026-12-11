const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const cp=require('../electron/lib/task-stress-checkpoint.cjs');
const {fixture}=require('../scripts/bench-stress-review.cjs');
const {exportStress}=require('../electron/lib/task-stress-export.cjs');
const {openEvidenceZip}=require('../electron/lib/evidence-zip.cjs');
const {compare,metrics}=require('../electron/lib/task-stress-review.cjs');

function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'awb-stress-xlsx-'));
  t.after(()=>{
    assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));
    assert.match(path.basename(dir),/^awb-stress-xlsx-/);
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return dir;
}
test('workbook retains failures past 120, all parameter observations, literals, control frames and final results',async t=>{
  const root=temp(t), a=fixture(root,0,125), file=path.join(root,'review.xlsx');
  assert.equal(a.stressSummary.failures.length,120);
  assert.deepEqual(await exportStress(root,a,file),{complete:true,rows:125,total:125});
  const zip=await openEvidenceZip(file);
  try {
    const sheets=[];
    for(let i=1;i<=6;i++){
      const bytes=[];
      await zip.stream('xl/worksheets/sheet'+i+'.xml',chunk=>bytes.push(chunk));
      sheets.push(Buffer.concat(bytes).toString('utf8'));
    }
    assert.deepEqual(sheets.slice(1).map(xml=>xml.match(/<row /gu).length-2),[125,250,125,375,5]);
    assert.match(sheets[2],/t="inlineStr"><is><t xml:space="preserve">=1\+2/);
    assert.doesNotMatch(sheets.join(''),/<f[ >]/);
    assert.match(sheets[4],/AB01/); assert.match(sheets[4],/AB11/);
    assert.match(sheets[2],/A&amp;B/);
    assert.match(sheets[5],/r="D4" s="0"><v>125<\/v>/);
  } finally {await zip.close();}
});
test('P95 uses only recorded final RX, not ACK or timeout, and missing or changed scope cannot imply a fix',async t=>{
  const root=temp(t),a=fixture(root,0,30),b=fixture(root,1,30);
  const result=await compare(root,a,b);
  assert.equal(result.comparable,true);
  assert.equal(result.before.latencies,45); assert.equal(result.before.mean,80); assert.equal(result.before.p95,120);
  assert.equal(result.after.p95,80); assert.equal(result.delta.rate,20); assert.equal(result.delta.reasons.mismatch,-3);
  for (const patch of [{scriptHash:'different'},{stressPolicyHash:null},{inputHash:'other'},{interrupted:true},
    {deviceRuns:[{...b.deviceRuns[0],comparisonIdentity:{}}]}]) {
    assert.equal((await compare(root,a,{...b,...patch})).comparable,false);
  }
  cp.forgetReview(root,b.id);
  const limited=await compare(root,a,b);
  assert.equal(limited.comparable,false); assert.equal(limited.after.complete,false);
  assert.equal(limited.after.total,30); assert.equal(limited.after.p95,null);
});
test('multiple non-protocol targets survive checkpoint retirement, incomplete and tampered records never replace an existing export',async t=>{
  const root=temp(t), devices=[{deviceId:'A',completedRounds:1},{deviceId:'B',completedRounds:1}];
  const task={id:'task-991-aa',mode:'stress',script:{mode:'stress',steps:[]},deviceRuns:devices};
  cp.save(root,task);
  for(const run of devices) cp.recordRound(root,task,run,{index:1,steps:[],warnings:[],status:'success'});
  task.stressSummary=cp.summary(task); cp.acknowledge(root,task.id,false);
  assert.deepEqual((await cp.readRound(root,task,1)).map(r=>r.deviceId),['A','B']);
  assert.equal((await metrics(root,task)).complete,true);
  const file=path.join(root,'old.xlsx');
  fs.writeFileSync(file,'keep');
  const a=fixture(root,0,2);
  const journal=path.join(root,a.id,cp.JOURNAL);
  fs.writeFileSync(journal,fs.readFileSync(journal,'utf8').replace('AB11','AB00'));
  await assert.rejects(exportStress(root,a,file));
  assert.equal(fs.readFileSync(file,'utf8'),'keep');
  assert.equal(fs.readdirSync(root).some(f=>f.startsWith('.task-')),false);
  cp.forgetReview(root,task.id);
  assert.deepEqual(await cp.readRound(root,task,1),[]);
});
