import { useLocale, tr, formatDateTime } from '../shared/i18n.js';
import { Circle, CircleCheck, Copy, Database, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import SelectMenu from './SelectMenu';
import { BaselineCoverage } from './RegressionCoverage';

function options(values, selected, label) {
  const all = new Set(values);
  if (selected) all.add(selected);
  return [{ value: '', label }, ...Array.from(all, value => ({ value, label: value }))];
}

export default function BaselineLibrary({ index, pages, isDark, busy, onDelete, showToast, children }) {
  useLocale();
  const { deviceId, query, project, source, page, selected, rows, total, loading, error, cancelled } = index;
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  const muted = isDark ? 'text-[#BDC1C6]' : 'text-slate-500';
  const action = 'wb-btn wb-compact';
  const filtered = query || project || source;
  const disabled = Boolean(loading || busy);
  async function copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      showToast?.(tr('已复制基线路径'));
    } catch { showToast?.(tr('复制失败')); }
  }

  return <section data-baseline-library="" aria-label={tr('回归基线')}
    className="qc-surface qc-library">
    <div className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-[1_1_12rem]">
          <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <Database size={15} className="text-emerald-500" />{tr('回归基线')}
            {deviceId && !loading && !error && !cancelled && <span className={`text-xs font-normal ${muted}`}>{tr('{0} 条', { 0: total })}</span>}
          </h4>
          {(selected || rows.length>0) && <p title={selected?.path} className={`mt-1 truncate text-xs ${muted}`}>{selected ? tr('已选择：{0}', { 0:selected.name }) : tr('选择一个基线用于差异对比')}</p>}
        </div>
        {children}
        {loading ? <button type="button" onClick={pages.cancel} className={action}><Loader2 className="animate-spin" size={14} />{tr('取消扫描')}</button>
          : (error || cancelled || index.issueCount>0) && <button type="button" onClick={pages.refresh} disabled={!deviceId || !!busy} className={action}><RefreshCw size={14}/>{tr('重新扫描')}</button>}
      </div>
      {(filtered || rows.length>1 || total>1 || page>1) && <div className="wb-actions wb-compact qc-filters">
        <input type="search" value={query} maxLength={160} disabled={!deviceId} aria-label={tr('搜索基线名称或版本')}
          placeholder={tr('搜索基线名称或版本')} onChange={event => pages.filter({ query:event.target.value },180)}
          className="wb-field min-w-0 flex-[2_1_13rem]" />
        {(index.projects.length > 0 || project) && <SelectMenu compact isDark={isDark} value={project} className="min-w-0 flex-[1_1_10rem]"
          ariaLabel={tr('按项目筛选')} options={options(index.projects,project,tr('全部项目'))} onChange={value => pages.filter({ project:value })} />}
        {(index.sources.length > 1 || source) && <SelectMenu compact isDark={isDark} value={source} className="min-w-0 flex-[1_1_11rem]"
          ariaLabel={tr('按来源目录筛选')} options={options(index.sources,source,tr('全部来源目录'))} onChange={value => pages.filter({ source:value })} />}
        {filtered && <button type="button" onClick={() => pages.filter({ query:'', project:'', source:'' })} className={action}>{tr('清除筛选')}</button>}
      </div>}
      {index.issueCount > 0 && <details className={`text-xs ${isDark ? 'text-amber-300' : 'text-amber-800'}`}>
        <summary className="cursor-pointer py-1">{tr('异常文件 {0} 个，修复后请重新扫描', { 0:index.issueCount })}</summary>
        {index.issueCount > index.issues.length && <p>{tr('已加载：{0}/{1}', { 0:index.issues.length, 1:index.issueCount })}</p>}
        <ul className="max-h-48 overflow-y-auto">
          {index.issues.map(issue => <li key={issue.path} className="flex items-center gap-3 border-t border-amber-500/15 py-2">
            <div className="min-w-0 flex-1">{issue.reason}<div className={`mt-1 select-text break-all ${muted}`}>{issue.path}</div></div>
            <button type="button" onClick={() => copyPath(issue.path)} className={action}><Copy size={14}/>{tr('复制路径')}</button>
          </li>)}
        </ul>
      </details>}
      {error && <p role="alert" className="break-words text-sm text-red-500">{error}</p>}
      {(loading || cancelled) && <p role="status" className={`text-xs ${muted}`}>{loading ? tr('正在加载基线...') : tr('已取消')}</p>}
      {!loading && !error && !cancelled && !rows.length && <p className="qc-empty">
        {!deviceId ? tr('请先选择在线设备') : filtered ? tr('未找到匹配的基线') : tr('当前设备暂无基线，请先采集；不会自动使用其他设备的基线')}
      </p>}
      {(index.nextCursor || page > 1) && <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-xs ${muted}`}>{tr('第 {0} 页', { 0: page })}</span>
        <div className="flex gap-2">
          <button type="button" disabled={disabled || page <= 1} onClick={pages.previous} className={action}>{tr('上一页')}</button>
          <button type="button" disabled={disabled || !index.nextCursor} onClick={pages.next} className={action}>{tr('下一页')}</button>
        </div>
      </div>}
    </div>
    {!!rows.length && <div aria-busy={loading} className="divide-y divide-slate-400/15 border-t border-slate-400/20">
      {rows.map(item => <BaselineRow key={item.path} item={item} isDark={isDark} text={text} muted={muted}
        selected={item.path === selected?.path} busy={busy === `delete:${item.path}`} disabled={disabled || !!error}
        onSelect={() => pages.select(item)} onCopy={() => copyPath(item.path)} onDelete={() => onDelete(item.path)} />)}
    </div>}
  </section>;
}

function BaselineRow({ item, selected, isDark, text, muted, busy, disabled, onSelect, onCopy, onDelete }) {
  useLocale();
  const Marker = selected ? CircleCheck : Circle;
  const details = [item.project, item.build, item.model || item.deviceId || tr("未记录设备"),
    item.platform === 'harmony' ? `Harmony/OpenHarmony ${item.systemVersion || '-'}` : `Android ${item.android || '-'}`]
    .filter(Boolean).join(' · ');
  return (
    <div className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${selected ? 'bg-[var(--control-tint)]' : ''}`}>
      <button type="button" onClick={onSelect} disabled={disabled} aria-pressed={selected} title={item.path}
        data-baseline-row="" className="min-w-0 flex flex-[1_1_14rem] items-center gap-3 text-left">
        <Marker size={16} aria-hidden="true" className={selected?'shrink-0 text-[var(--control-accent)]':'shrink-0 opacity-40'}/>
        <span className="min-w-0">
          <span className={`block truncate text-sm font-medium ${text}`}>{item.name}</span>
          <span className={`block text-xs mt-1 ${muted}`}>{details} · <BaselineCoverage item={item} isDark={isDark}/></span>
        </span>
      </button>
      <div className="wb-actions wb-compact">
        <span className={`text-xs ${muted}`}>{formatDateTime(item.capturedAt)}</span>
        <button type="button" className="wb-icon-btn wb-ghost" title={tr('复制路径')+' · '+item.path}
          aria-label={tr('复制路径')} onClick={onCopy}><Copy/></button>
        <button
          onClick={onDelete}
          disabled={disabled}
          className="wb-icon-btn wb-danger"
          title={tr("删除基线")}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
        </button>
      </div>
    </div>
  );
}
