import {tr} from './i18n.js';

const lineOf = row => String(row?.raw || row?.message || '').slice(0,2048);
const critical = /fatal exception|anr in|caused by:|fatal signal|backtrace:|watchdog|kernel panic|exception:|error:|timed? out/i;
const appId = /^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/;
const trim = (s,max) => typeof s==='string' ? s.trim().slice(0,max) : '';

// Bound the handoff independently of capture size. Never send executable steps
// or file paths supplied by a log, even if the row is a serialized command.
export function bridgeScope({rows=[],anchorIndex,deviceId,question,answer,notes,sourceLabel,sessionId,partial,links=[]}){
  const anchored=Number.isInteger(anchorIndex)&&anchorIndex>=0&&anchorIndex<rows.length;
  const start=anchored?Math.max(0,anchorIndex-12):0;
  const sample=anchored?rows.slice(start,anchorIndex+85):rows.slice(0,96).concat(rows.slice(Math.max(96,rows.length-96)));
  const failure=anchored?anchorIndex-start:sample.findIndex(row=>critical.test(lineOf(row)));
  const focus=failure<0?sample.length-1:failure;
  const lines=sample.slice(Math.max(0,focus-12),focus+85);
  const combined=lines.map(lineOf).join('\n');
  const inferred=combined.match(/(?:\bProcess:\s*|\bANR in\s+|\bpackageName=|>>>\s*)([A-Za-z][\w.]*)/i)?.[1];
  const pkg=appId.test(inferred)?inferred:sample.find(row=>appId.test(row?.pkg))?.pkg;
  const stamp=sample[focus]||{};
  const anchor=sessionId&&typeof stamp.raw==='string'&&stamp.raw.length<=8192?{id:stamp.id,raw:stamp.raw}:undefined;
  const time=trim(stamp.timestamp,80)||(Number.isFinite(stamp.ts)&&Math.abs(stamp.ts)<8640000000000000?new Date(stamp.ts).toISOString():'');
  return {
    deviceId:trim(deviceId,160),packageName:trim(pkg,200),sourceLabel:trim(sourceLabel,200),
    sessionId:trim(sessionId,40),anchor,question:trim(question,500),answer:trim(answer,6000),notes:trim(notes,1500),
    time,text:combined.slice(0,65536),partial:!!partial||rows.length>lines.length||combined.length>65536,
    links:links.slice(0,12).map(({kind,id,title})=>({kind,id,title:trim(title,180)})),
  };
}

export function issueFromLog(scope,{project='',devices=[]}={}){
  const device=devices.find(row=>row.id===scope.deviceId);
  const lines=scope.text.split('\n');
  const incident=lines.find(line=>critical.test(line))||lines[0];
  const title=scope.question||[scope.packageName,incident].filter(Boolean).join(' · ')||scope.sourceLabel||tr('日志排查');
  const firmware=scope.text.match(/Build fingerprint:\s*['"]?([^\n'"]+)/i)?.[1]||device?.proof?.version||device?.systemVersion||'';
  const appVersion=scope.text.match(/\b(?:versionName|versionCode)[:= ]+([\w.-]{1,60})/i)?.[0];
  const observed=[device?.model,appVersion,scope.time,scope.sourceLabel,scope.notes,incident].filter(Boolean).join('\n');
  const notes=[scope.answer&&tr('AI 推测，待核实')+'\n'+scope.answer.slice(0,2800),
    scope.partial?tr('日志节选，不能据此排除其他异常。'):tr('日志证据'),scope.text].filter(Boolean).join('\n\n');
  return {phase:'new',title:title.slice(0,240),project,deviceId:scope.deviceId,packageName:scope.packageName,
    firmware:firmware.slice(0,240),observed:observed.slice(0,8000),notes:notes.slice(0,8000),cause:'',
    next:scope.verification||tr('用相同设备和步骤复现，对照异常时间、日志及性能指标，记录复测结果。'),
    links:scope.links};
}
