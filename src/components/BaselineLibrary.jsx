import { useLocale, tr, formatDateTime } from '../shared/i18n.js';
import { Copy, Database, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import SelectMenu from './SelectMenu';
import { BaselineCoverage } from './RegressionCoverage';

function options(values, selected, label) {
  const all = new Set(values);
  if (selected) all.add(selected);
  return [{ value: '', label }, ...Array.from(all, value => ({ value, label: value }))];
}

export default function BaselineLibrary({ index, pages, isDark, busy, onDelete, showToast }) {
  useLocale();
  const { deviceId, query, project, source, page, selected, rows, total, loading, error, cancelled } = index;
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  const muted = isDark ? 'text-[#BDC1C6]' : 'text-slate-500';
  const action = 'wb-btn';
  const filtered = query || project || source;
  const disabled = Boolean(loading || busy);
  async function copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      showToast?.(tr('已复制基线路径'));
    } catch { showToast?.(tr('复制失败')); }
  }

  return <section data-baseline-library="" aria-label={tr('回归基线')}
    className={`min-w-0 overflow-hidden rounded-lg border ${text} ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-slate-50'}`}>
    <div className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <Database size={15} className="text-emerald-500" />{tr('回归基线')}
            {deviceId && !loading && !error && !cancelled && <span className={`text-xs font-normal ${muted}`}>{tr('{0} 条', { 0: total })}</span>}
          </h4>
          <p title={selected?.path} className={`mt-1 truncate text-xs ${muted}`}>{selected ? tr('已选择：{0}', { 0:selected.name }) : tr('选择一个基线用于差异对比')}</p>
        </div>
        {loading ? <button type="button" onClick={pages.cancel} className={action}><Loader2 className="animate-spin" size={14} />{tr('取消扫描')}</button>
          : <button type="button" onClick={pages.refresh} disabled={!deviceId || !!busy} className={action}><RefreshCw size={14}/>{tr('重新扫描')}</button>}
      </div>
      <div className="wb-actions wb-compact">
        <input type="search" value={query} maxLength={160} disabled={!deviceId} aria-label={tr('搜索基线名称或版本')}
          placeholder={tr('搜索基线名称或版本')} onChange={event => pages.filter({ query:event.target.value },180)}
          className="wb-field min-w-0 flex-[2_1_13rem]" />
        {(index.projects.length > 0 || project) && <SelectMenu compact isDark={isDark} value={project} className="min-w-0 flex-[1_1_10rem]"
          ariaLabel={tr('按项目筛选')} options={options(index.projects,project,tr('全部项目'))} onChange={value => pages.filter({ project:value })} />}
        {(index.sources.length > 1 || source) && <SelectMenu compact isDark={isDark} value={source} className="min-w-0 flex-[1_1_11rem]"
          ariaLabel={tr('按来源目录筛选')} options={options(index.sources,source,tr('全部来源目录'))} onChange={value => pages.filter({ source:value })} />}
        {filtered && <button type="button" onClick={() => pages.filter({ query:'', project:'', source:'' })} className={action}>{tr('清除筛选')}</button>}
      </div>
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
      {!loading && !error && !cancelled && !rows.length && <p className={`py-6 text-center text-sm ${muted}`}>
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
        onSelect={() => pages.select(item)} onDelete={() => onDelete(item.path)} />)}
    </div>}
  </section>;
}

function BaselineRow({ item, selected, isDark, text, muted, busy, disabled, onSelect, onDelete }) {
  useLocale();
  return (
    <div className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${selected ? 'bg-emerald-500/10' : ''}`}>
      <button type="button" onClick={onSelect} disabled={disabled} aria-pressed={selected} data-baseline-row="" className="min-w-0 flex-[1_1_14rem] text-left">
        <div className={`text-sm font-medium truncate ${text}`}>{item.name}</div>
        <div className={`text-xs mt-1 ${muted}`}>
          {item.model || item.deviceId || tr("未记录设备")} · {item.platform === 'harmony' ? `Harmony/OpenHarmony ${item.systemVersion || '-'}` : `Android ${item.android || '-'}`} · <BaselineCoverage item={item} isDark={isDark} /></div>
        {(item.project || item.build) && <div className={`mt-1 truncate text-xs ${muted}`}>{[item.project, item.build].filter(Boolean).join(' · ')}</div>}
        <div title={item.path} className={`text-[11px] mt-1 font-mono truncate ${muted}`}>{item.path}</div>
      </button>
      <div className="wb-actions wb-compact">
        <span className={`text-xs ${muted}`}>{formatDateTime(item.capturedAt)}</span>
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
