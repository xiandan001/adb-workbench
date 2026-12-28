import { issueClass } from './logIncidentIntelligence.js';

const progression = {
  storage:['blocked','ipc','java','native'],
  memory:['blocked','anr','java','native','exit'],
  ipc:['blocked','input','anr','system'],
  blocked:['frames','input','anr','system'],
  frames:['input','anr'],
  input:['anr','system'],
  anr:['exit'], java:['exit'], native:['exit'], system:['exit'],
};
function owner(row) {
  const named=/\b(?:ANR in|Process:?|Killing \d+:)\s*([A-Za-z][\w.]+(?::\w+)?)/i.exec(String(row.message || row.raw).slice(0,480));
  return named?.[1]?.includes('.') ? named[1] : row.processName || row.pkg;
}
function relationship(a,b) {
  const left=owner(a),right=owner(b);
  if (left && right && left!==right) return null;
  if (a.pid && a.pid===b.pid) return a.tid && a.tid===b.tid ? 'thread' : 'process';
  return left && left===right ? 'package' : null;
}
function clock(row) {
  if (Number.isFinite(row.ts) && row.clockBasis && !['unknown','received','host-received'].includes(row.clockBasis))
    return {basis:row.clockBasis,value:row.ts};
  return Number.isFinite(row.receivedAt) ? {basis:'received',value:row.receivedAt} : {basis:'unknown',value:null};
}

// Build only on a user request, from immutable evidence. Time is a necessary
// bound, not the link. A progression is a hypothesis, never proof of causality.
export function incidentChain(rows,anchor,{radius=1200,span=30000}={}) {
  const at=rows.indexOf(anchor);
  const start=Math.max(0,at-radius), end=Math.min(rows.length,at+radius+1);
  const {basis,value}=clock(anchor);
  const nodes=[{entry:anchor,link:null,category:issueClass({representative:anchor}).category,at:value}];
  const result={basis,nodes,proven:false,limited:start>0 || end<rows.length};
  if (at<0 || value===null || rows.lastIndexOf(anchor)!==at) return result;
  for (const direction of [-1,1]) {
    for(let i=at+direction; i>=start && i<end && nodes.length<8; i+=direction){
      const entry=rows[i];
      if (entry.deviceId!==anchor.deviceId || entry.source!==anchor.source || entry.sourceId!==anchor.sourceId || entry.platform!==anchor.platform) continue;
      const adjacent=direction<0 ? nodes[0] : nodes.at(-1);
      const time=clock(entry);
      if (time.basis!==basis || time.value===null || Math.abs(time.value-value)>span || (time.value-adjacent.at)*direction<0) continue;
      const link=relationship(entry,adjacent.entry);
      if (!link || !relationship(entry,anchor)) continue;
      const category=issueClass({representative:entry}).category;
      const [a,b]=direction<0 ? [category,adjacent.category] : [adjacent.category,category];
      if (!progression[a]?.includes(b)) continue;
      if (direction<0) {
        adjacent.link=link;
        nodes.unshift({entry,category,link:null,at:time.value});
      } else nodes.push({entry,category,link,at:time.value});
    }
  }
  return result;
}
