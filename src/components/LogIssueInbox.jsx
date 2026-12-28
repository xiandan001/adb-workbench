import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BookmarkPlus, ChevronDown, CircleAlert, CircleDot, ClipboardList, Link2, ListFilter, Monitor, Search, Sparkles, Timer, X } from 'lucide-react';
import { rankIssues } from '../shared/logIncidentIntelligence.js';
import { incidentChain } from '../shared/logIncidentChain.js';
import { tr, useLocale } from '../shared/i18n.js';
import { logEntryTimestamp } from '../shared/logWorkbenchModel.js';
import { logClockLabel, logTimeText } from '../shared/logTimeLabels.js';
import { normalSamples } from '../../electron/lib/incident-clusters.mjs';
import './LogIssueInbox.css';

function IncidentMembers({ rows, group, page, onPage, onSplit, onInspect, onLocate, secondary, muted }) {
  const locale = useLocale();
  const timestamp = useMemo(() => new Intl.DateTimeFormat(locale, {
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
  }), [locale]);
  const [comparison, setComparison] = useState();
  const members = group.members || [], offset = page.offset;
  const move = n => onPage({ signature: group.signature, offset: n });
  const normal = comparison && rows.includes(comparison) ? comparison : null;
  return <div className="li-members space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => onLocate(group)} className={secondary}>{tr('定位首次')}</button>
      <button type="button" disabled={!group.last} onClick={() => onLocate({ ...group, representative: group.last, context: [group.last] })} className={secondary}>{tr('定位末次')}</button>
      {group.count > 1 && <button type="button" className={secondary} onClick={() => onSplit(group.signature)}>{tr('误合并？拆开此组')}</button>}
    </div>
    <div className="flex items-center justify-between gap-2">
      <span className={muted}>{members.length ? (offset + 1) + '–' + (offset + members.length) + ' / ' + group.count : '—'}</span>
      <div className="flex gap-1"><button type="button" disabled={!offset} className={secondary} onClick={() => move(Math.max(0, Math.min(offset - 8, Math.floor((group.count - 1) / 8) * 8)))}>{tr('上一页')}</button>
        <button type="button" disabled={offset + 8 >= group.count} className={secondary} onClick={() => move(offset + 8)}>{tr('下一页')}</button></div>
    </div>
    <div className="li-member-list">
      {members.map(row => {
        const source = logEntryTimestamp(row);
        const time = source.value == null ? logEntryTimestamp(row, 'received') : source;
        return <button type="button" key={row.id} onClick={() => onInspect(row)}>
          <time title={logClockLabel(time.basis)}>{time.value == null ? '—' : timestamp.format(time.value)}</time>
          <span className="truncate">{String(row.message || row.raw).slice(0,240)}</span>
        </button>;
      })}
    </div>
    {group.members && !members.length && <p className={muted}>{tr('原始日志已不在当前保留范围内。')}</p>}
    <button type="button" className={secondary} onClick={() => setComparison(normalSamples(rows, [group]).get(group.representativeId) || null)}>{tr('对比正常样本')}</button>
    {comparison !== undefined && (normal ? <div className="space-y-1.5 break-all rounded-lg border border-current/10 p-2">
      <p className={muted}>{tr('同模块成功候选，仅作对照')}</p>
      <button type="button" className="block text-left font-mono hover:underline" onClick={() => onInspect(normal)}>{String(normal.message || normal.raw).slice(0, 280)}</button>
      <p className={muted}>{tr('首次异常')}</p>
      <button type="button" className="block text-left font-mono hover:underline" onClick={() => onInspect(group.representative)}>{String(group.representative.message || group.representative.raw).slice(0, 280)}</button>
    </div> : <p className={muted}>{tr('当前范围没有同模块成功样本。')}</p>)}
  </div>;
}

function severityLabel(value) {
  return {critical:tr('严重'), warning:tr('警告'), hint:tr('线索')}[value];
}

function categoryLabel(value) {
  return {anr:'ANR',java:tr('应用崩溃'), native:tr('原生崩溃'), memory:tr('内存不足'), system:tr('系统稳定性'),
    input:tr('输入超时'), ipc:tr('进程间通信'), blocked:tr('线程阻塞'), frames:tr('掉帧'),
    storage:tr('存储异常'), exit:tr('进程退出'), rule:tr('规则命中'), other:tr('日志线索')}[value];
}

function EvidenceChain({ chain, onInspect, onAnalyze, group, busy, secondary }) {
  const links = {thread:tr('同一线程'), process:tr('同一进程'), package:tr('同一应用')};
  const linked=chain.nodes.length>1;
  return <section className="li-chain">
    <strong>{tr('关联线索')}</strong>
    <p>{logClockLabel(chain.basis)} · {chain.limited ? tr('仅检查附近 1,200 行内的关联记录。') : tr('核对前后 30 秒的相同进程或应用。')}</p>
    {chain.nodes.map((node,index)=><div key={node.entry.id}>
      {node.link && <small>↓ {links[node.link]} · +{node.at-chain.nodes[index-1].at} ms</small>}
      <button type="button" onClick={()=>onInspect?.(node.entry)}>
        <b>{categoryLabel(node.category)}</b>
        <span>{String(node.entry.raw || '').slice(0,320)}</span>
      </button>
    </div>)}
    <p>{linked ? tr('以上为已记录的现象。首条为可疑起点，箭头表示关联而非因果。') : tr('缺少可核对的关联记录，不能确定根因。')}</p>
    <p>{tr('建议核对完整线程堆栈和同时段追踪，再按相同步骤复现。')}</p>
    {linked && <button type="button" className={secondary} disabled={busy || !onAnalyze}
      onClick={()=>onAnalyze({...group,context:chain.nodes.map(node=>node.entry)})}>{tr('分析关联证据')}</button>}
  </section>;
}
const secondary = 'wb-btn wb-compact';
const muted = 'li-muted';
const severityIcons = {critical: CircleAlert, warning: AlertTriangle, hint: CircleDot};

function IssueCard({ item, selected, rows, chainRows, busy, mode, page, onPage, onSplit, onLocate, onInspect, onSelect, onAnalyze, onMark, clock }) {
  const { group, severity, category } = item;
  const [chain, setChain] = useState(null);
  const entry = group.representative;
  const Icon = severityIcons[severity];
  const metadata = [entry?.pkg || entry?.processName, entry?.pid != null && 'PID ' + entry.pid, entry?.tag].filter(Boolean).join(' · ');
  const summary = String(entry?.message || entry?.raw || '').slice(0, 240).split(/\r?\n/)[0] || tr('错误日志线索');
  const expanded = mode && !!page && page.signature === group.signature;
  const chainOpen = !!entry && chain?.anchor === entry;
  const toggleGroup = () => {
    setChain(null);
    onPage(expanded ? null : { signature:group.signature, offset:0 });
  };
  const toggleChain = () => {
    if (expanded) onPage(null);
    setChain(chainOpen ? null : { anchor:entry, ...incidentChain(chainRows || rows,entry) });
  };
  return <article className="li-card" data-selected={selected} data-severity={severity}>
    <div className="li-card-top">
      <span className="li-type" data-severity={severity}><Icon size={13}/>{severityLabel(severity)}</span>
      <strong className="truncate">{categoryLabel(category)}</strong>
      {mode && <button type="button" className="li-group-count" aria-expanded={expanded} onClick={toggleGroup}
        aria-label={expanded ? tr('收起分组') : tr('展开分组')} title={expanded ? tr('收起分组') : tr('展开分组')}>
        ×{group.count}<ChevronDown size={13}/>
      </button>}
      <button type="button" disabled={busy || !entry || !onMark} onClick={() => onMark(group)}
        className="wb-icon-btn wb-ghost" aria-label={tr('标记此问题')} title={tr('标记此问题')}><BookmarkPlus size={15}/></button>
    </div>
    <button type="button" className="li-locate" disabled={!entry} title={tr('定位并高亮原日志')}
      onClick={() => (onLocate || onSelect)?.(group)}>
      <span className="line-clamp-2">{summary}</span>
      {metadata && <span className="li-source truncate" title={metadata}>{metadata}</span>}
      {group.label && <span className="li-source truncate" title={group.label}>{group.label}</span>}
    </button>
    <div className="li-card-tools">
      <time title={logClockLabel(group.timeBasis)}>{Number.isFinite(group.firstTime) ? clock.format(group.firstTime) : tr('时间未知')}</time>
      <button type="button" className="wb-btn wb-ghost" onClick={() => onSelect(group)} disabled={!entry || !onSelect}>
        <ClipboardList size={13}/>{tr('上下文')}
      </button>
      <button type="button" className="wb-icon-btn wb-ghost" onClick={toggleChain} disabled={!entry} aria-expanded={chainOpen}
        aria-label={chainOpen ? tr('收起关联线索') : tr('查看关联线索')} title={chainOpen ? tr('收起关联线索') : tr('查看关联线索')}>
        <Link2 size={14}/>
      </button>
      <button type="button" className="wb-btn log-toolbar-accent" onClick={() => onAnalyze(group)}
        disabled={busy || !group.context?.length || !onAnalyze} aria-label={tr('分析此问题')} title={tr('分析此问题')}>
        <Sparkles size={14}/>{tr('分析')}
      </button>
    </div>
    {chainOpen && <EvidenceChain {...{chain,onInspect,onAnalyze,group,busy,secondary}}/>}
    {expanded && <div className="li-group-detail">
      <p className="li-muted">{logClockLabel(group.timeBasis)} · {logTimeText(group.firstTime, group.reliableDate)}
        {group.count>1 && ' → '+logTimeText(group.lastTime, group.reliableDate)}</p>
      {group.distribution && <p className={`mt-1 text-[11px] ${muted}`}>{tr('时段（本机）')} · {group.distribution.map((count,i) => count ? (i === 6 ? tr('未知') : String(i*4).padStart(2,'0') + '–' + String(i*4+4).padStart(2,'0')) + ' ×' + count : '').filter(Boolean).join(' · ')}</p>}
      <IncidentMembers {...{group,page,onPage,onSplit,onInspect,onLocate,rows,secondary,muted}} />
    </div>}
  </article>;
}

function IssueTools({ desk }) {
  const {tab, selectTab, eventPanel, specialtyPanel, events} = desk;
  const views = useRef(null);
  useEffect(() => {
    if (views.current?.contains(document.activeElement)) {
      views.current.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    }
  }, [tab]);
  return <div className="li-views" ref={views}>
    <button type="button" aria-pressed={tab==='issues'} onClick={() => selectTab('issues')}><ListFilter size={14}/>{tr('问题概览')}</button>
    {eventPanel && <button type="button" aria-pressed={tab==='events'} onClick={() => selectTab('events')}>
      <Timer size={14}/>{tr('复现事件')}{events.length > 0 && <b>{events.length}</b>}
    </button>}
    {specialtyPanel && <button type="button" aria-pressed={tab==='display'} onClick={() => selectTab('display')}>
      <Monitor size={14}/>{tr('大屏专项')}
    </button>}
  </div>;
}

function matchesIssue({ group, category }, needle) {
  if (!needle) return true;
  const row = group.representative;
  return [categoryLabel(category), group.label, row?.pkg, row?.processName, row?.pid, row?.tag, row?.message || row?.raw]
    .some(value => String(value ?? '').slice(0, 2048).toLowerCase().includes(needle));
}
export default function LogIssueInbox({ desk, groups = [], selectedId = '', ungroupedIssueCount = 0,
  split, pending, onCancel, sourceLines, windowCount, truncated, ...actions }) {
  const locale = useLocale();
  const [severity, setSeverity] = useState('');
  const [search, setSearch] = useState('');
  const results = useRef(null);
  const events = useRef(null);
  const tab = desk.tab;
  const newest = desk.events[0]?.id;
  useEffect(() => {
    if (tab === 'events' && events.current) events.current.scrollTop = 0;
  }, [tab, newest]);
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, {hour12:false, hour:'2-digit',minute:'2-digit',second:'2-digit'}), [locale]);
  const ranked = useMemo(() => rankIssues(tab === 'issues' ? groups : []), [groups,tab]);
  const needle = search.trim().toLowerCase();
  const matches = useMemo(() => {
    void locale;
    return needle ? ranked.rows.filter(item => matchesIssue(item,needle)) : ranked.rows;
  }, [ranked,needle,locale]);
  const visible = severity ? matches.filter(item => item.severity === severity) : matches;
  function filter(text, rank) {
    setSearch(text);
    setSeverity(rank);
    if (results.current) results.current.scrollTop = 0;
  }
  return <section aria-label={tr('本地问题收件箱')} className="li-inbox wb-compact">
    <IssueTools desk={desk} />
    {desk.eventPanel && <div ref={events} className="li-tool-body" hidden={tab !== 'events'}>{desk.eventPanel}</div>}
    {tab === 'display' && <div className="li-tool-body">{desk.specialtyPanel}</div>}
    {tab === 'issues' && <>
      <div className="li-filters">
        <div className="li-search">
          <Search size={15} />
          <input type="text" maxLength={128} value={search} onChange={e => filter(e.target.value, severity)}
            placeholder={tr('搜索问题、应用或 Tag')} aria-label={tr('搜索问题、应用或 Tag')} />
          {search && <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('清空')} onClick={() => filter('',severity)}><X size={14}/></button>}
        </div>
        <div className="li-severity" role="group" aria-label={tr('按严重程度筛选')}>
          {['','critical','warning','hint'].map(rank => {
            const count = !rank ? matches.length : !needle ? ranked.counts[rank] : matches.filter(row=>row.severity===rank).length;
            return <button type="button" key={rank} data-severity={rank || 'all'} aria-pressed={severity===rank}
              disabled={!!rank && !count && severity!==rank} onClick={() => filter(search, severity===rank ? '' : rank)}>
              {rank ? severityLabel(rank) : tr('全部')}<b>{count}</b>
            </button>;
          })}
        </div>
      </div>
      {(pending || !!split?.length) && <div className="li-status wb-actions">
        {pending && <button type="button" className={secondary} onClick={onCancel}>{tr('取消计算')}</button>}
        {!!split?.length && <button type="button" className={secondary} onClick={() => actions.onSplit(null)}>{tr('撤销拆分')}</button>}
      </div>}
      <div ref={results} className="li-results">
        <details className="li-scope">
          <summary>
            <span>{ranked.affected ? tr('涉及 {0} 个应用、进程或模块',{0:ranked.affected}) : tr('{0} 组',{0:groups.length})}</span>
            {tr('统计范围')}<ChevronDown size={13}/>
          </summary>
          <p>{tr('原始 {0} 行 · 窗口 {1} 行 · 筛选 {2} 行', {0:sourceLines ?? '—', 1:windowCount, 2:actions.rows.length})}</p>
          <p>{tr('规则命中与错误日志只是排查线索，不代表已确认根因；原始日志保持不变。')}</p>
        </details>
        {truncated && <p className="li-notice">{tr('仅统计当前保留范围；已移出缓存且未归档的原文无法回看。')}</p>}
        {!groups.length && !pending && <p className="li-empty">{tr('当前范围没有匹配的问题线索，不等于设备没有问题。')}</p>}
        {groups.length>0 && !visible.length && <div className="li-empty">
          <p>{tr('当前条件下没有匹配的问题')}</p>
          <button type="button" className={secondary} onClick={() => filter('', '')}>{tr('查看全部')}</button>
        </div>}
        {visible.map(item => <IssueCard key={item.group.id} item={item} {...actions}
          selected={item.group.id === selectedId} clock={clock} />)}
        {ungroupedIssueCount > 0 && <p role="status" className="li-notice">{tr('另有 {0} 条问题日志未列入前 100 组，原文仍可筛选查看。',{0:ungroupedIssueCount})}</p>}
      </div>
    </>}
  </section>;
}
