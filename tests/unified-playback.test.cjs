const {test}=require('node:test');
const assert=require('node:assert/strict');
const {playback,buildPackage,readPackage}=require('../electron/lib/unified-playback.cjs');
const source={clip:{id:'qa',runId:'run',round:37,mono:31e3,stepId:'step',beforeMs:30000,afterMs:15000},missing:0,
  events:[{source:'protocol',round:36,runId:'run',mono:2e3,tx:{tx:'FF'}},
    {source:'log',mono:29000,text:'before',line:2},
    {source:'protocol',round:37,runId:'run',stepId:'step',transactionId:'TX37',mono:31000,
      tx:{medium:'rs232',tx:'AA',ack:'AB',rx:'AC',actual:'17',expected:'20',status:'failed'}},
    {source:'log',kind:'reboot',mono:31500,text:'boot'}, {source:'log',sourceAt:100,text:'no calibration'}]};
test('AC16-1 same round, no adjacent transaction, stable raw source references',()=>{
  const p=playback(source);
  assert.equal(p.events.length,4);
  assert.equal(p.events[1].transactionId,'TX37');
  assert.equal(p.events[1].tx.actual,'17');
  assert.equal(p.events[1].tx.expected,'20');
  assert.equal(p.events[1].offsetMs,30000);
  assert.ok(p.missing.includes('screen'));
});
test('AC16-1 real ZIP opens the same offline reference twice without new files',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path');
  const {exportArtifact}=require('../electron/lib/artifact-export.cjs');
  const {openEvidenceReview}=require('../electron/lib/evidence-review.cjs');
  const temp=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'review-fixture-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const rootPath=path.join(temp,'src'),file=path.join(temp,'evidence.zip');
  await fs.mkdir(rootPath);
  for(const [name,data] of buildPackage(source))await fs.writeFile(path.join(rootPath,name),data);
  await exportArtifact({type:'flight',rootPath,title:'flight'},file);
  const refs=[];
  for(let i=0;i<2;i++){
    const reader=await openEvidenceReview(file);
    try{
      const event=reader.metadata.timeline.events.find(e=>e.round===37);
      refs.push(event.proofRef);
      assert.match(event.detail,/actual: 17/);
      assert.equal(event.references[0].line,1);
      assert.match((await reader.readEventSource(event,event.references[0])).text,/TX37/);
    }finally{await reader.close();}
  }
  assert.equal(refs[0],refs[1]);
  assert.equal((await fs.readdir(temp)).length,2);
});
test('AC16-2 isolated clock and segment after reboot',()=>{
  const p=playback(source);
  assert.equal(p.events.at(-1).offsetMs,null);
  assert.notEqual(p.events[0].segment,p.events[2].segment);
});
test('AC16-3 offline roundtrip, corruption isolated and unsafe paths rejected',async()=>{
  const files=buildPackage(source);
  const open=()=>readPackage(new Map([...files].map(([n,x])=>['evidence/'+n,{bytes:x.length}])),async n=>files.get(n.slice(9)));
  const result=await open();
  assert.equal(result.events.length,4);
  assert.equal((await open()).events[1].proofRef,result.events[1].proofRef);
  files.set('protocol.jsonl',Buffer.from('tampered'));
  const corrupt=await open();
  assert.equal(corrupt.partial,true);assert.ok(corrupt.events.some(e=>e.source==='logs'));
  const manifest=JSON.parse(files.get('index.json'));
  manifest.files[0].name='../outside';
  files.set('index.json',Buffer.from(JSON.stringify(manifest)));
  await assert.rejects(open);
});
