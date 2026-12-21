const {createHash,randomUUID}=require('node:crypto');
const {redactWorkspaceText}=require('./ai-workspace-redaction.cjs');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain=(v,n=400)=>redactWorkspaceText(String(v??'').slice(0,n)).replace(/((?:token|password|secret|api.key)\s*[:=]\s*)\S+/gi,'$1***').replace(/[\x00-\x1f\x7f]/g,' ');
const validId=v=>typeof v==='string'&&/^[\w.-]{1,100}$/.test(v);
const invalid=()=>{throw Error('LINK_INVALID');};

function report(run,rows,ref){
  const ctx=run.comparisonContext||{};
  const devices=run.deviceRuns?.map(row=>row.comparisonIdentity);
  const verified=!!ctx.asset||devices?.length>0&&devices.every(d=>d&&Object.keys(d).some(k=>k!=='transport'&&d[k]));
  const conditions=verified&&run.scriptHash&&(!run.inputFileCount||run.inputHash)?
    digest([run.scriptHash,run.inputHash,run.stressPolicyHash,ctx.asset,ctx.stationId,ctx.revision,ctx.protocol,ctx.labScope,devices]):null;
  const cases=[];
  for(const row of rows){
    for(const step of row.steps||[]){
      const transactions=(row.transactions||[]).filter(tx=>tx.stepId===step.id);
      const tx=transactions.find(t=>t.role==='readback'||['timeout','fail','failed'].includes(t.status))||transactions[0];
      const confirmed=!['acknowledged','unverified'].includes(step.rs232Outcome)&&
        (!tx||!['unverified','acknowledged','accepted'].includes(tx.status));
      const status=step.status==='failed'?'fail':step.status==='success'&&confirmed?'pass':'unknown';
      const caseId=digest([run.scriptId||run.scriptHash,row.targetIndex,step.id]).slice(0,24);
      cases.push({caseId,stepId:plain(step.id),title:plain(step.label),round:row.index,status,
        detail:plain(step.error),expected:plain(tx?.expected),actual:plain(tx?.actual),tx:plain(tx?.tx),ack:plain(tx?.ack),rx:plain(tx?.rx),
        evidence:[run.id,row.targetIndex,row.index,step.id].join(':'),screenshot:step.artifacts?.length?'task-step':null});
    }
  }
  const totals={pass:0,fail:0,unknown:0};
  for(const c of cases)totals[c.status]++;
  return {schemaVersion:1,runId:run.id,parentRunId:run.parentTaskId||null,stationId:ctx.stationId,labScope:ctx.labScope,
    project:plain(ref.project),revision:plain(ref.revision),
    build:plain(ref.build),sha256:plain(ref.sha256),model:plain(run.deviceRuns?.[0]?.model||ctx.model),conditions,cases,totals};
}
function linkStatus(before,after,index=0){
  if(!before.conditions||before.conditions!==after.conditions||before.project!==after.project)return 'unknown';
  const a=before.cases[index];
  const b=after.cases.find(c=>c.caseId===a?.caseId&&c.round===a.round);
  if(!a||!b||[a,b].some(c=>!['pass','fail'].includes(c.status)))return 'unknown';
  if(b.status==='fail')return a.status==='fail'?'persistent':'new';
  return a.status==='fail'?'recovered':'unchanged';
}
const xml=v=>String(v).replace(/[&<>"]/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[k]));
function junit(data){
  const cases=data.cases.map(c=>{
    const message=xml(c.detail||[c.expected,c.actual].join(' / '));
    const child=c.status==='unknown'?'<skipped/>':c.status==='fail'?'<failure message="'+message+'"/>':'';
    return '<testcase classname="'+c.caseId+'" name="'+xml(c.title)+' #'+c.round+'">'+child+'<system-out>'+xml(c.evidence)+'</system-out></testcase>';
  });
  const properties=['project','build','sha256','revision','conditions','runId'].map(k=>'<property name="'+k+'" value="'+xml(data[k]||'')+'"/>');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="'+xml(data.runId)+'" tests="'+cases.length+'" failures="'+data.totals.fail+'" skipped="'+data.totals.unknown+'"><properties>'+properties.join('')+'</properties>'+cases.join('\n')+'</testsuite>';
}

function connectors({queue,authorized,find,submit,initial,persist=()=>{}}){
  let db=initial||{jobs:[],links:[]},tail=Promise.resolve();
  const drafts=new Map();
  const save=async next=>{await persist(next);db=next;};
  const serial=fn=>{
    const result=tail.then(fn);
    tail=result.catch(()=>{});
    return result;
  };
  function ingest(event,rule){
    return serial(async()=>{
      if(!rule?.enabled||!validId(rule.project)||!validId(rule.build)||!/^[a-f0-9]{64}$/.test(rule.sha256)||
        !/^[a-f0-9]{40,64}$/.test(rule.revision)||['project','revision','build','sha256'].some(k=>rule[k]!==event[k])||
        !authorized?.(rule))invalid();
      const runKey=digest([rule.organization,rule.project,rule.build,rule.revision,rule.sha256,rule.stationId,rule.scriptId]);
      const seen=db.jobs.find(j=>j.runKey===runKey);
      if(seen)return seen;
      const result=await queue({organization:rule.organization,project:rule.project,stationId:rule.stationId,revision:rule.stationRevision,
        runKey,scriptId:rule.scriptId,approvedBy:rule.approvedBy});
      if(!result.ok)invalid();
      const row={...result,runKey,build:rule.build,project:rule.project};
      await save({...db,jobs:[...db.jobs,row]});
      return row;
    });
  }
  function draft(data,index){
    const item=data.cases[index];
    if(item?.status!=='fail'||!validId(data.project))invalid();
    const fingerprint=digest([data.project,item.caseId,item.expected,item.actual,data.model]);
    const body={nonce:randomUUID(),project:data.project,runId:data.runId,build:data.build,revision:data.revision,
      conditions:data.conditions,model:data.model,fingerprint,...item};
    drafts.clear();
    drafts.set(body.nonce,{hash:digest(body),expires:Date.now()+300000});
    return body;
  }

  function confirm(body,assertScope=()=>{}){
    return serial(async()=>{
      assertScope();
      const check=drafts.get(body.nonce);
      drafts.delete(body.nonce);
      if(!check||Date.now()>check.expires||digest(body)!==check.hash)invalid();
      const {fingerprint,project,runId,evidence,conditions}=body;
      const local=db.links.find(l=>l.project===project&&l.fingerprint===fingerprint);
      let issue=local?.issue||await find(project,fingerprint);
      assertScope();
      const existing=!!issue;
      if(!issue){
        if(local?.pending)throw Error('LINK_PENDING');
        const pending={project,fingerprint,runId,evidence,conditions,pending:true};
        await save({...db,links:[...db.links,pending]});
        assertScope();
        try{issue=await submit(body);}catch{assertScope();issue=await find(project,fingerprint);}
        assertScope();
        if(!issue)throw Error('LINK_PENDING');
      }
      if(!validId(issue))invalid();
      const link={project,fingerprint,issue,runId,evidence,conditions};
      const links=db.links.filter(l=>l.fingerprint!==fingerprint||(!l.pending&&l.runId!==runId));
      await save({...db,links:[...links,link]});
      return {...link,existing};
    });
  }
  function associate(entry){
    return serial(async()=>{
      if(!validId(entry.project)||!validId(entry.issue))invalid();
      const link={project:entry.project,issue:entry.issue,runId:entry.runId,evidence:entry.evidence,
        status:entry.status,parent:entry.parent,conditions:entry.conditions};
      const links=db.links.filter(l=>l.pending||l.project!==entry.project||l.issue!==entry.issue||l.runId!==entry.runId);
      await save({...db,links:[...links,link]});
      return link;
    });
  }
  return {ingest,draft,confirm,associate,links:project=>db.links.filter(l=>l.project===project)};
}
module.exports={report,linkStatus,junit,connectors};
