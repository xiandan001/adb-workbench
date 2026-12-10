import { useEffect, useRef, useState } from 'react';
import { tr, useLocale } from '../shared/i18n';
import TaskAgentEvidence from './TaskAgentEvidence';

export default function TaskProtocolEvidence({ taskId, theme }) {
  useLocale();
  const [rows, setRows] = useState([]), [context, setContext] = useState(null), [ref, setRef] = useState('');
  const [page, setPage] = useState(0), [notice, setNotice] = useState('');
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, [taskId]);
  async function read(key) {
    const ticket = ++generation.current;
    setNotice(''); setContext(null);
    try {
      const response = await window.electronAPI?.taskResultEvidence?.(key ? {taskId,ref:key} : {taskId});
      if (generation.current !== ticket) return;
      if (!response?.ok) { setNotice(tr('本次测试中未找到这条证据引用。')); return; }
      if (key) { setContext(response.context); return; }
      const list = response.transactions || [];
      setRows(list); setPage(0);
      if (!list.length) setNotice(tr('没有可读取的本地运行记录。'));
    } catch { if (generation.current === ticket) setNotice(tr('没有可读取的本地运行记录。')); }
  }
  const button = `rounded-md border px-2 py-1.5 text-xs disabled:opacity-45 ${theme.button.secondary}`;
  return <details className="rounded-lg border border-current/10 p-3" onToggle={event => {
    if (event.currentTarget.open) void read(); else generation.current++;
  }}>
    <summary className="cursor-pointer text-sm font-semibold">{tr('在本机核对证据引用')}</summary>
    <p className="my-2 select-text break-all font-mono text-xs">{tr('运行 ID')}：{taskId}</p>
    <div className="flex gap-2"><input aria-label={tr('证据引用')} className={`min-w-0 flex-1 rounded border px-2 text-sm ${theme.input}`}
      maxLength={80} value={ref} onChange={e => setRef(e.target.value)} placeholder={tr('粘贴 Agent 返回的引用')} />
      <button type="button" className={button} disabled={!ref.trim()} onClick={() => read(ref.trim())}>{tr('定位引用')}</button></div>
    {rows.slice(page,page+5).map(row => <button type="button" key={row.transactionRef} className="block w-full truncate py-1 text-left text-xs underline"
      onClick={() => { setRef(row.evidenceRef); void read(row.evidenceRef); }}>{[row.round && tr('第 {0} 轮',{0:row.round}),row.medium,row.title || row.commandId,row.status].filter(Boolean).join(' · ')}</button>)}
    {rows.length > 5 && <div className="flex gap-2"><button type="button" className={button} disabled={page === 0} onClick={() => setPage(n=>n-5)}>{tr('上一页')}</button>
      <button type="button" className={button} disabled={page+5>=rows.length} onClick={() => setPage(n=>n+5)}>{tr('下一页')}</button></div>}
    {notice && <p role="status" className="mt-2 text-xs">{notice}</p>}
    {context && <TaskAgentEvidence context={context} />}
  </details>;
}
