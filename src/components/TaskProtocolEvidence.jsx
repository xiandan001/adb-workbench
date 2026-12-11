import { useEffect, useRef, useState } from 'react';
import { tr, useLocale } from '../shared/i18n';
import TaskAgentEvidence from './TaskAgentEvidence';

export default function TaskProtocolEvidence({ taskId, theme }) {
  useLocale();
  const [rows, setRows] = useState([]), [context, setContext] = useState(null), [ref, setRef] = useState('');
  const [page, setPage] = useState(0), [notice, setNotice] = useState('');
  const [roundText, setRoundText] = useState(''), [activeRound, setActiveRound] = useState(null);
  const [total, setTotal] = useState(0);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, [taskId]);
  async function read(key, offset = 0, round = activeRound) {
    const ticket = ++generation.current;
    setNotice(''); setContext(null);
    try {
      const response = await window.electronAPI?.taskResultEvidence?.(key ? {taskId,ref:key} : {taskId,...(offset ? {offset} : {}),...(round ? {round} : {})});
      if (generation.current !== ticket) return;
      if (!response?.ok) { setNotice(tr('本次测试中未找到这条证据引用。')); return; }
      if (key) { setContext(response.context); return; }
      const list = response.transactions || [];
      setRows(list); setPage(offset); setTotal(response.total ?? list.length); setActiveRound(round);
      if (!list.length) setNotice(round ? tr('未找到这一轮的协议记录。') : tr('没有可读取的本地运行记录。'));
      else if (response.run?.truncated) setNotice(tr('内容已截断'));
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
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <input type="number" min="1" step="1" aria-label={tr('输入轮次')} placeholder={tr('输入轮次')}
        className={`min-w-0 w-28 rounded border px-2 py-1 text-sm ${theme.input}`} value={roundText} onChange={event=>setRoundText(event.target.value)}
        onKeyDown={e=>{ if (e.key==='Enter' && Number.isSafeInteger(+roundText) && +roundText>0) { e.preventDefault(); void read(null,0,+roundText); } }} />
      <button type="button" className={button} disabled={!Number.isSafeInteger(+roundText) || +roundText < 1}
        onClick={()=>read(null,0,+roundText)}>{tr('定位轮次')}</button>
      {activeRound && <button type="button" className={button} onClick={()=>{ setRoundText(''); void read(null,0,null); }}>{tr('全部轮次')}</button>}
    </div>
    {rows.map(row => <button type="button" key={row.transactionRef} className="block w-full truncate py-1 text-left text-xs underline"
      onClick={() => { setRef(row.evidenceRef); void read(row.evidenceRef); }}>{[row.round && tr('第 {0} 轮',{0:row.round}),row.medium,row.title || row.commandId,row.status].filter(Boolean).join(' · ')}</button>)}
    {total > 5 && <div className="flex items-center gap-2"><button type="button" className={button} disabled={page === 0} onClick={() => read(null,page-5)}>{tr('上一页')}</button>
      <span className="text-xs tabular-nums">{page+1}–{page+rows.length} / {total}</span>
      <button type="button" className={button} disabled={page+5>=total} onClick={() => read(null,page+5)}>{tr('下一页')}</button></div>}
    {notice && <p role="status" className="mt-2 text-xs">{notice}</p>}
    {context && <TaskAgentEvidence context={context} />}
  </details>;
}
