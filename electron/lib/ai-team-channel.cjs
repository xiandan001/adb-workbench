'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { importBrief, exportBrief } = require('./ai-team-knowledge.cjs');
const { UUID } = require('./ai-workspace-history.cjs');
const { tr } = require('./localization.cjs');

const deny = () => { throw Error('LAB_DENIED'); };
const changed = () => { throw Error('LAB_CONFLICT'); };

// One isolated, opt-in collection per already-running, mutually authenticated
// hub. Never persist grants, reuse pairing approval or open another listener.
function knowledgeHub({pairs,name,now=Date.now}) {
  const grants = new Map(), items = new Map(), pending = new Set();
  const session = randomUUID();
  let revision = 0;
  const label = pair => pair ? pair.stationName + ' · ' + pair.name : name;
  const active = pair => !pair || pairs.includes(pair);
  const allowed = pair => !pair || grants.has(pair.id);
  const revoke = pair => {
    pending.delete(pair.id);
    grants.delete(pair.id);
    for (const [id,row] of items) if (row.author === pair.id) items.delete(id);
    revision++;
  };
  const snapshot = pair => {
    const owner = pair?.id || '';
    const state = {session,revision,manager:!pair,name,enabled:allowed(pair),pending:pending.has(owner)};
    if (!allowed(pair)) return state;
    if (!pair) state.members = pairs.filter(p=>grants.has(p.id)||pending.has(p.id))
      .map(p=>({id:p.id,name:label(p),enabled:grants.has(p.id)}));
    state.items = [...items.values()].reverse().map(row=>({
      id:row.id,author:row.label,name:row.name,revision:row.revision,updatedAt:row.updatedAt,
      tags:row.tags,packageName:row.packageName,version:row.version,owned:row.author===owner,
      ...(row.author===owner && {sourceId:row.sourceId, sourceRevision:row.sourceRevision}),
    }));
    return state;
  };
  function exchange(pair,input) {
    if (!active(pair) || !input || typeof input !== 'object' || Array.isArray(input))deny();
    const {action,id,version}=input;
    const author=pair?.id||'';
    if(action==='status')return snapshot(pair);
    if(input.session!==session)changed();
    if(action==='request'&&pair&&!allowed(pair)){
      if (!pending.has(author)){pending.add(author);revision++;}
    } else if (action==='leave'&&pair) revoke(pair);
    else if(!pair&&(action==='grant'||action==='revoke')){
      const member=pairs.find(p=>p.id===id);
      if (!member)deny();
      if(action==='grant'){
        if(!pending.delete(member.id))deny();
        grants.set(member.id,true);revision++;
      }else revoke(member);
    }else{
      if(!allowed(pair))deny();
      if(action==='publish'){
        if(!UUID.test(input.sourceId||'')||!Number.isSafeInteger(input.sourceRevision)||input.sourceRevision<1)deny();
        // Remote messages are not trusted reports: parse, sanitize and emit
        // only the bounded team schema. Never forward arbitrary extra fields.
        const {name:subject,report,sourceReview:review}=importBrief(input.raw);
        const raw=exportBrief({name:subject,preview:report.preview,review});
        const digest=createHash('sha256').update(raw).digest('hex');
        const old=[...items.values()].find(row=>row.author===author && row.sourceId===input.sourceId);
        if(old && old.digest===digest && old.sourceRevision===input.sourceRevision)return snapshot(pair);
        if(old ? old.revision!==version||input.sourceRevision<=old.sourceRevision : version!==0)changed();
        if(!old&&(items.size>=128 || [...items.values()].filter(row=>row.author===author).length>=50))deny();
        const next={id:old?.id||randomUUID(),author,label:label(pair),sourceId:input.sourceId,sourceRevision:input.sourceRevision,
          revision:++revision,name:subject,updatedAt:now(),digest,raw,
          tags:review.tags,packageName:review.packageName,version:review.version};
        if(old)items.delete(old.id);
        items.set(next.id,next);
      }else{
        const row=items.get(id);
        if(!row||row.revision!==version)changed();
        if(action==='read')return {session,id,version,raw:row.raw};
        if(action!=='remove'||(pair&&row.author!==author))deny();
        items.delete(id);revision++;
      }
    }
    return snapshot(pair);
  }
  return { exchange,revoke };
}

async function teamAction(input,{channel,casebook,resolveReport,assertLive,signal}) {
  const {action,session,id,version}=input;
  const request={action,session,id,version};
  if(action==='publish'){
    const report=await resolveReport({casebookId:id});
    if(report.revision!==input.sourceRevision)changed();
    request.sourceId=id;
    request.sourceRevision=report.revision;
    request.raw=exportBrief(report);
  }
  if(action==='accept')request.action='read';
  assertLive();
  let response;
  try { response=await channel(request); }
  catch {
    throw Object.assign(Error(tr('共享权限或版本已变化，请刷新团队案例。')),{safe:true,code:'AI_TEAM_CHANGED'});
  }
  assertLive();
  if(!response)return {offline:true};
  if(request.action!=='read')return {team:response};
  if(response.session!==session||response.id!==id||response.version!==version)changed();
  const {name,report,review,sourceReview}=importBrief(response.raw);
  if(action==='read')return {detail:{name,question:report.preview.question,review,verification:sourceReview.verification}};
  // Re-check the revision and live membership immediately before import.
  const fresh=await channel({action:'status'});
  assertLive();
  if(fresh?.session!==session||!fresh.enabled||!fresh.items.some(row=>row.id===id&&row.revision===version))changed();
  const item=await casebook.save(report,name,review,{signal});
  return {item,team:fresh};
}
module.exports={knowledgeHub,teamAction};
