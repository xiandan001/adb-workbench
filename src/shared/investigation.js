import {tr} from './i18n.js';
export function suggestEvidence(now,previous){
  const first=now.crashes?.[0];
  const symptom=now.findings[0];
  const current=first?[first.process,first.cause,first.frame,'L'+first.line].filter(Boolean).join(' · '):
    symptom?'L'+symptom.line+' · '+symptom.example:now.lines?tr('未命中常见故障特征。请围绕问题标记核对日志与性能。'):tr('没有可用日志，请核对采集来源。');
  const baseline=previous?.crashes?.[0];
  let contrast='';
  if(previous?.comparable===false)contrast=tr('无法核实为同一设备和应用，不作直接对比。');
  else if(baseline?.process&&baseline.cause&&baseline.frame){
    const seen=now.crashes?.some(c=>c.fingerprint===baseline.fingerprint);
    contrast=seen?tr('相同崩溃再次出现'):now.lines&&!now.partial?tr('本次未命中相同堆栈'):tr('证据不足');
  }
  return [current,contrast,now.partial||previous?.partial?tr('证据不完整，结论仅供排查。'):''].filter(Boolean).join('\n');
}

export function captureLabels(selection){
  const names={video:tr('设备录屏'),logs:tr('设备日志'),performance:tr('性能快照'),serial:tr('串口 / RS232'),ssh:'SSH'};
  return Object.keys(names).filter(k=>Array.isArray(selection[k])?selection[k].length:selection[k]).map(key=>names[key]).join(' + ');
}
