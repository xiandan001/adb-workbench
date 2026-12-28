import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Bookmark, Check, FileText, GitCompare, MonitorSmartphone, Pencil, Trash2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

const batch = 40;

// Capture updates must not rebuild the history rows or leave them with stale actions.
export default function LogSessionList({ onAction, ...props }) {
  const latest = useRef(onAction);
  useLayoutEffect(() => { latest.current = onAction; }, [onAction]);
  const dispatch = useCallback((type, item) => latest.current(type, item), []);
  return <SessionRows {...props} onAction={dispatch}/>;
}

const SessionRows = memo(function SessionRows({ items, busy, canRestore, selectedId, baseline, onAction }) {
  const locale = useLocale();
  const date = useMemo(() => new Intl.DateTimeFormat(locale, {dateStyle:'short', timeStyle:'medium'}), [locale]);
  const [limit, setLimit] = useState(batch);
  function revealMore({ currentTarget: list }) {
    if (limit < items.length && list.scrollHeight - list.scrollTop - list.clientHeight < 240) {
      setLimit(limit + batch);
    }
  }
  return <div className="log-session-list wb-compact" onScroll={revealMore}>
    {items.slice(0,limit).map(item => {
      const isBase = item.id === baseline?.id;
      const file = item.source === 'file' || !item.deviceId;
      const Icon = file ? FileText : MonitorSmartphone;
      const compareLabel = isBase ? tr('取消') : baseline ? tr('与基准比较') : tr('选择为基准');
      const openLabel = baseline ? compareLabel : tr('打开会话');
      return <article key={item.id} className="log-session-item" data-selected={isBase || item.id === selectedId}>
        <button type="button" className="log-session-open" disabled={busy || (!baseline && !canRestore)}
          title={openLabel + ' · ' + item.name} onClick={() => onAction(baseline ? 'compare' : 'restore', item)}>
          <span className="log-session-source"><Icon size={17}/></span>
          <span className="log-session-info">
            <span className="log-session-title">
              <strong className="truncate">{item.name}</strong>
              {Number.isInteger(item.turnIndex) && <small className="log-vault-badge">{tr('第 {0} 轮',{0:item.turnIndex+1})}</small>}
              {isBase && <small className="log-vault-badge">{tr('已选为基准')}</small>}
            </span>
            <span className="log-session-meta">
              <time>{date.format(new Date(item.savedAt))}</time>
              <span className="truncate" title={item.deviceId}>{file ? tr('文件日志') : item.deviceId}</span>
              <span>{tr('{0} 条日志', {0:item.entryCount.toLocaleString(locale)})}</span>
              {item.markerCount > 0 && <span><Bookmark size={12}/>{item.markerCount}</span>}
            </span>
          </span>
          {baseline && !isBase && <ArrowRight size={15} />}
        </button>
        <div className="log-session-row-tools">
          <button type="button" disabled={busy} onClick={() => onAction('compare',item)}
            aria-pressed={isBase} title={compareLabel} aria-label={compareLabel} className="wb-icon-btn wb-ghost">
            {isBase ? <Check/> : <GitCompare/>}
          </button>
          {!baseline && <>
            <button type="button" className="wb-icon-btn wb-ghost" disabled={busy} onClick={() => onAction('rename',item)}
              title={tr('重命名')} aria-label={tr('重命名')}><Pencil/></button>
            <button type="button" className="wb-icon-btn wb-ghost log-session-trash" disabled={busy} onClick={() => onAction('delete',item)}
              title={tr('移至回收站')} aria-label={tr('移至回收站')}><Trash2/></button>
          </>}
        </div>
      </article>;
    })}
  </div>;
});
