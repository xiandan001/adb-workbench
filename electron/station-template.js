// Only portable, strongly typed policy fields cross machines. Names and
// binding details are never copied, even when the source is a saved profile.
export const stationProtocols = ['unknown','xbh','tcl','custom'];
export const stationRoles = ['dut','display','controller'];
const exact=(value,fields)=>!!value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===fields.length && fields.every(k=>Object.hasOwn(value,k));
const validInt=(v,lo,hi)=>Number.isSafeInteger(v) && v>=lo && v<=hi;
const validSerial=s=>exact(s,['baudRate','dataBits','stopBits','parity','flowControl']) &&
  validInt(s.baudRate,1,4000000) && [5,6,7,8].includes(s.dataBits) && [1,1.5,2].includes(s.stopBits) &&
  ['none','even','odd','mark','space'].includes(s.parity) && ['none','rtscts','xonxoff'].includes(s.flowControl);

export function parseTemplate(raw) {
  if(typeof raw!=='string' || raw.length>4096) throw new TypeError();
  const t=JSON.parse(raw);
  if(!exact(t,['schemaVersion','role','platform','serial','ipMode','protocol','ruleVersion','timeoutMs','readback']) ||
    t.schemaVersion!==1 || !stationRoles.includes(t.role) || !['android','harmony','none'].includes(t.platform) ||
    !(t.serial===null || validSerial(t.serial)) || !['','tcp-client','tcp-server','udp'].includes(t.ipMode) ||
    !stationProtocols.includes(t.protocol) || !validInt(t.ruleVersion,1,999999) || !validInt(t.timeoutMs,1,600000) ||
    typeof t.readback!=='boolean' || (t.platform==='none'&&!t.serial&&!t.ipMode)) throw new TypeError();
  return t;
}

export function stationTemplate(input) {
  const platform=input.deviceId ? input.deviceId.startsWith('hdc:') ? 'harmony':'android' : 'none';
  return parseTemplate(JSON.stringify({
    schemaVersion:1,role:input.role||'dut',platform,
    serial:input.serial?.config||null,ipMode:input.ip?.mode||'',
    protocol:input.protocol || 'unknown', ruleVersion:input.ruleVersion ?? 1,
    timeoutMs:input.timeoutMs ?? 5000,readback:input.readback ?? false
  }));
}

export function mappingIssues(t, local) {
  if(!t) return [];
  const issues=[];
  if(t.platform!=='none' && (!local.deviceId || local.deviceId.startsWith('hdc:')!==(t.platform==='harmony'))) issues.push('device');
  if(t.serial && (!local.serial?.path || Object.keys(t.serial).some(k=>t.serial[k]!==local.serial.config?.[k]))) issues.push('serial');
  if(t.ipMode && (local.ip?.mode!==t.ipMode || !local.ip.host || !local.ip.port)) issues.push('ip');
  return issues;
}

export function exportDraft(draft) {
  return stationTemplate({
    ...draft,serial:draft.path ? {config:{...draft.config,baudRate:Number(draft.config.baudRate)}} : null,
    timeoutMs:Number(draft.timeoutMs),ruleVersion:Number(draft.ruleVersion)
  });
}

export function draftGaps(draft) {
  return mappingIssues(draft.imported,{deviceId:draft.deviceId,ip:draft.ip,
    serial:{path:draft.path,config:{...draft.config,baudRate:Number(draft.config.baudRate)}}});
}
