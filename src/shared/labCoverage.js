export const profileKey = peer => JSON.stringify([peer.peerId, peer.stationId, peer.revision]);
export function tagsOf(value) {
  return [...new Set(String(value || '').split(/[,;，；\n]/).map(tag=>tag.trim().toLowerCase()).filter(Boolean))];
}

// Exact set cover over at most 12 requested capabilities. Minimize station
// count first, then the operator's time estimates; no permission is inferred.
export function planCoverage(rows, profiles, selected, scriptName, budget) {
  const goals=tagsOf(selected);
  if(!goals.length || goals.length>12 || !scriptName || !Number.isInteger(budget) || budget<1 || budget>1440) return null;
  const seen = new Set(), candidates = [];
  for (const {peer,scripts,binding} of rows) {
    if (!peer.online || !['idle','failed'].includes(peer.status) || seen.has(peer.peerId)) continue;
    seen.add(peer.peerId);
    const matches = scripts.filter(row => row.name === scriptName);
    if (matches.length!==1) continue;
    const profile = profiles[profileKey(peer)];
    const minutes = Number(profile?.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > budget) continue;
    const tags = tagsOf(profile.tags);
    const mask = goals.reduce((bits,tag,i)=>tags.includes(tag)?bits|(1<<i):bits,0);
    if (!mask) continue;
    const script=matches[0];
    const target = {peerId:peer.peerId,stationId:peer.stationId,revision:peer.revision,scriptId:script.scriptId,digest:script.digest};
    candidates.push({target,mask,binding,minutes,name:peer.name,hint:script.hint,automatic:!!(peer.autoRun&&script.automatic),
      covers:goals.filter((_,i)=>mask&(1<<i))});
  }
  candidates.sort((a,b)=>a.target.peerId.localeCompare(b.target.peerId));
  const plans=new Map([[0,{cost:0,rows:[]}]]);
  for(const candidate of candidates){
    for (const [mask,plan] of plans) {
      const next=mask|candidate.mask;
      if (next===mask)continue;
      const current=plans.get(next),cost=plan.cost+candidate.minutes;
      if(current&&(current.rows.length<=plan.rows.length || current.rows.length===plan.rows.length+1 && current.cost<=cost))continue;
      plans.set(next,{cost,rows:[...plan.rows,candidate]});
    }
  }
  const combined=candidates.reduce((mask,c)=>mask|c.mask,0);
  const plan=plans.get(combined);
  const chosen=plan.rows.sort((a,b)=>b.covers.length-a.covers.length||a.minutes-b.minutes);
  const used=new Set(chosen.map(row=>row.target.peerId));
  const backups=[];
  for(const row of chosen) {
    const other=candidates.filter(item=>!used.has(item.target.peerId) && item.target.digest===row.target.digest &&
      item.automatic===row.automatic && (row.mask & item.mask)===row.mask && item.minutes<budget)
      .sort((a,b)=>a.minutes-b.minutes)[0];
    if(!other)continue;
    used.add(other.target.peerId);
    backups.push({...other,peerId:row.target.peerId});
  }
  return {goals,chosen,backups,cost:plan.cost,missing:goals.filter((_,i)=>!(combined&(1<<i))),
    minutes:Math.max(0,...chosen.map(row=>row.minutes)),
    stagedMinutes:chosen.length?chosen[0].minutes+Math.max(0,...chosen.slice(1).map(row=>row.minutes)):0};
}
