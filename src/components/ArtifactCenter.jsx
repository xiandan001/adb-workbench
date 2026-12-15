import { tr, useLocale, getLocale } from '../shared/i18n';
import { memo, useCallback, useMemo, useState, useEffect, useRef } from 'react';
import { confirmAppMessage } from '../shared/appMessageDialog';
import {
  Activity,
  AlertCircle,
  Archive,
  CheckSquare,
  ClipboardCheck,
  Eye,
  FileDiff,
  FileJson,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  Wrench
} from 'lucide-react';
import { isDarkTheme } from '../shared/theme';
import { formatBytes, sortArtifacts, resolveArtifactPreviewRequest } from '../shared/artifactWorkspace';
import { measureSizes, nextSizeIds, totalSizeLabel } from '../shared/artifactSizes';
import SelectMenu from './SelectMenu';
import ArtifactPreview from './ArtifactPreview';
import EvidencePackagePreview from './EvidencePackagePreview';
import ResultActionsMenu from './ResultActionsMenu';
import { artifactTechnicalActions } from '../shared/resultActions.js';
import useArtifactViewState from '../shared/useArtifactViewState.js';

const TYPE_FILTERS = () => ([
  { id: 'all', label: tr("全部") },
  { id: 'troubleshooting', label: tr("问题排查") },
  { id: 'inspection', label: tr("设备巡检") },
  { id: 'regression', label: tr("回归差异") },
  { id: 'deviceGuard', label: tr("设备守护") },
  { id: 'performance', label: tr("性能报告") },
  { id: 'task', label: tr("任务中心") },
  { id: 'reproduction', label: tr('复现采证') }
]);

const TYPE_META = {
  troubleshooting: { icon: Wrench, color: 'text-emerald-400', bg: 'bg-emerald-500/15' },
  inspection: { icon: ClipboardCheck, color: 'text-cyan-400', bg: 'bg-cyan-500/15' },
  regression: { icon: FileDiff, color: 'text-blue-400', bg: 'bg-blue-500/15' },
  deviceGuard: { icon: ShieldCheck, color: 'text-teal-400', bg: 'bg-teal-500/15' },
  performance: { icon: Activity, color: 'text-purple-400', bg: 'bg-purple-500/15' },
  task: { icon: FileJson, color: 'text-amber-400', bg: 'bg-amber-500/15' },
  reproduction: { icon: ClipboardCheck, color: 'text-emerald-400', bg: 'bg-emerald-500/15' }
};

function ArtifactCenter({ theme, deviceId = '', showToast, showConfirm, onOpenReproduction, onOpenTaskRun, incomingArtifactRequest, onArtifactRequestHandled }) {
  const locale = useLocale();
  const isDark = isDarkTheme(theme);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listReady, setListReady] = useState(false);
  const [sizeToken, setSizeToken] = useState('');
  const listVersion = useRef(0), sizeFlight = useRef(null);
  const [deleting, setDeleting] = useState(false);
  const [exporting, setExporting] = useState('');
  const [exportResult, setExportResult] = useState(null);
  const { query, setQuery, typeFilter, setTypeFilter, sortOrder, setSortOrder, visibleCount, setVisibleCount,
    saveError, retrySave } = useArtifactViewState(deviceId);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [selectionScope, setSelectionScope] = useState(deviceId);
  if (selectionScope !== deviceId) { setSelectionScope(deviceId); setSelectedIds(new Set()); }
  const [error, setError] = useState('');
  const [previewItem, setPreviewItem] = useState(null);
  const [packageReview, setPackageReview] = useState(null);
  const [openingPackage, setOpeningPackage] = useState(false);
  const packageReader = useRef({ active: false, busy: false, id: '' });
  const handledPreviewRequest = useRef('');

  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const panel = isDark ? 'bg-[#2D2F33] border-[#3E4145]' : 'bg-white border-slate-200';
  const soft = isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-slate-50 border-slate-200';
  const input = isDark ? 'bg-[#202124] border-[#5F6368] text-[#E8EAED]' : 'bg-white border-slate-200 text-slate-700';

  const refresh = useCallback(async () => {
    const version = ++listVersion.current;
    sizeFlight.current = null;
    setLoading(true);
    setError('');
    try {
      const res = await window.electronAPI?.artifactsList?.({ deferSizes: true });
      if (version !== listVersion.current) return;
      if (res?.ok) {
        setItems(res.items || []);
        setSizeToken(res.sizeToken || '');
        setListReady(true);
      } else setError(res?.error || tr("产物列表加载失败"));
    } catch { if (version === listVersion.current) setError(tr("产物列表加载失败")); }
    finally { if (version === listVersion.current) setLoading(false); }
  }, []);

  const invalidateList = useCallback(() => { listVersion.current++; }, []);
  useEffect(() => {
    refresh();
    return invalidateList;
  }, [refresh, invalidateList]);

  useEffect(() => {
    const reader = packageReader.current;
    reader.active = true;
    return () => {
      reader.active = false;
      if (reader.id) { void window.electronAPI?.artifactCloseEvidencePackage?.({ id: reader.id }).catch(() => {}); reader.id = ''; }
    };
  }, []);

  async function openEvidencePackage() {
    const reader = packageReader.current;
    if (!reader.active || reader.busy || reader.id) return;
    reader.busy = true;
    setOpeningPackage(true); setError('');
    try {
      const result = await window.electronAPI?.artifactOpenEvidencePackage?.();
      if (!reader.active) {
        if (result?.review?.id) await window.electronAPI?.artifactCloseEvidencePackage?.({ id: result.review.id });
        return;
      }
      if (result?.cancelled) return;
      if (!result?.ok || !result.review?.id) { setError(result?.error || tr('证据包读取失败，请重新选择卓控台导出的 ZIP。')); return; }
      reader.id = result.review.id;
      setPackageReview(result.review);
    } catch { if (reader.active) setError(tr('证据包读取失败，请重新选择卓控台导出的 ZIP。')); }
    finally { reader.busy = false; if (reader.active) setOpeningPackage(false); }
  }

  function closeEvidencePackage() {
    const reader = packageReader.current;
    if (reader.id) void window.electronAPI?.artifactCloseEvidencePackage?.({ id: reader.id }).catch(() => {});
    reader.id = '';
    setPackageReview(null);
  }

  useEffect(() => {
    const request = incomingArtifactRequest;
    const result = resolveArtifactPreviewRequest(items, request, handledPreviewRequest.current, loading || !listReady || deleting || exporting || openingPackage || packageReview);
    if (!result) return;
    handledPreviewRequest.current = result.key;
    const item = result.item;
    if (item) { setPreviewItem(item); setError(''); }
    else setError(tr('所选产物已不存在，请刷新列表后重试。'));
    onArtifactRequestHandled?.(request);
  }, [incomingArtifactRequest, items, loading, listReady, deleting, exporting, openingPackage, packageReview, onArtifactRequestHandled]);

  const orderedItems = useMemo(() => {
    // A partial size ordering can move targets. Filter first until the
    // matching subset has sizes, otherwise reuse one order across queries.
    if (sortOrder === 'size' && items.some(item => item.sizeBytes === undefined)) return null;
    return sortArtifacts(items, sortOrder);
  }, [items, sortOrder]);
  const filteredItems = useMemo(() => {
    void locale;
    const keyword = query.trim().toLowerCase();
    const matches = (orderedItems || items)
      .filter(item => typeFilter === 'all' || item.type === typeFilter)
      .filter(item => {
        if (!keyword) return true;
        return [
          item.title,
          item.subtitle,
          item.typeLabel,
          item.deviceId,
          item.rootPath,
          item.reportPath
        ].some(value => String(value || '').toLowerCase().includes(keyword));
      });
    return orderedItems ? matches : sortArtifacts(matches, matches.some(item => item.sizeBytes === undefined) ? 'newest' : 'size');
  }, [orderedItems, items, query, typeFilter, locale]);

  const selectedItems = useMemo(() => { void locale; return items.filter(item => selectedIds.has(item.id)); }, [items, selectedIds, locale]);
  const filteredIds = useMemo(() => { void locale; return filteredItems.map(item => item.id); }, [filteredItems, locale]);
  const selectedCount = selectedIds.size;
  useEffect(() => {
    if (!sizeToken || loading || deleting || sizeFlight.current?.token === sizeToken) return;
    const ids = nextSizeIds(filteredItems, selectedItems, visibleCount, sortOrder);
    if (!ids.length) return;
    const ticket = { token: sizeToken, version: listVersion.current };
    sizeFlight.current = ticket;
    void measureSizes(sizeToken, ids).catch(() => new Map()).then(sizes => {
      if (sizeFlight.current !== ticket) return;
      sizeFlight.current = null;
      if (ticket.version !== listVersion.current) return;
      const asked = new Set(ids);
      setItems(previous => previous.map(item => asked.has(item.id) ? { ...item, sizeBytes: sizes.get(item.id) ?? null } : item));
    });
  }, [sizeToken, loading, deleting, filteredItems, selectedItems, visibleCount, sortOrder]);
  const filteredSelected = filteredIds.filter(id => selectedIds.has(id)).length;
  const allFilteredSelected = filteredIds.length > 0 && filteredSelected === filteredIds.length;
  const hasFilter = typeFilter !== 'all' || query.trim().length > 0;

  useEffect(() => {
    const liveIds = new Set(items.map(item => item.id));
    setSelectedIds(prev => {
      const next = new Set(Array.from(prev).filter(id => liveIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const openPath = useCallback(async (targetPath) => {
    if (!targetPath) return;
    const res = await window.electronAPI?.artifactOpenPath?.(targetPath);
    if (res && !res.ok) showToast?.(tr("打开失败：{0}", { 0: res.error || tr("未知错误") }));
  }, [showToast]);

  const exportEvidence = useCallback(async (item) => {
    if (exporting || deleting) return;
    setExporting(item.id);
    setExportResult(null);
    try {
      const result = await window.electronAPI?.artifactExport?.(item.id);
      if (result?.cancelled) return;
      if (!result?.ok) throw new Error(result?.error || tr("当前环境不支持导出证据包"));
      setExportResult({ ok: true, message: tr("「{0}」证据包已保存", { 0: item.title }), path: result.path });
    } catch (error) {
      setExportResult({ ok: false, message: tr("导出失败：{0}", { 0: error.message }) });
    } finally {
      setExporting('');
    }
  }, [exporting, deleting]);

  const toggleItem = useCallback((id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleFilteredSelection = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allFilteredSelected) filteredIds.forEach(id => next.delete(id));
      else filteredIds.forEach(id => next.add(id));
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const deleteArtifacts = useCallback(async (ids, title) => {
    const targetIds = Array.from(new Set(ids)).filter(Boolean);
    if (targetIds.length === 0 || deleting || exporting) return;
    const version = listVersion.current, wanted = new Set(targetIds);
    let targetItems = items.filter(item => wanted.has(item.id));
    setDeleting(true);
    try {
      const sizes = new Map();
      for (let i = 0; i < targetIds.length; i += 32) {
        const batch = await measureSizes(sizeToken, targetIds.slice(i, i + 32)).catch(() => new Map());
        if (version !== listVersion.current) return;
        for (const [id, bytes] of batch) sizes.set(id, bytes);
      }
      targetItems = targetItems.map(item => ({ ...item, sizeBytes: sizes.get(item.id) ?? null }));
    } finally { if (packageReader.current.active) setDeleting(false); }
    const runDelete = async () => {
      setDeleting(true);
      try {
        const res = await window.electronAPI?.artifactsDelete?.({ ids: targetIds });
        if (res?.ok) {
          invalidateList();
          setSizeToken(res.sizeToken || '');
          setItems(res.items || []);
          setSelectedIds(prev => {
            const next = new Set(prev);
            targetIds.forEach(id => next.delete(id));
            return next;
          });
          const failedCount = Array.isArray(res.failed) ? res.failed.length : 0;
          const deletedCount = Array.isArray(res.deleted) ? res.deleted.length : 0;
          if (failedCount > 0) showToast?.(tr("已删除 {0} 项，{1} 项失败", { 0: deletedCount, 1: failedCount }));
          else showToast?.(tr("已将 {0} 项产物移入回收站", { 0: deletedCount }));
        } else {
          showToast?.(tr("删除失败：{0}", { 0: res?.error || tr("未知错误") }));
        }
      } finally {
        setDeleting(false);
      }
    };

    const bullets = targetItems.slice(0, 5).map(item => `${item.typeLabel}：${item.title}`);
    if (targetItems.length > 5) bullets.push(tr("还有 {0} 项...", { 0: targetItems.length - 5 }));
    const confirmOptions = {
      title: title || tr("删除产物"),
      message: tr("确定将 {0} 项产物移入回收站吗？", { 0: targetItems.length }),
      detail: `${tr('合计容量：{0}', { 0: totalSizeLabel(targetItems) })}\n${tr("目录型产物会删除对应产物目录；性能报告/数据只删除对应文件。")}`,
      bullets,
      confirmLabel: targetItems.length > 1 ? tr("删除产物") : tr("删除"),
      tone: 'danger',
      onConfirm: runDelete
    };
    if (showConfirm) {
      showConfirm(confirmOptions);
      return;
    }
    if (await confirmAppMessage({ type: 'warning', title: confirmOptions.title, message: confirmOptions.message, detail: `${confirmOptions.detail}\n\n${bullets.join('\n')}`, confirmLabel: confirmOptions.confirmLabel })) await runDelete();
  }, [deleting, exporting, items, sizeToken, invalidateList, showToast, showConfirm]);
  const deleteItem = useCallback(target => deleteArtifacts([target.id], tr("删除产物")), [deleteArtifacts]);

  return (
    <div className="space-y-5">
      <section className={`rounded-xl border ${panel} overflow-hidden`}>
        <div className={`px-5 py-4 border-b flex items-center justify-between gap-4 ${isDark ? 'border-[#3E4145]' : 'border-slate-200'}`}>
          <div>
            <h3 className={`text-lg font-semibold ${text}`}>{tr("报告/产物中心")}</h3>
            <p className={`text-xs mt-1 ${muted}`}>{tr("统一查看问题排查、巡检、性能和任务中心产物")}</p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={openEvidencePackage} disabled={openingPackage || Boolean(previewItem || packageReview)}
              className={`${buttonClass(isDark)} min-h-9 disabled:opacity-60`}>
              {openingPackage ? <Loader2 size={15} className="motion-safe:animate-spin" /> : <FolderOpen size={15} />}{openingPackage ? tr('正在打开证据包…') : tr('离线打开证据包')}
            </button>
            <button
              onClick={refresh}
              disabled={loading || deleting}
              className={`px-3 py-2 rounded-lg border text-sm flex items-center gap-2 disabled:opacity-60 ${isDark ? 'border-[#5F6368] hover:bg-[#3E4145] text-[#E8EAED]' : 'border-slate-200 hover:bg-slate-100 text-slate-700'}`}
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />{tr("刷新")}</button>
            <ResultActionsMenu isDark={isDark} disabled={loading || deleting || Boolean(exporting)} actions={[{
              id: 'remove-filtered', label: hasFilter ? tr('删除筛选结果') : tr('清空全部产物'), danger: true, disabled: !filteredItems.length,
              onSelect: () => deleteArtifacts([...filteredIds], hasFilter ? tr('删除筛选结果') : tr('清空全部产物')),
            }]} />
          </div>
        </div>

        <div className="p-5 space-y-4">
          {saveError && <div role="status" className={`flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/25 p-3 text-xs ${muted}`}>
            <span className="min-w-0 flex-1 break-words">{tr(saveError)}</span>
            <button type="button" onClick={retrySave} className="text-emerald-600 underline">{tr('重试保存查看条件')}</button>
          </div>}
          {exportResult && (
            <div role="status" className={`rounded-lg border px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3 ${exportResult.ok ? (isDark ? 'border-emerald-500/40 text-emerald-300' : 'border-emerald-200 text-emerald-700') : (isDark ? 'border-red-500/40 text-red-300' : 'border-red-200 text-red-700')}`}>
              <span>{exportResult.message}</span>
              {exportResult.path && <button type="button" onClick={() => openPath(exportResult.path)} className="underline underline-offset-2">{tr("打开证据包")}</button>}
            </div>
          )}
          <div className="grid lg:grid-cols-[1fr_auto] gap-3">
            <div className="relative">
              <Search size={16} className={`absolute left-3 top-1/2 -translate-y-1/2 ${muted}`} />
              <input
                value={query}
                maxLength={300}
                aria-label={tr('搜索标题、设备、路径')}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={tr("搜索标题、设备、路径")}
                className={`w-full pl-9 pr-3 py-2.5 border rounded-lg text-sm outline-none focus:ring-2 focus:ring-emerald-500 ${input}`}
              />
            </div>
            <div className={`flex flex-wrap gap-1 p-1 rounded-lg border ${soft}`}>
              {TYPE_FILTERS().map(filter => (
                <button
                  key={filter.id}
                  onClick={() => setTypeFilter(filter.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    typeFilter === filter.id
                      ? 'bg-emerald-600 text-white'
                      : isDark ? 'text-[#BDC1C6] hover:bg-[#3E4145]' : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  {filter.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid sm:grid-cols-6 gap-3">
            <Stat label={tr("全部产物")} value={items.length} isDark={isDark} />
            <Stat label={tr("问题排查")} value={items.filter(item => item.type === 'troubleshooting').length} isDark={isDark} />
            <Stat label={tr("巡检报告")} value={items.filter(item => item.type === 'inspection').length} isDark={isDark} />
            <Stat label={tr("回归差异")} value={items.filter(item => item.type === 'regression').length} isDark={isDark} />
            <Stat label={tr("设备守护")} value={items.filter(item => item.type === 'deviceGuard').length} isDark={isDark} />
            <Stat label={tr("任务/性能")} value={items.filter(item => item.type === 'task' || item.type === 'performance').length} isDark={isDark} />
          </div>

          <div className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-3 ${soft}`}>
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={toggleFilteredSelection}
                disabled={filteredItems.length === 0 || deleting}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 disabled:opacity-50 ${isDark ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-white'}`}
              >
                {allFilteredSelected ? <CheckSquare size={14} /> : <Square size={14} />}
                {allFilteredSelected ? tr("取消当前选择") : tr("选择当前结果")}
              </button>
              <span className={`text-xs ${muted}`}>{tr("当前 ")}{filteredItems.length}{tr(" 项，已选 ")}{selectedCount}{tr(" 项")}{selectedCount > 0 && ` · ${totalSizeLabel(selectedItems)}`}
              </span>
              <SelectMenu id="artifact-sort" compact value={sortOrder} onChange={setSortOrder} isDark={isDark} options={[{ value: 'newest', label: tr("最新优先") }, { value: 'oldest', label: tr("最早优先") }, { value: 'size', label: tr("容量最大优先") }]} />
              {sizeToken && sortOrder === 'size' && filteredItems.some(item => item.sizeBytes === undefined) && <span role="status" className={`text-xs ${muted}`}>{tr('正在统计容量…')}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedCount > 0 && (
                <button
                  onClick={clearSelection}
                  disabled={deleting || Boolean(exporting)}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium disabled:opacity-50 ${isDark ? 'border-[#5F6368] text-[#BDC1C6] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-600 hover:bg-white'}`}
                >{tr("取消选择")}</button>
              )}
              <button
                onClick={() => deleteArtifacts(selectedItems.map(item => item.id), tr("删除所选产物"))}
                disabled={selectedCount === 0 || deleting}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 disabled:opacity-50 ${dangerButtonClass(isDark)}`}
              >
                <Trash2 size={14} />{tr("删除所选")}</button>
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/25 bg-red-500/10 text-red-400 px-4 py-3 text-sm flex items-start gap-2">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>{tr(error)}</span>
            </div>
          )}

          {loading && !listReady ? (
            <div className={`rounded-xl border ${soft} py-12 flex items-center justify-center gap-2 ${muted}`}>
              <Loader2 size={18} className="animate-spin" />
              <span className="text-sm">{tr("正在加载产物...")}</span>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className={`rounded-xl border ${soft} py-12 text-center`}>
              <FileText size={28} className={`mx-auto mb-3 ${muted}`} />
              <div className={`text-sm ${muted}`}>{tr("暂无匹配产物")}</div>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredItems.slice(0, visibleCount).map(item => (
                <ArtifactRow
                  key={item.id}
                  item={item}
                  primaryClass={theme?.button?.primary}
                  isDark={isDark}
                  text={text}
                  muted={muted}
                  selected={selectedIds.has(item.id)}
                  disabled={deleting || Boolean(exporting)}
                  exporting={exporting === item.id}
                  onExport={exportEvidence}
                  onToggleSelect={toggleItem}
                  onDelete={deleteItem}
                  onOpenPath={openPath}
                  onPreview={setPreviewItem}
                  onOpenReproduction={onOpenReproduction}
                  onOpenTaskRun={onOpenTaskRun}
                />
              ))}
              {visibleCount < filteredItems.length && <button type="button" onClick={() => setVisibleCount(count => count + 30)} className={`w-full py-3 rounded-lg border text-sm ${isDark ? 'border-[#5F6368] hover:bg-[#3E4145]' : 'border-slate-200 hover:bg-slate-50'}`}>{tr("加载更多 · 已显示 {0} / {1} 项", { 0: Math.min(visibleCount, filteredItems.length), 1: filteredItems.length })}</button>}
            </div>
          )}
        </div>
      </section>
      {previewItem && <ArtifactPreview item={previewItem} isDark={isDark} onClose={() => setPreviewItem(null)} />}
      {packageReview && <EvidencePackagePreview key={packageReview.id} review={packageReview} isDark={isDark} onClose={closeEvidencePackage} />}
    </div>
  );
}

const ArtifactRow = memo(function ArtifactRow({ item, isDark, primaryClass, text, muted, selected, disabled, exporting, onExport, onToggleSelect, onDelete, onOpenPath, onPreview, onOpenReproduction, onOpenTaskRun }) {
  useLocale();
  const meta = TYPE_META[item.type] || TYPE_META.task;
  const Icon = meta.icon;
  return (
    <div data-artifact-id={item.id} className={`rounded-xl border p-4 transition-colors ${selected ? (isDark ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-emerald-50 border-emerald-200') : (isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-white border-slate-200')}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 gap-3">
          <button
            type="button"
            onClick={() => onToggleSelect(item.id)}
            disabled={disabled}
            className={`mt-2 rounded-md p-1 transition-colors disabled:opacity-50 ${selected ? 'text-emerald-500' : muted} ${isDark ? 'hover:bg-[#3E4145]' : 'hover:bg-slate-100'}`}
            title={selected ? tr("取消选择") : tr("选择产物")}
          >
            {selected ? <CheckSquare size={18} /> : <Square size={18} />}
          </button>
          <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${meta.bg}`}>
            <Icon size={20} className={meta.color} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span title={item.title} className={`font-semibold truncate ${text}`}>{item.title}</span>
              <span className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] ${meta.bg} ${meta.color}`}>{item.typeLabel}</span>
            </div>
            <div className={`break-words text-xs mt-1 ${muted}`}>{item.subtitle || tr("产物记录")}</div>
          </div>
        </div>
        <div className={`text-xs shrink-0 ${muted}`}>{formatDate(item.updatedAt || item.createdAt)}</div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className={`min-w-0 break-all text-xs ${muted}`}>
          {item.deviceId ? tr("设备：{0}", { 0: item.deviceId }) : tr("未记录设备")} · {item.artifactCount || 0}{tr(" 项")}{' · '}{formatBytes(item.sizeBytes)}
        </div>
        <div className="flex flex-wrap gap-2">
          {item.type === 'reproduction' && onOpenReproduction && <button type="button" disabled={disabled} onClick={() => onOpenReproduction(item.sessionId || item.id)} className={`${buttonClass(isDark)} disabled:opacity-50`}><ClipboardCheck size={14} />{tr('查看复现采证')}</button>}
          {item.type === 'task' && item.taskId && onOpenTaskRun && <button type="button" disabled={disabled} onClick={() => onOpenTaskRun(item.taskId)} className={`${buttonClass(isDark)} disabled:opacity-50`}><ClipboardCheck size={14} />{tr('查看原运行')}</button>}
          <button type="button" onClick={() => onPreview(item)} disabled={disabled} className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs disabled:opacity-50 ${primaryClass || 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'}`}><Eye size={14} />{tr('查看结果')}</button>
          <button type="button" onClick={() => onExport(item)} disabled={disabled} className={`${buttonClass(isDark)} disabled:opacity-50`}>
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Archive size={14} />}
            {exporting ? tr("正在打包…") : tr("导出证据包")}
          </button>
          <ResultActionsMenu isDark={isDark} disabled={disabled} actions={artifactTechnicalActions(item, { onOpenPath, onDelete })} />
        </div>
      </div>
    </div>
  );
});

function Stat({ label, value, isDark }) {
  useLocale();
  return (
    <div className={`rounded-lg border p-3 ${isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-slate-50 border-slate-200'}`}>
      <div className={`text-xs ${isDark ? 'text-[#9AA0A6]' : 'text-slate-500'}`}>{label}</div>
      <div className={`text-xl font-semibold mt-1 ${isDark ? 'text-[#E8EAED]' : 'text-slate-800'}`}>{value}</div>
    </div>
  );
}

function buttonClass(isDark) {
  return `px-3 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 ${
    isDark ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-slate-100'
  }`;
}

function dangerButtonClass(isDark) {
  return isDark
    ? 'border-red-500/35 text-red-300 hover:bg-red-500/10'
    : 'border-red-200 text-red-600 hover:bg-red-50';
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString(getLocale(), { hour12: false });
}

export default ArtifactCenter;
