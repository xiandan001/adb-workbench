'use strict';
const {tr}=require('./localization.cjs');
const unavailable=()=>Object.assign(Error(tr('本次材料已不在可恢复范围内，请重新选择材料或采集。')),{code:'AI_MATERIAL_UNAVAILABLE',safe:true});
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);

// Only a trusted producer can assign a disk-backed line count. Ordinary text
// that resembles a manifest must still use its own numbered lines.
function materialInfo(entry) {
  if(entry.provenance?.origin!=='workspace-batches')return null;
  if(entry.provenance.trust!=='server-snapshot'||!digest(entry.provenance.binding)||
    typeof entry.text!=='string'||!entry.text.startsWith('[L1] '))throw unavailable();
  const end=entry.text.indexOf('\n');
  if(end<0||end>1024)throw unavailable();
  let header;
  try {header=JSON.parse(entry.text.slice(5,end));}catch{throw unavailable();}
  if(header?.scope!=='workspace-batches'||![header.lines,header.bytes,header.parts].every(n=>Number.isSafeInteger(n)&&n>0)||
    !digest(header.sha256)||header.parts>header.bytes||header.lines>header.bytes)throw unavailable();
  return header;
}
module.exports={materialInfo};
