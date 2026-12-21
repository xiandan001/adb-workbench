'use strict';
const {createHash}=require('node:crypto');
const {metrics}=require('./task-stress-review.cjs');
const {decide}=require('./quality-trends.cjs');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const present=value=>typeof value==='string'&&!!value.trim()&&value.length<=512;

function identity(record){
  const ctx=record?.comparisonContext;
  const run=record?.deviceRuns?.length===1?record.deviceRuns[0]:null;
  if(!run||ctx?.protocolOnly||!present(run.product)||!present(run.displayBuild))return null;
  const serial=run.comparisonIdentity?.roSerialno||run.comparisonIdentity?.roBootSerialno||
    run.comparisonIdentity?.androidId||run.comparisonIdentity?.harmonyUdid;
  const channel=String(run.deviceId||'').startsWith('hdc:')?'hdc':String(run.deviceId||'').includes(':')?'wifi':'usb';
  const comparable=[record.scriptHash,record.inputHash,record.stressPolicyHash,record.scriptId,run.hardware,serial,ctx?.stationId]
    .every(present) && !record.simulated && record.source!=='simulated' && !ctx?.simulated;
  return {product:run.product,build:run.displayBuild,hardware:run.hardware||'',station:ctx?.stationId||'',
    device:serial?digest([serial,run.comparisonIdentity?.androidId,run.comparisonIdentity?.roBootSerialno]).slice(0,16):'',channel,
    coverage:{scriptHash:digest([record.scriptHash,record.targetPlatform]),inputHash:digest([record.inputHash,ctx?.parameters]),
      stressPolicyHash:digest([record.stressPolicyHash,ctx?.policy,ctx?.rules,ctx?.protocol,ctx?.ruleVersion])},
    conditions:comparable?digest([record.scriptId,record.scriptHash,record.inputHash,record.stressPolicyHash,run.hardware,
      run.product,channel,ctx.policy,ctx.rules,ctx.parameters,ctx.serial,ctx.protocol,ctx.ruleVersion,ctx.ipMode,ctx.asset,record.targetPlatform]):''};
}

// Matrix controls differ on exactly one measured axis. A correlation, not a
// root-cause claim. Index by all fixed variables rather than comparing N² pairs.
function matrix(rows){
  const axes=['station','build','device'];
  const controls=new Map();
  const peers=new Map();
  const key=(row,axis)=>JSON.stringify([axis,row.conditions,...axes.filter(other=>axis!==other).map(other=>row[other])]);
  for(const row of rows){
    if(!row.conditions||row.decision!=='pass')continue;
    const common=JSON.stringify([row.conditions,row.build]);
    const variants=peers.get(common)||[];
    if(variants.length<2&&!variants.some(other=>other.device===row.device))variants.push(row);
    peers.set(common,variants);
    for(const axis of axes){
      const id=key(row,axis);
      const values=controls.get(id)||[];
      if(values.length<2&&!values.some(item=>item[axis]===row[axis]))values.push(row);
      controls.set(id,values);
    }
  }
  return rows.map(row=>{
    const counterparts=[];
    if(row.conditions&&row.decision!=='pass')for(const axis of axes){
      const alternative=controls.get(key(row,axis))?.find(other=>other[axis]!==row[axis]);
      if(alternative)counterparts.push({axis,taskId:alternative.taskId});
    }
    // Two independently connected stations can be retested in one run.
    // Label the extra changing axis rather than presenting causal evidence.
    if(row.conditions&&row.decision!=='pass'&&!counterparts.some(item=>item.axis==='device')){
      const other=peers.get(JSON.stringify([row.conditions,row.build]))?.find(sample=>sample.device!==row.device);
      if(other)counterparts.push({axis:'combined',taskId:other.taskId});
    }
    return {...row,counterparts};
  });
}

function coverageGaps(cells,build){
  // Coverage compares the test definition, not which station ran it. A
  // replacement is proposed only for a passing sample on the same hardware.
  const scope=row=>JSON.stringify([row.scriptId,row.hardware]);
  const key=row=>JSON.stringify([scope(row),row.coverage||row.conditions]);
  const current=new Map(),covered=new Set(),prior=new Map();
  for(const row of cells){
    if(row.build===build){
      covered.add(key(row));
      if(!current.has(scope(row)))current.set(scope(row),row);
    }else if(!prior.has(key(row)))prior.set(key(row),row);
  }
  const absent=new Map(),changes=[];
  for(const [id,row] of prior){
    if(covered.has(id))continue;
    const target=current.get(scope(row));
    if(!target){absent.set(scope(row),row.name);continue;}
    const fields=Object.keys(row.coverage||{}).filter(k=>row.coverage[k]!==target.coverage?.[k]);
    changes.push({sourceId:row.taskId,targetId:target.taskId,name:row.name,fields});
  }
  return {absent:[...absent.values()],changes};
}

function productReport({rows,product,build,rules,ignored=0}){
  const history=[...rows].sort((a,b)=>b.at-a.at||a.taskId.localeCompare(b.taskId));
  const latest=new Map();
  for(const row of history){
    const key=row.conditions?JSON.stringify([row.build,row.station,row.device,row.conditions]):row.taskId;
    if(!latest.has(key))latest.set(key,row);
  }
  const cells=matrix([...latest.values()]);
  const included=cells.filter(row=>row.build===build);
  const {absent,changes}=coverageGaps(cells,build);
  const missing=absent.concat(changes.map(change=>change.name));
  const blockers=included.filter(row=>row.decision==='block');
  const review=included.filter(row=>row.decision==='review');
  const currentDecision=blockers.length?'block':review.length||absent.length||!included.length||ignored?'review':'pass';
  const decision=currentDecision==='pass'&&changes.length?'review':currentDecision;
  const key=digest([product,build,rules,history,ignored]);
  return {product,build,key,cells,missing,absent,changes,ignored,rules,decision,currentDecision,counts:{scripts:new Set(included.map(row=>row.scriptId)).size,
    pass:included.length-blockers.length-review.length,blocked:blockers.length,review:review.length,older:history.length-cells.length}};
}

// Only invoked in the quality worker. One journal at a time, using the same
// round-integrity audit and policy as the per-script trend.
async function collectProduct({records,detail,root,anchor,rules}){
  const selected=identity(anchor);
  if(!selected)return {unavailable:true};
  const rows=[];
  let ignored=0;
  for(const item of records){
    if(item.mode!=='stress'||!item.stressSummary)continue;
    let record;
    try{record=detail(item);}catch{ignored++;continue;}
    const info=identity(record);
    if(!info){
      if(record?.deviceRuns?.some(run=>run.product===selected.product))ignored++;
      continue;
    }
    if(info.product!==selected.product)continue;
    const stats={actual:0,success:0,failed:0,cancelled:0,uncovered:0,issues:[],hardBlock:!!(record.hardBlock||record.stressSummary?.hardBlock)};
    let firstFailure;
    try{
      const evidence=await metrics(root,record,row=>{
        stats.actual++;
        if(['success','failed','cancelled'].includes(row.status))stats[row.status]++;
        if(row.status==='failed'&&!firstFailure)firstFailure={taskId:record.id,round:row.index,targetIndex:row.targetIndex,
          stepId:row.steps?.find(step=>step.status==='failed')?.id};
        if(row.warnings?.some(w=>w.fail&&['crash','anr','hardBlock'].includes(w.type)))stats.hardBlock=true;
      });
      stats.issues=evidence.baselineIssues;
    }catch{stats.issues=['incomplete'];}
    const planned=record.comparisonContext?.planned;
    stats.uncovered=Math.max(0,(planned||0)-stats.actual);
    const complete=Number.isSafeInteger(planned)&&planned>0&&planned===stats.actual&&info.conditions&&
      !stats.issues.length&&Number.isFinite(Date.parse(record.startedAt));
    const decision=!complete?'review':stats.failed||stats.hardBlock?'block':decide(stats,rules).decision;
    rows.push({...info,taskId:record.id,scriptId:record.scriptId,name:record.scriptName||record.scriptId,
      at:Date.parse(record.startedAt)||0,decision,actual:stats.actual,failed:stats.failed,
      uncovered:stats.uncovered+stats.cancelled,firstFailure});
  }
  return productReport({rows,product:selected.product,build:selected.build,rules,ignored});
}

module.exports={collectProduct,identity,productReport,matrix};
