import { useState } from 'react';
import { tr, useLocale } from '../shared/i18n.js';
import { exportDraft, draftGaps, parseTemplate } from '../../electron/station-template.js';


export default function StationTemplatePanel({draft,select,field,button,change,apply}) {
  useLocale();
  const [raw,setRaw]=useState('');
  const [message,setMessage]=useState('');
  let template;
  try { template=raw ? parseTemplate(raw) : null; } catch { template=null; }
  const labels={device:tr('目标设备'),serial:tr('串口'),ip:tr('IP Control')};
  const gaps=draftGaps(draft);
  const copy=async()=>{
    try {
      await navigator.clipboard.writeText(JSON.stringify(exportDraft(draft),null,2));
      setMessage(tr('已复制模板，不含设备、端口和地址。'));
    } catch { setMessage(tr('请检查工位参数和剪贴板权限。')); }
  };
  return <details className="space-y-3 rounded-xl border border-current/15 p-3 text-xs" open={draft.imported ? true:undefined}>
    <summary className="cursor-pointer font-semibold">{tr('工位模板')}</summary>
    <div className="grid grid-cols-2 gap-3">
      {select(tr('设备角色'),draft.role,v=>change('role',v),[
        {value:'dut',label:tr('被测设备')},{value:'display',label:tr('显示设备')},{value:'controller',label:tr('控制器')}])}
      {select(tr('协议类型'),draft.protocol,v=>change('protocol',v),[
        {value:'unknown',label:tr('未指定')},{value:'xbh',label:'XBHCMD'},{value:'tcl',label:'TCL'},{value:'custom',label:tr('自定义')}])}
      <label>{tr('规则版本')}<input className={field} type="number" min={1} max={999999} value={draft.ruleVersion} onChange={e=>change('ruleVersion',e.target.value)}/></label>
      <label>{tr('超时 (ms)')}<input className={field} type="number" min={1} max={600000} value={draft.timeoutMs} onChange={e=>change('timeoutMs',e.target.value)}/></label>
    </div>
    <label className="flex gap-2"><input type="checkbox" checked={draft.readback} onChange={e=>change('readback',e.target.checked)}/>{tr('要求动作后读回')}</label>
    <button type="button" className={button} onClick={copy} disabled={gaps.length>0}>{tr('复制脱敏模板')}</button>
    {message && <div role="status">{message}</div>}
    <textarea className={field} aria-label={tr('粘贴工位模板')} placeholder={tr('粘贴工位模板')} maxLength={4096} rows={3}
      value={raw} onChange={e=>{setRaw(e.target.value);setMessage('');}}/>
    {raw && !template && <p role="alert">{tr('模板内容无效或含有本机信息。')}</p>}
    {template && <div className="space-y-2">
      <p>{tr('应用后将清空草稿中的本机绑定，请重新映射并另存。')}</p>
      <div className="grid grid-cols-2 gap-2">
        <pre className="overflow-auto">{JSON.stringify(draft.imported || {role:draft.role,protocol:draft.protocol,timeoutMs:draft.timeoutMs,readback:draft.readback},null,2)}</pre>
        <pre className="overflow-auto">{JSON.stringify(template,null,2)}</pre>
      </div>
      <div className="flex gap-2">
        <button type="button" className={button} onClick={()=>{apply(template);setRaw('');}}>{tr('带入新草稿')}</button>
        <button type="button" className={button} onClick={()=>setRaw('')}>{tr('取消')}</button>
      </div>
    </div>}
    {gaps.length>0&&<p className="text-amber-600 dark:text-amber-300">{tr('待映射：{0}',{0:gaps.map(k=>labels[k]).join(' / ')})}</p>}
  </details>;
}
