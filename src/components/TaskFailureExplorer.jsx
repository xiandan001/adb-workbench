import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { tr, useLocale } from '../shared/i18n';
import { reviewMatrixTask, reviewSelection } from '../shared/taskResultMatrix.js';
import TaskResultMatrix from './TaskResultMatrix';
import SelectMenu from './SelectMenu.jsx';
import RoundPlayback from './RoundPlayback.jsx';

function categories() {
  return { timeout:tr('回包超时'), mismatch:tr('校验不符'), unverified:tr('未验证'), cancelled:tr('已取消'), other:tr('其他失败') };
}

export function WireEvidence({ transactions }) {
  return transactions?.length ? <div className="max-h-72 space-y-2 overflow-y-auto">
    {[...transactions].sort((a,b) => Number(a.caseStatus === 'pass') - Number(b.caseStatus === 'pass')).map((tx,i) =>
      <article key={i} className="rounded-lg border border-current/10 p-3 text-xs">
        <p className="mb-2 break-all font-medium">{[tx.title,tx.commandId,tx.caseIndex && '#' + tx.caseIndex,
          tx.role === 'readback' ? tr('读回') : tx.role === 'action' ? tr('动作') : '',
          tx.status === 'acknowledged' ? tr('已接收（ACK）') : tx.status?.toUpperCase()].filter(Boolean).join(' · ')}</p>
        {tx.caseStatus && <p className="mb-2 font-semibold">{tr('参数行结果：{0}',{0:tx.caseStatus.toUpperCase()})}</p>}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {Object.entries({ TX:tx.tx, ACK:tx.ack, RX:tx.rx, [tr('期望值')]:tx.expected, [tr('实测值')]:tx.actual }).map(([label,value]) =>
            <div className="contents" key={label}><dt className="opacity-70">{label}</dt>
              <dd className="select-text break-all font-mono">{value ?? '—'}</dd></div>)}
        </dl>
        {tx.truncated && <p className="mt-2 text-amber-500">{tr('内容已截断')}</p>}
      </article>)}
  </div> : null;
}

export default function TaskFailureExplorer({ task, protocol, hasFailures, onDraft, onAnalyze, busy, ...matrix }) {
  useLocale();
  const [review,setReview] = useState(null);
  const [round,setRound] = useState('');
  const [query,setQuery] = useState('');
  const [category,setCategory] = useState('');
  const [notice,setNotice] = useState('');
  const [loading,setLoading] = useState(false);
  const ticket = useRef({ currentId:0 });
  const archived = useMemo(() => reviewMatrixTask(task,review), [task,review]);
  const selection = useMemo(() => reviewSelection(archived,review), [archived,review]);
  const labels = categories();
  const stress = task.mode === 'stress';
  const button = 'wb-btn wb-compact';
  const field = 'wb-field wb-compact';
  const disabled = busy || loading;
  async function load(args, mode = 'review') {
    const draft = mode === 'draft';
    const id = ++ticket.current.currentId;
    setLoading(true); setNotice('');
    try {
      const api = window.electronAPI;
      const data = await (draft ? api.taskProtocolDraft : api.taskRoundReview)({ taskId:task.id,...args });
      if (ticket.current.currentId !== id) return;
      if (!data?.ok) throw new Error(data?.error || tr('运行记录不存在或已移除。'));
      if (draft) { onDraft(data.script); return; }
      if (data.review.empty) {
        if (mode !== 'initial') setNotice(args.direction === 'jump'
          ? tr('未找到这一轮的协议记录。') : tr('没有更多匹配的失败记录。'));
        return;
      }
      setReview({ ...data.review,revision:id });
      setRound(String(data.review.round));
    } catch (error) {
      if (ticket.current.currentId === id) setNotice(error.message);
    } finally { if (ticket.current.currentId === id) setLoading(false); }
  }
  const jump = value => load({ direction:'jump',round:value });
  const search = (direction, filter = category) => load({ direction,query,category:filter,cursor:review?.hit ||
    { round:review?.round || 1, targetIndex:direction === 'previous' ? -1 : Number.MAX_SAFE_INTEGER, order:0 } });
  const openInitialRound = useEffectEvent(() => {
    const failures = [...(task.stressSummary?.failureGroups || []),...(task.stressSummary?.failures || [])];
    const first = failures.reduce((min,f) => f.round > 0 && f.round < min ? f.round : min, Infinity);
    const initialRound = round => load({direction:'jump',round},'initial');
    if (!stress) void initialRound(1);
    else if (Number.isFinite(first) && task.deviceRuns.length === 1) void initialRound(first);
    else if (task.stressSummary?.failedRounds || task.stressSummary?.unverifiedRounds || matrix.firstFailure) void search('first');
    else if (protocol && task.stressSummary?.totalRounds) void initialRound(task.stressSummary.totalRounds);
  });
  useEffect(() => {
    const guard = ticket.current;
    openInitialRound();
    return () => { guard.currentId++; };
  }, [task.id]);
  const hit = review?.hit;
  const original = [task.serialTarget && [task.serialTarget.path,task.serialTarget.baudRate].join(' · '),
    task.ipTarget && [task.ipTarget.mode,(task.ipTarget.peerHost || task.ipTarget.host) + ':' + (task.ipTarget.peerPort || task.ipTarget.port)].join(' ')].filter(Boolean);
  return <section className="run-matrix space-y-3">
    <details className="run-filter" open={Boolean(hasFailures || task.stressSummary?.failedRounds || task.stressSummary?.unverifiedRounds)}>
      <summary>{tr('失败定位')}{stress && <small>· {tr('定位轮次')}</small>}</summary>
      <div className="flex flex-wrap items-center gap-2">
        <button className={button} type="button" disabled={disabled} onClick={() => { setQuery(''); setCategory(''); void load({direction:'first'}); }}>{tr('首个失败')}</button>
        <button className={button} type="button" disabled={disabled || !review} onClick={() => search('previous')}>{tr('上一个失败')}</button>
        <button className={button} type="button" disabled={disabled || !review} onClick={() => search('next')}>{tr('下一个失败')}</button>
      </div>
      <form className="my-2 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); if (!disabled) void search('first'); }}>
        <input className={field + ' min-w-28 flex-1'} maxLength={128} value={query} onChange={e => setQuery(e.target.value)}
          aria-label={tr('搜索命令或步骤')} placeholder={tr('搜索命令或步骤')} />
        <SelectMenu compact isDark={matrix.isDark} className="w-36" value={category} ariaLabel={tr('全部失败类型')}
          onChange={value => { setCategory(value); void search('first',value); }}
          options={[{value:'',label:tr('全部失败类型')}, ...Object.entries(labels).map(([value,label]) => ({value,label}))]} />
        <button className={button} disabled={disabled} type="submit">{tr('筛选')}</button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        {stress && <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (!disabled && Number.isSafeInteger(+round) && +round > 0) void jump(+round); }}>
          <input type="number" min="1" step="1" className={field + ' w-24'} value={round} onChange={e => setRound(e.target.value)}
            aria-label={tr('输入轮次')} placeholder={tr('输入轮次')} />
          <button className={button} type="submit" disabled={disabled || !Number.isSafeInteger(+round) || +round < 1}>{tr('定位轮次')}</button>
        </form>}
        {hit && <span className="text-xs text-amber-500">{[stress && tr('第 {0} 轮',{0:hit.round}),labels[hit.category]].filter(Boolean).join(' · ')}</span>}
      </div>
    </details>
    {loading && <span role="status" className="text-xs">{tr('加载中…')}</span>}
    {notice && <p role="status" className="text-xs text-amber-500">{notice}</p>}
      {review?.rows.flatMap(row => row.warnings || []).map((warning,i) => <p key={i} className="break-all text-xs text-amber-500">{warning.detail || warning.label}</p>)}
    <TaskResultMatrix {...matrix} key={review?.revision} task={archived} review={review}
      firstFailure={review ? selection : matrix.firstFailure} onRound={jump}
      renderEvidence={(row,cell) => {
        const targetIndex = archived.deviceRuns.findIndex((run,i) => (run.originalDeviceId || run.deviceId) + ':' + i === row?.key);
        const step = cell?.step;
        const from = step?.status === 'failed' && targetIndex >= 0;
        const selectedTarget = targetIndex >= 0 ? targetIndex : hit?.targetIndex;
        return <>
          <WireEvidence transactions={step?.transactions} />
          {stress && review && selectedTarget!=null && <RoundPlayback key={[task.id,review.round,selectedTarget].join(':')} taskId={task.id} round={review.round} targetIndex={selectedTarget} button={button}/>}
          {stress && review && selectedTarget != null && <button type="button" className={button} disabled={disabled}
            onClick={() => onAnalyze({kind:'task-round',taskId:task.id,round:String(review.round),targetIndex:String(selectedTarget)})}>{tr('分析本轮')}</button>}
          {protocol && onDraft && <section className="run-protocol space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <h5 className="text-sm font-semibold">{tr('协议复测')}</h5>
              {original.length > 0 && <span className="break-all font-mono opacity-75">{original.join(' / ')}</span>}
            </div>
            <p className="leading-5 opacity-75">{tr('仅载入新草稿，不会发送。请重新核对串口或 IP 对端，运行前需再次确认。')}</p>
            <div className="flex flex-wrap gap-2">
              {(hasFailures || from || task.stressSummary?.failedRounds > 0) && <button type="button" className={button} disabled={disabled} onClick={() => load({scope:'failed'},'draft')}>{tr('仅复测失败命令和参数行')}</button>}
              {from && review && <button type="button" className={button} disabled={disabled} onClick={() => load({scope:'from',round:review.round,targetIndex,stepId:step.id},'draft')}>{tr('从失败步骤开始')}</button>}
              <button type="button" className={button} disabled={disabled} onClick={() => load({scope:'full'},'draft')}>{tr('复测完整任务')}</button>
            </div>
          </section>}
        </>;
      }} />
  </section>;
}
