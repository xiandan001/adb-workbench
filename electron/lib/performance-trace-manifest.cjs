'use strict';
const {recentLines}=require('./ai-workspace-limits.cjs');

function traceManifest(entry) {
  if(entry?.provenance?.origin!=='perfetto-batches'||entry.provenance.trust!=='server-snapshot')return;
  const first=entry.text.indexOf('\n');
  if(first<0||first>4096||!entry.text.startsWith('[L1] '))return;
  let header;
  try {header=JSON.parse(entry.text.slice(5,first));} catch {return;}
  const {bytes,parts,total,sha256}=header||{};
  if(header?.scope!=='perfetto-batches'||![bytes,parts,total].every(n=>Number.isSafeInteger(n)&&n>0)||
    parts>total||total!==header.included||total!==header.anomalyCount||
    !/^[a-f0-9]{64}$/.test(sha256)||!/^[a-f0-9]{64}$/.test(entry.provenance.binding))return;
  const span=Math.ceil(parts/(recentLines-1));
  if(entry.lineCount!==1+Math.ceil(parts/span))return;
  return {bytes,parts,total,sha256,span};
}
function traceBudget(entry) {
  const value=traceManifest(entry);
  if(value)return {bytes:value.bytes,parts:value.parts,total:value.total};
}
module.exports={traceManifest,traceBudget};
