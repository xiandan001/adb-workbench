import { Clock3, FileText, Flag, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { tr, useLocale } from '../shared/i18n';

function sourceLabel(value) {
  switch (value) {
    case 'task': return tr('任务步骤');
    case 'serial': return tr('串口收发');
    case 'ip-control': return tr('IP Control');
    case 'logs': return tr('设备日志');
    case 'performance': return tr('性能采样');
    case 'connection': return tr('连接状态');
    case 'marker': return tr('问题标记');
    default: return tr('全部来源');
  }
}

function eventLabel(event) {
  if (event.label) return event.label;
  if (event.kind === 'tx') return tr('发送 TX');
  if (event.kind === 'rx') return tr('接收 RX');
  return sourceLabel(event.source);
}

function eventTime(event) {
  if (!Number.isFinite(event.offsetMs)) return tr('时间未对齐');
  return `${event.timing === 'approximate' ? '≈' : '+'}${(event.offsetMs / 1000).toFixed(1)} s`;
}

function eventDetail(event) {
  if (!event.metrics) return event.detail;
  const { cpu, memory, fps } = event.metrics;
  return [cpu != null && `CPU ${cpu}%`, memory != null && `${tr('内存')} ${memory}%`, fps != null && `${fps} FPS`].filter(Boolean).join(' · ');
}

function stepStatus(status) {
  switch (status) {
    case 'success': return tr('成功');
    case 'failed': case 'error': return tr('失败');
    case 'cancelled': return tr('已取消');
    case 'skipped': return tr('已跳过');
    case 'running': return tr('运行中');
    default: return '';
  }
}

export default function EvidenceTimeline({ timeline, selectedId, onSelect, onOpen, isDark, subtle }) {
  useLocale();
  const [source, setSource] = useState('all');
  const [reference, setReference] = useState(''), [invalidRef, setInvalidRef] = useState(false);
  const list = useRef(null), active = useRef(null);
  const selected = timeline.events.find(event => event.id === selectedId);
  const first = timeline.events.find(event => event.id === timeline.firstAnomalyId);
  const sources = ['all', ...new Set(timeline.events.map(event => event.source))];
  const events = source === 'all' ? timeline.events : timeline.events.filter(event => event.source === source);
  const detail = selected ? eventDetail(selected) : '';

  useEffect(() => {
    if (!list.current || !active.current) return;
    const box = list.current.getBoundingClientRect(), item = active.current.getBoundingClientRect();
    if (item.top < box.top || item.bottom > box.bottom) list.current.scrollTop += item.top - box.top - 18;
  }, [selectedId, source]);

  return <aside data-evidence-timeline aria-label={tr('故障时间线')} className="min-w-0 space-y-3 border-b border-slate-500/25 p-3 lg:border-b-0 lg:border-r">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="inline-flex items-center gap-2 text-sm font-semibold"><Clock3 className="text-emerald-500" size={15} aria-hidden="true" />{tr('故障时间线')}</h4>
      {first && <button type="button" data-first-anomaly onClick={() => { setSource('all'); onSelect(first); }}
        className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-1.5 text-xs font-medium ring-1 ring-amber-500/30 hover:bg-amber-500/20">
        <Flag size={12} aria-hidden="true" />{tr('定位首个异常')}
      </button>}
    </div>
    {timeline.events.some(event => event.eventRef) && <details className="rounded-md border border-current/15 px-2 py-1.5 text-xs">
      <summary className="cursor-pointer">{tr('定位 Agent 事件引用')}</summary>
      <form className="mt-2 flex flex-wrap items-center gap-1.5" onSubmit={e => {
        e.preventDefault();
        const match = timeline.events.find(event => event.eventRef === reference.trim());
        setInvalidRef(!match);
        if (match) { setSource('all'); onSelect(match); }
      }}>
        <input type="text" aria-label={tr('事件引用')} maxLength={64} value={reference}
          placeholder={tr('粘贴当前证据包的事件引用')} onChange={e => { setReference(e.target.value); setInvalidRef(false); }}
          className="min-w-0 flex-1 rounded border border-current/25 bg-transparent px-2 py-1.5" />
        <button type="submit" disabled={!reference.trim()} className="rounded border border-current/25 px-2 py-1.5 disabled:opacity-40">{tr('定位引用')}</button>
      </form>
      {invalidRef && <p role="status" className="mt-1 text-amber-600">{tr('此引用不属于当前打开的证据包。')}</p>}
    </details>}
    {timeline.partial && <p className={`text-xs ${subtle}`}>{tr('仅展示包内已采集的事件，部分记录缺失或超出预览范围。')}</p>}
    {!!events.length && <>
      <label className="flex items-center gap-2 text-xs"><span className={subtle}>{tr('事件来源')}</span>
        <select className="min-w-0 rounded-md border border-current/20 bg-transparent px-2 py-1.5 text-xs"
          style={{ colorScheme: isDark ? 'dark' : 'light' }} value={source} onChange={event => {
            const next = event.target.value;
            setSource(next);
            if (selected && next !== 'all' && selected.source !== next) {
              const target = timeline.events.find(item => item.source === next);
              if (target) onSelect(target);
            }
          }}>
          {sources.map(value => <option key={value} value={value}>{sourceLabel(value)}</option>)}
        </select>
      </label>
      <ul ref={list} className="max-h-[36vh] space-y-1 overflow-auto pr-1 lg:max-h-[35vh]">
        {events.map(event => <li key={event.id} ref={event.id === selectedId ? active : null}>
          <button type="button" data-evidence-event={event.id} onClick={() => onSelect(event)} aria-current={event.id === selectedId ? 'true' : undefined}
            className={`block w-full rounded-md border px-2.5 py-2 text-left text-xs ${event.id === selectedId ? 'border-emerald-500/45 bg-emerald-500/10' : 'border-transparent bg-slate-500/5 hover:bg-slate-500/10'}`}>
            <span className={`mb-1 flex items-center justify-between gap-1 text-[11px] ${subtle}`}>
              <span className="tabular-nums" title={event.timing === 'approximate' ? tr('近似时间') : undefined}>{eventTime(event)}</span>
              <span className="flex items-center gap-1">
                {stepStatus(event.status)}{event.anomaly && <Flag size={12} className="shrink-0 text-amber-500" aria-label={tr('异常')} />}
              </span>
            </span>
            <span className="block break-words font-medium">{eventLabel(event)}</span>
            {(event.deviceId || event.round != null) && <span className={`block truncate text-[11px] ${subtle}`}>
              {[event.deviceId, event.round != null ? tr('第 {0} 轮', { 0: event.round }) : ''].filter(Boolean).join(' · ')}
            </span>}
          </button>
        </li>)}
      </ul>
    </>}
    {!events.length && <p className={`text-xs ${subtle}`}>{tr('暂无可对齐的故障事件，仍可查看证据文件。')}</p>}
    {selected && <div className="space-y-2 rounded-md border border-slate-500/25 px-2.5 py-2">
      <p className={`text-xs font-medium ${subtle}`}>{tr('事件详情')}</p>
      {detail && <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed">{detail}</p>}
      {selected.references.map(reference => {
        const name = reference.name.slice('evidence/'.length);
        const media = Number.isFinite(reference.seekMs);
        return <button key={reference.name} type="button" onClick={() => onOpen(reference)}
          className="flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-slate-500/10"
          title={name}>{media ? <Play size={12} className="shrink-0 text-emerald-500" /> : <FileText size={12} className="shrink-0 text-emerald-500" />}
          <span className="truncate">{media ? tr('定位视频') : name}</span>
          {reference.line && <span className={`shrink-0 ${subtle}`}>{tr('第 {0} 行', { 0: reference.line })}</span>}
        </button>;
      })}
    </div>}
    {!!timeline.unaligned.length && <div className="space-y-1 border-t border-slate-500/25 pt-2">
      <p className={`text-xs ${subtle}`}>{tr('未对齐的原始文件')}</p>
      {timeline.unaligned.map(name => <button type="button" key={name} onClick={() => onOpen({ name })}
        className="block w-full truncate rounded p-1.5 text-left text-xs hover:bg-slate-500/10">{name.slice('evidence/'.length)}</button>)}
    </div>}
  </aside>;
}
