'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {field,packet}=require('./helpers/perfetto-sample.cjs');
const {createTraceService}=require('../electron/lib/performance-trace.cjs');
const {createHandoffBroker}=require('../electron/lib/ai-analysis-handoff.cjs');
const {createEvidenceBasketStore}=require('../electron/lib/ai-evidence-basket-store.cjs');
const {createAiWorkspaceService}=require('../electron/lib/ai-workspace-service.cjs');
const {runWorkspaceJob,cleanupWorkspaceProcessor,createWorkerReportStore}=require('../electron/lib/ai-workspace-processor.cjs');
const {analysisMessages}=require('../electron/lib/analysis-language.cjs');
const {prepareBody}=require('../electron/lib/ai-outbound-policy.cjs');

const total=600000,first=20000000;
// All timestamps use seven-byte varints. Reuse one frame pair template and
// one output block instead of allocating hundreds of thousands of packets.
async function writeTrace(file){
  const fd=await fs.open(file,'wx');
  const prefix=packet(first,2,field(1,Buffer.concat([field(1,11),field(3,'PRIVATE.thread')])));
  const start=packet(first,76,field(4,Buffer.concat([field(1,1),field(4,11),field(6,1)])));
  const end=packet(first,76,field(5,field(1,1)));
  const stride=start.length+end.length;
  const block=Buffer.allocUnsafe(2048*stride);
  function timestamp(at,time){
    let value=time*1e6;
    for(let n=0;n<6;n++){block[at+n]=(value%128)|128;value=Math.floor(value/128);}
    block[at+6]=value;
  }
  try{
    await fd.writeFile(prefix);
    for(let base=0;base<total;base+=2048){
      const rows=Math.min(2048,total-base);
      for(let i=0;i<rows;i++){
        const at=stride*i,when=first+(base+i)*64,last=base+i===total-1;
        start.copy(block,at);
        end.copy(block,at+start.length);
        if(last)block[at+start.length-1]=4;
        timestamp(at+3,when);
        timestamp(at+start.length+3,when+(last?777:48));
      }
      await fd.writeFile(block.subarray(0,rows*stride));
    }
  }finally{await fd.close();}
  return n=>prefix.length+(n-1)*stride;
}

function outgoing({systemPrompt,userContent}){
  const messages=analysisMessages(systemPrompt,[],userContent);
  const {body}=prepareBody(JSON.stringify({model:'fixture',stream:false,max_tokens:3000,messages}),
    {contentFormat:'workspace-json'});
  assert.doesNotMatch(body,/PRIVATE|\.pftrace|events\.bin/);
  return JSON.parse(JSON.parse(body).messages.find(m=>m.role==='user').content);
}

test('Perfetto >20 MiB and >64 requests: every anomaly reaches the approved analysis once, never a partial result',async t=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'trace-batches-'));
  const library=path.join(root,'library'),file=path.join(root,'PRIVATE.pftrace');
  const traces=createTraceService({root:library,device:{},parse:assert.fail});
  const owner={isDestroyed:()=>false};
  const broker=createHandoffBroker({
    getOwner:()=>owner,publish:()=>{},
    freeze:(args,options)=>runWorkspaceJob('freeze',args,options),
    readReference:(ref,options)=>traces.aiContext(ref,options),
    basket:createEvidenceBasketStore({filename:path.join(root,'basket.json')}),
  });
  t.after(async()=>{
    broker.cleanup();
    await traces.cleanup();
    await cleanupWorkspaceProcessor();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  const offset=await writeTrace(file);
  const report=await traces.importTrace('frames',()=>file);
  assert.deepEqual(report.summary.anomalyCounts,{frame:total-1,drop:1});
  const reference={kind:'perfetto',id:report.id,digest:report.digest};
  const {handoffId}=await broker.createFromRenderer({reference});
  const entry=broker.get(handoffId);
  assert.equal(entry.truncated,false);
  assert.ok(entry.bytes<128*1024);
  assert.ok(entry.lineCount<=2000);
  const caseId=randomUUID();
  let seen=0,parts=0,merges=0,attempts=0,interrupt=true,checkError;
  const progress=[];
  const recent=createWorkerReportStore({directory:path.join(root,'recent'),recent:true});
  const workspace=createAiWorkspaceService({
    recent,
    onProgress:value=>progress.push(value),
    processor:runWorkspaceJob,membership:async()=>({activated:true,scope:'vip'}),
    resolveBasket:broker.resolveBasket,client:assert.fail,
    batchClient:async requests=>{
      attempts++;
      if(interrupt)await workspace.call('cancel',{caseId});
      try{
        assert.ok(requests.length<=16);
        return requests.map(request=>{
          const payload=outgoing(request);
          if(!interrupt&&payload.perfetto){
            assert.equal(payload.perfetto.part,++parts);
            assert.equal(payload.perfetto.first,seen+1);
            assert.equal(payload.perfetto.total,total);
            const data=payload.evidence[0];
            assert.ok(data.text.startsWith('[L'+(parts+1)+'] '));
            for(const row of data.text.slice(data.text.indexOf(' ')+1).split(';')){
              const n=++seen;
              const expected='A'+n+(n===total?',drop,':',frame,')+((n-1)*64)+
                (n===total?',777,11,':',48,11,')+offset(n)+(n===total?',drop':',frame');
              assert.equal(row,expected);
            }
            assert.equal(payload.perfetto.last,seen);
          }else if(!interrupt){
            merges++;
            assert.ok(payload.partialResults.length>1&&payload.partialResults.length<=32);
          }
          return {ok:true,text:JSON.stringify({summary:'Mocked',findings:[],hypotheses:[],limitations:[],nextSteps:[]})};
        });
      }catch(error){checkError=error;throw error;}
    },
  });
  t.after(()=>workspace.dispose());
  const collect=()=>workspace.call('collect',{caseId,mode:'analysis',question:entry.question,
    basketRevision:entry.basketRevision,basketItemIds:[handoffId]});
  const collected=await collect();
  assert.equal(collected.ok,true,collected.error);
  const {preview}=collected;
  const header=JSON.parse(preview.entries[0].text.split('\n')[0].slice(5));
  assert.equal(header.scope,'perfetto-batches');
  assert.equal(header.total,total);
  assert.ok(header.bytes>20*1024*1024&&header.parts>64);
  assert.ok(Buffer.byteLength(JSON.stringify(preview))<128*1024);
  const {sampleAnalysis}=require('../electron/lib/ai-analysis-scope.cjs');
  const {perfettoPlan}=require('../electron/lib/ai-perfetto-batches.cjs');
  const scope=await sampleAnalysis({mode:'quick',payload:{evidence:preview.entries},trace:perfettoPlan(preview.entries),
    rank:data=>runWorkspaceJob('rank-evidence',data)});
  assert.deepEqual(scope.coverage,{scope:'quick',included:36,total,groups:{frame:total-1,drop:1}});
  assert.match(scope.payload.evidence[0].text,/A600000,drop,/);
  assert.equal(scope.payload.evidence[0].perfetto.offsetUnit,'byte');
  assert.doesNotMatch(JSON.stringify(scope.payload),/PRIVATE|\.pftrace|events\.bin/);
  const args={caseId,previewId:preview.id,streamId:randomUUID()};
  assert.equal((await workspace.call('analyze',args)).ok,false);
  assert.equal(attempts,0);
  args.consent=true;
  const cancelled=await workspace.call('analyze',args);
  if(checkError)throw checkError;
  assert.equal(cancelled.cancelled,true,cancelled.error);
  assert.equal(cancelled.turn,undefined);
  assert.equal(attempts,1);
  assert.deepEqual(progress.map(p=>p.phase),['analyzing']);
  progress.length=0;
  args.streamId=randomUUID();
  interrupt=false;
  const completed=await workspace.call('analyze',args);
  if(checkError)throw checkError;
  assert.equal(completed.ok,true,completed.error);
  assert.equal(parts,header.parts);
  assert.equal(seen,total);
  assert.ok(completed.recentItem,completed.historyWarning);
  const stored=await recent.load(completed.recentItem.id);
  assert.equal(stored.preview.entries[0].text,preview.entries[0].text);
  assert.equal((await recent.list()).length,1);
  assert.ok(merges>1);
  const totalBatches=Math.ceil(header.parts/8);
  assert.ok(progress.every(p=>p.totalBatches===totalBatches&&p.streamId===args.streamId));
  assert.deepEqual(progress.filter(p=>p.phase==='analyzing').map(p=>p.currentBatch),
    Array.from({length:totalBatches},(_,i)=>i+1));
  assert.ok(progress.some(p=>p.phase==='summarizing'));
  assert.deepEqual(progress.slice(-2).map(p=>p.phase),['finalizing','validating']);
  t.diagnostic(JSON.stringify({parts,merges,seen,bytes:header.bytes,previewBytes:Buffer.byteLength(JSON.stringify(preview))}));

  // A corrupt final block must prevent even the first network request.
  const before=attempts;
  const dir=path.join(library,'.trace-ai-'+entry.provenance.binding);
  await fs.truncate(path.join(dir,'events.bin'),header.bytes-1);
  const fresh=await collect();
  assert.equal(fresh.ok,true,fresh.error);
  const changed=await workspace.call('analyze',{...args,previewId:fresh.preview.id});
  assert.equal(changed.ok,false);
  assert.equal(changed.turn,undefined);
  assert.equal(attempts,before);
});
