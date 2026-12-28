import { useEffect, useState } from 'react';
import { Activity, FolderOpen, ArrowUpRight, History, ChevronRight, MonitorSmartphone } from 'lucide-react';
import { getLocale, tr, useLocale } from '../shared/i18n.js';

export default function LogLanding({device, onStart, onOpen, onRestore, onHistory, revision, disabled, archive}) {
  useLocale();
  const [recent, setRecent] = useState([]);
  useEffect(() => {
    let live = true;
    const requestId = crypto.randomUUID(), api = window.electronAPI;
    api?.logSessionList?.({ requestId }).then(result => {
      if (live && result?.ok) setRecent(result.sessions.slice(0, 4));
    }).catch(() => {});
    return () => { live = false; void api?.logSessionCancel?.({ requestId }); };
  }, [revision]);
  return <section className="log-landing">
    <div className="log-welcome">
      <header><span><Activity size={20}/></span><h2>{tr('开始日志排查')}</h2></header>
      <div className="log-entry-grid">
        <button type="button" className="log-entry-action" disabled={disabled || !device} onClick={onStart}>
          <MonitorSmartphone/><strong>{archive ? tr('抓取并归档') : tr('开始抓取')}</strong><ArrowUpRight/>
          <span>{device ? (device.label || device.model || device.id) : tr('选择设备')}</span>
          <small>{tr('出现问题时按 F8，保留前后日志')}</small>
        </button>
        <button type="button" className="log-entry-action" disabled={disabled} onClick={() => onOpen()}>
          <FolderOpen/><strong>{tr('打开文件')}</strong><ArrowUpRight/>
          <span>{tr('拖入日志文件或文件夹')}</span><small>{tr('自动识别格式，无需连接设备')}</small>
        </button>
      </div>
      {recent.length > 0 && <div className="log-landing-recent">
        <h3><History size={15}/>{tr('最近会话')}
          <button type="button" className="wb-btn wb-ghost wb-compact" disabled={disabled} onClick={onHistory}>{tr('查看全部')}<ChevronRight size={13}/></button>
        </h3>
        {recent.map(item => <button className="log-recent-row" key={item.id} type="button" onClick={()=>onRestore(item.id)} disabled={disabled}>
          <strong title={item.name}>{item.name}</strong>
          <span>{item.entryCount.toLocaleString(getLocale())} {tr('条日志')}</span>
          <time>{new Date(item.savedAt).toLocaleString(getLocale(),{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})}</time>
          <ChevronRight size={14}/>
        </button>)}
      </div>}
    </div>
  </section>;
}
