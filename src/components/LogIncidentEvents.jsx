import { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { getLocale, tr, useLocale } from '../shared/i18n.js';
import { captureLogMarker } from '../shared/logMarkers.js';
import { incidentAnchor } from '../shared/logIncidentEvents.js';
import SelectMenu from './SelectMenu.jsx';
import LogBridgeActions from './LogBridgeActions.jsx';

const markClock = at => new Date(at).toLocaleTimeString(getLocale(),{ hour12:false });

export function IncidentWindow({ span, setSpan, isDark }) {
  useLocale();
  return <div className="li-span">
    {['before','after'].map(key=>{
      const label=key==='before' ? tr('打点前') : tr('打点后');
      return <label key={key}>{label}
        <SelectMenu compact isDark={isDark} ariaLabel={label} value={span[key]}
          onChange={value=>setSpan({...span,[key]:value})}
          options={[5,10,15,30,60,120].map(value=>({value,label:tr('{0} 秒',{0:value})}))}/>
      </label>;
    })}
  </div>;
}

export function Reproduction({event, shelf, buffers, busy, onLocate, onAnalyze, theme}) {
  useLocale();
  const [saving,setSaving]=useState(false), [warning,setWarning]=useState('');
  const [offset,setOffset]=useState(null);
  const [showRows,expand]=useState(false);
  const [scene,edit]=useState(null),[rounds,setRounds]=useState('');
  const {rows,at,deviceId,app,partial,sample}=event;
  const anchor=event.complete ? incidentAnchor(rows,at) : null;
  const anchorIndex=useMemo(()=>anchor?rows.indexOf(anchor):0,[rows,anchor]);
  const first=Math.max(0,offset??anchorIndex-4);
  const title=tr('复现事件 · {0}',{0:markClock(at)});
  const scenario=scene??[app?.packageName||sample?.app,app?.activity].filter(Boolean).join('/').slice(0,120);
  const roundError=!!rounds && !/^[1-9]\d{0,5}$/.test(rounds);
  const metrics=sample&&[markClock(sample.at),sample.cpu!=null&&'CPU '+sample.cpu+'%',sample.memory!=null&&tr('内存')+' '+sample.memory+'%',
    sample.fps!=null&&sample.fps+' FPS',sample.temperature!=null&&sample.temperature+' °C'].filter(Boolean).join(' · ');
  const notes=[event.model,app?.packageName||sample?.app,app?.pids?.length&&'PID '+app.pids.join(', ')].filter(Boolean).join(' · ');
  async function save() {
    if (!anchor || saving || roundError) return;
    setSaving(true); setWarning('');
    try {
      const marker=captureLogMarker(anchor,rows,deviceId,title,event.id,at);
      const result=await window.electronAPI.logSessionSave({
        requestId:crypto.randomUUID(), deviceId, source:'realtime', sourceLabel: [notes,metrics].filter(Boolean).join(' · '),
        name:[title,scenario].filter(Boolean).join(' · ').slice(0,80),
        retest:{scene:scenario,beforeMs:at-event.from,afterMs:event.to-at,...(rounds?{rounds:Number(rounds)}:{}),metrics:sample},
        entries:rows, filter:{}, buffers:buffers||[], timeRange:{kind:'all'}, aiTurns:[], markers:[marker], evidence:[], truncated:partial,
      });
      if (!result?.ok) throw new Error();
      shelf.annotate(event.id,{saved:true,sessionId:result.session?.id});
    } catch { setWarning(tr('会话保存失败，请重试。')); }
    finally { setSaving(false); }
  }
  return <article className="li-event">
    <div className="li-split"><b>{title}</b>
      <button type="button" className="wb-icon-btn wb-ghost" title={tr('移除事件，保留原日志')} aria-label={tr('移除事件，保留原日志')}
        disabled={saving} onClick={()=>shelf.remove(event.id)}><Trash2 size={13}/></button></div>
    <div className="li-muted">{notes || deviceId}</div>
    {metrics && <div className="li-muted">{metrics}</div>}
    <div className="li-muted">{markClock(event.from)} – {markClock(event.to)} · {event.complete
      ? tr('{0} 条日志',{0:rows.length}) : tr('正在补抓后续日志…')}</div>
    {event.interrupted && <p className="li-warning">{tr('抓取提前结束，后续日志不完整。')}</p>}
    {partial && !event.interrupted && <p className="li-warning">{tr('部分时段缺失或超出保留上限。')}</p>}
    {warning && <p role="alert" className="li-warning">{warning}</p>}
    {anchor && <>
      <details>
        <summary>{tr('复测条件（可选）')}</summary>
        <div className="mt-1 grid gap-1">
          <label>{tr('复测场景')}<input className="wb-field w-full" value={scenario} maxLength={120} onChange={e=>edit(e.target.value)}
            disabled={saving||event.saved} placeholder={tr('例如：连续书写')}/></label>
          <label>{tr('实际复测轮次')}<input className="wb-field w-full" inputMode="numeric" value={rounds} maxLength={6}
            aria-invalid={roundError} disabled={saving||event.saved} onChange={e=>setRounds(e.target.value)} placeholder={tr('未知时留空')}/></label>
        </div>
        {roundError && <p className="li-warning">{tr('请输入正整数或留空。')}</p>}
      </details>
      <div className="wb-actions wb-compact">
        <button type="button" className="wb-btn" onClick={()=>onLocate(anchor)}>{tr('定位原日志')}</button>
        <button type="button" className="wb-btn" disabled={saving || event.saved || roundError} onClick={save}>{event.saved?tr('已保存'):tr('保存会话')}</button>
        <button type="button" className="wb-btn wb-primary" disabled={busy} onClick={()=>onAnalyze(rows)}>{tr('分析此事件')}</button>
      </div>
      <details onToggle={e=>expand(e.currentTarget.open)}>
        <summary>{tr('未过滤上下文')}</summary>
        {showRows && <><div className="li-rows">
          {rows.slice(first,first+10).map(row=><button type="button" data-anchor={row===anchor} key={row.id}
            onClick={()=>onLocate(row)}>{row.raw}</button>)}
        </div>
        <div className="li-split wb-compact">
          <button type="button" className="wb-btn" disabled={!first} onClick={()=>setOffset(Math.max(0,first-10))}>{tr('上一页')}</button>
          {first+1} – {Math.min(first+10,rows.length)} / {rows.length}
          <button type="button" className="wb-btn" disabled={first+10>=rows.length} onClick={()=>setOffset(first+10)}>{tr('下一页')}</button>
        </div></>}
      </details>
      <LogBridgeActions key={event.id} rows={rows} anchorIndex={anchorIndex} sessionId={event.sessionId}
        deviceId={deviceId} sourceLabel={title} question={scenario||title}
        theme={theme} partial={partial} notes={[notes,metrics].filter(Boolean).join(' · ')}/>
    </>}
  </article>;
}
