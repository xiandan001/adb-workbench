const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const { fixture }=require('../scripts/bench-stress-review.cjs');
const quality=()=>require('../electron/lib/quality-trends.cjs');
const rules={revision:1,minRate:99,minSamples:500};
function temp(t){
  const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'awb-quality-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(root)),base);
    assert.ok(path.basename(root).startsWith('awb-quality-'));
    fs.rmSync(root,{recursive:true,force:true});
  });
  return root;
}
const generate=(root,n,count,failures,firmware='v'+n,station='bench-A')=>{
  const row=fixture(root,n,count,failures);
  row.comparisonContext={...row.comparisonContext,firmware,stationId:station};
  return row;
};

test('AC10-1/2: 3×1000 actual committed rounds, first gate breach links to original round and replies',async t=>{
  const {qualityTrends}=quality(),root=temp(t);
  const records=[generate(root,1,1000,1),generate(root,2,1000,5),generate(root,3,1000,32)];
  const original=JSON.stringify(records);
  const result=await qualityTrends({root,records,anchor:records[2],rules,axis:'firmware'});
  assert.deepEqual(result.groups.map(g=>g.rate),[99.9,99.5,96.8]);
  assert.deepEqual(result.groups.map(g=>g.decision),['pass','pass','block']);
  assert.deepEqual(result.groups.map(g=>g.failed),[1,5,32]);
  assert.equal(result.firstBreach.taskId,records[2].id);
  const {navigate,archiveFor}=require('../electron/lib/task-round-actions.cjs');
  const page=await navigate(records[2],archiveFor(root,records[2],require('../electron/lib/task-stress-checkpoint.cjs')),
    {round:result.firstBreach.round,direction:'jump'});
  assert.ok(page.rows[0].transactions.some(tx=>tx.commandId==='read' && tx.expected==='20' && tx.actual==='17' && tx.rx==='AB11'));
  assert.ok(result.groups.every(g=>g.flags.includes('intermittent')));
  assert.equal(result.groups[2].timeoutCount,16);
  assert.equal(result.groups[2].missingLatency,16);
  assert.equal(result.groups[2].latencySamples,1984);
  assert.equal(result.groups[2].p95,80);
  assert.equal(JSON.stringify(records),original);
});

test('AC10-2: incomplete, too few or conflicting inputs cannot pass; hard blocker precedes review',()=>{
  const {decide}=quality();
  const point={success:50,actual:50,failed:0,cancelled:0,uncovered:0,issues:[]};
  assert.equal(decide(point,rules).decision,'review');
  assert.equal(decide({...point,uncovered:950},{...rules,minSamples:1}).decision,'review');
  assert.equal(decide({...point,hardBlock:true},rules).decision,'block');
  assert.equal(decide({...point,issues:['missing']},{...rules,minSamples:1}).decision,'review');
  assert.equal(decide({...point,actual:10000,success:9899,failed:101},rules).decision,'block');
});

test('AC10-3: same firmware split by stations, command denominator and missing RX; cancelled retest kept separate',async t=>{
  const {qualityTrends}=quality(),root=temp(t);
  const a=generate(root,1,10,1,'v1','A'),b=generate(root,2,10,4,'v1','B');
  const retest=generate(root,3,10,0,'v1','A');
  retest.interrupted=true;
  const result=await qualityTrends({root,records:[a,b,retest],anchor:b,rules:{...rules,minSamples:5},axis:'station',command:'status'});
  assert.equal(result.groups.length,2);
  assert.deepEqual(result.groups.map(group=>group.actual),[10,10]);
  assert.equal(result.groups[1].rate,80);
  assert.equal(result.groups[1].latencySamples,8);
  assert.equal(result.groups[1].missingLatency,2);
  assert.equal(result.groups[1].p50,80);
  assert.equal(result.excluded[0].taskId,retest.id);
});

test('stored gate revisions are immutable, stale and invalid updates rejected',async t=>{
  const {createQualityPolicy}=quality(),directory=temp(t);
  const storage=createQualityPolicy(directory);
  const initial=await storage.read();
  const next=await storage.save({...initial,minSamples:600});
  assert.equal(next.revision,initial.revision+1);
  assert.equal((await createQualityPolicy(directory).read()).minSamples,600);
  await assert.rejects(storage.save({...initial,minSamples:12}));
  await assert.rejects(storage.save({...next,minRate:120}));
  await assert.rejects(storage.save({...next,minSamples:0}));
  assert.equal((await storage.read(1)).minSamples,500);
});

test('baseline and trend points distinguish new, persistent, recovered and uncovered commands',async t=>{
  const {qualityTrends}=quality(),root=temp(t);
  const records=[0,1,2,0].map((n,i)=>generate(root,i+1,10,n));
  const args={root,records,anchor:records[0],rules:{...rules,minSamples:10}};
  const result=await qualityTrends(args);
  assert.ok(result.groups[1].flags.includes('new'));
  assert.ok(result.groups[2].flags.includes('persistent'));
  assert.ok(result.groups[3].flags.includes('recovered'));
  const uncovered=await qualityTrends({...args,command:'unknown'});
  assert.ok(uncovered.groups.every(group=>group.actual===0 && group.rate===null && group.uncovered===10 && group.decision==='review'));
});

test('trend chart click reads the selected source only and renders the stored transaction',async()=>{
  const {transformWithOxc}=await import('vite');
  const source=fs.readFileSync('src/components/TaskQualityTrends.jsx','utf8').replace(/^import .*;\r?\n/gm,'')
    .replace('export default function TaskQualityTrends','function TaskQualityTrends');
  const jsx=await transformWithOxc(source+'\nglobalThis.draw=TaskQualityTrends;','TaskQualityTrends.jsx',{jsx:{runtime:'classic'}});
  const {tr}=await import('../src/shared/i18n.js');
  const state=[],calls=[];
  let index;
  const record={id:'task-818-abc',mode:'stress',scriptName:'fixture'};
  const point={key:'v3',rate:96.8,actual:1000,failed:32,flags:['intermittent'],decision:'block',checks:{},runs:[],
    firstFailure:{taskId:record.id,round:25,targetIndex:0,stepId:'volume'}};
  const api={
    taskQualityReport:async()=>({ok:true,report:{groups:[point],rules,commands:[],excluded:[]}}),
    taskRoundReview:async args=>{
      calls.push(args);
      return {ok:true,review:{rows:[{targetIndex:0,steps:[],transactions:[{rx:'AB11'}]}]}};
    }
  };
  function createElement(type,props,...children){
    return typeof type==='function'?type(props):{type,props:props || {},children:children.flat(Infinity)};
  }
  const sandbox={tr,useLocale:()=>{},window:{electronAPI:api},React:{createElement},
    FirmwareBisect:()=>null,QualityRelease:()=>null,SelectMenu:()=>null,isDarkTheme:()=>false,
    WireEvidence:({transactions})=>transactions[0].rx,
    useState(initial){
      const i=index++;
      if(!(i in state)) state[i]=initial;
      return [state[i],value=>{state[i]=typeof value==='function'?value(state[i]):value;}];
    }
  };
  require('node:vm').runInNewContext(jsx.code,sandbox);
  const draw=()=>{index=0;return sandbox.draw({record,history:[record],theme:{button:{}}});};
  const buttons=[];
  function text(node) {
    if(typeof node!=='object' || node===null) return node??'';
    if(node.type==='button') buttons.push(node);
    return node.children.map(text).join('');
  }
  text(draw());
  await buttons.find(item=>item.children.includes('查看趋势')).props.onClick();
  assert.match(text(draw()),/96.8%/);
  buttons.find(item=>item.props.title==='v3' && item.props['aria-pressed']).props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual({...calls[0]},{taskId:record.id,direction:'jump',round:25});
  assert.match(text(draw()),/AB11/);
});

test('isolated worker reads trusted history; exported Excel pins the observed numbers and rule revision',async t=>{
  const directory=temp(t),file=path.join(directory,'trends.xlsx');
  const {createQualityService}=require('../electron/lib/quality-trends-service.cjs');
  const cp=require('../electron/lib/task-stress-checkpoint.cjs');
  const root=path.join(directory,cp.ROOT);
  const store=require('../electron/lib/task-history-store.cjs').createTaskHistoryStore(directory,cp.atomicJson);
  const a=generate(root,1,12,0),b=generate(root,2,12,4);
  store.write([b,a]);
  const snapshot=fs.readFileSync(path.join(directory,'task-center-history.json'));
  const owner={mainFrame:{},isDestroyed:()=>false};
  const service=createQualityService({directory,root,saveDialog:async()=>({filePath:file})});
  await assert.rejects(service.report({taskId:'../outside',axis:'firmware'},owner));
  const result=await service.report({taskId:b.id,axis:'firmware'},owner);
  assert.equal(result.report.groups.length,2);
  assert.equal(result.report.groups[0].decision,'review');
  await service.save({...rules,minSamples:10});
  await assert.rejects(service.exportReport(result,{}));
  await service.exportReport(result,owner);
  const zip=await require('../electron/lib/evidence-zip.cjs').openEvidenceZip(file);
  try{
    const sheet=async id=>{
      const chunks=[];
      await zip.stream('xl/worksheets/sheet'+id+'.xml',bytes=>chunks.push(bytes));
      return Buffer.concat(chunks).toString('utf8');
    };
    assert.match(await sheet(1),/<v>500<\/v>/);
    assert.match(await sheet(2),/review/);
    assert.match(await sheet(3),/task-802-abc/);
  }finally{await zip.close();}
  const revised=await service.report({taskId:b.id,axis:'firmware'},owner);
  assert.deepEqual(revised.report.groups.map(g=>g.decision),['pass','block']);
  assert.equal(revised.report.rules.revision,2);
  assert.deepEqual(fs.readFileSync(path.join(directory,'task-center-history.json')),snapshot);
});
