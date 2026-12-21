const queued=new Set(['scheduled','held','sent','pending-approval','queued','reserved']);
const phaseNames=new Set(['running','failed','idle','pending-approval','waiting','offline','reserved','completed','cancelled']);
const phase=value=>phaseNames.has(value)?value:'unknown';
const count=value=>Number.isSafeInteger(value)&&value>=0?value:0;

// Project only coarse status data. Tokens, aliases, raw task/peer IDs,
// addresses and report details never enter the presentation model.
export function boardRows(peers,jobs,reports){
  const latest=new Map(),paused=new Set();
  let waiting=0;
  for (const row of reports)if(!latest.has(row.station)||row.at>latest.get(row.station).at)latest.set(row.station,row);
  for(const job of jobs){
    if(job.status==='paused')paused.add(job.peerId);
    else if(queued.has(job.status))waiting++;
  }
  const rows=peers.map((peer,index)=>{
    const report=latest.get(peer.stationId);
    const status=peer.online?phase(peer.status):'offline';
    const result=report&&{status:phase(report.status),passed:count(report.counts?.passed),
      failed:count(report.counts?.failed),unknown:count(report.counts?.unknown),
      ...(['rounds','steps'].includes(report.counts?.unit)&&{unit:report.counts.unit,cancelled:count(report.counts.cancelled),notRun:count(report.counts.notRun)})};
    const held=paused.has(peer.peerId);
    const rank=status==='failed'||result?.status==='failed'||result?.failed>0?0:
      ['offline','waiting','unknown','pending-approval'].includes(status)||held||result?.unknown>0?1:status==='running'?2:3;
    return {index:index+1,status,result,held,rank,total:count(peer.progress?.total),complete:count(peer.progress?.completed)};
  }).sort((a,b)=>a.rank-b.rank||a.index-b.index);
  return {rows,waiting,alerts:rows.filter(row=>row.rank<2)};
}

export function boardLayout(width,height){
  const columns=Math.max(1,Math.min(5,Math.floor((width-46)/280)));
  const lines=Math.max(1,Math.min(5,Math.floor((height-(width<640?540:370))/192)));
  return {columns,capacity:columns*lines};
}
export function boardPage(rows,index,capacity) {
  const pages=Math.max(1,Math.ceil(rows.length/capacity));
  const page=(index%pages+pages)%pages;
  return {pages,page,visible:rows.slice(page*capacity,(page+1)*capacity)};
}
