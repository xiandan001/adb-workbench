import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Copy, Download, File, Folder, RefreshCw, Search, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import WindowedDeviceList from './WindowedDeviceList';

const androidShortcuts = ['/sdcard', '/system/app', '/system_ext/app', '/product/priv-app', '/data/app'];
const harmonyShortcuts = ['/data/local/tmp'];

export default function DeviceFileBrowser({ theme, isOnline, isHarmony, path, items, loaded, loading, error,
  onBrowsePath, onPullFile, isPulling, showToast }) {
  useLocale();
  const [filter, setFilter] = useState('');
  const section = useRef(null);
  const requested = useRef('');
  const dark = isDarkTheme(theme);
  const border = dark ? 'border-[#3E4145]' : 'border-slate-200';
  const button = `rounded-md border px-2 py-1.5 text-xs transition-colors disabled:opacity-50 ${theme.button.secondary}`;
  const iconButton = `inline-flex shrink-0 items-center gap-1 ${button}`;

  useEffect(() => {
    if (!isOnline || loaded || loading || error || requested.current || !onBrowsePath) return;
    let active = true;
    const loadVisible = () => {
      if (!active || requested.current) return;
      requested.current = path;
      onBrowsePath(path);
    };
    if (typeof IntersectionObserver !== 'function') { loadVisible(); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); loadVisible(); }
    });
    observer.observe(section.current);
    return () => { active = false; observer.disconnect(); };
  }, [isOnline, loaded, loading, error, path, onBrowsePath]);

  function browse(next) {
    if (!isOnline) return;
    if (next !== path) setFilter('');
    requested.current = next;
    onBrowsePath?.(next);
  }
  async function copyPath(value) {
    try {
      await navigator.clipboard.writeText(value);
      showToast?.(tr('路径已复制: {0}', { 0: value }));
    } catch { showToast?.(tr('复制失败')); }
  }
  const entries = useMemo(() => (items || []).filter(item => item.name !== '.' && item.name !== '..'), [items]);
  const matches = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? entries.filter(item => item.name.toLowerCase().includes(needle)) : entries;
  }, [entries, filter]);
  const parts = path.split('/').filter(Boolean);
  const crumbs = [{ label: '/', path: '/' }, ...parts.map((label, index) => ({ label, path: '/' + parts.slice(0, index + 1).join('/') }))];

  return <section data-device-file-browser ref={section} aria-label={tr('设备文件')} className={`min-w-0 space-y-3 rounded-lg border p-4 ${border} ${dark ? 'bg-[#202124]/70' : 'bg-white'}`}>
    <header className="flex items-center gap-2">
      <Folder size={16} className="text-purple-500" aria-hidden="true" />
      <h5 className={`text-sm font-semibold ${theme.text}`}>{tr('设备文件')}</h5>
      {loaded && <span className={`text-xs tabular-nums ${theme.textMuted}`}>{tr('{0} 项', { 0: entries.length })}</span>}
      <button type="button" className={`ml-auto ${iconButton}`} disabled={!isOnline || loading} onClick={() => browse(path)}
        aria-label={tr('刷新当前目录')} title={tr('刷新当前目录')}><RefreshCw size={13} className={loading ? 'animate-spin' : ''} />{tr('刷新')}</button>
    </header>
    <div className={`flex min-w-0 items-center gap-1 rounded-lg border px-2 py-1 ${border}`}>
      <nav aria-label={tr('目录导航')} className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
        {crumbs.map((crumb, i) => <span key={crumb.path} className="inline-flex min-w-0 max-w-full items-center gap-0.5">
          {i > 0 && <ChevronRight size={12} aria-hidden="true" className={`shrink-0 ${theme.textMuted}`} />}
          {i === crumbs.length - 1 ? <span aria-current="location" title={path} className={`truncate px-1.5 py-1 font-mono text-xs font-semibold ${theme.text}`}>{crumb.label}</span>
            : <button type="button" disabled={!isOnline} title={crumb.path} onClick={() => browse(crumb.path)}
              className={`min-w-6 truncate rounded px-1.5 py-1 font-mono text-xs hover:underline disabled:opacity-50 ${theme.textMuted}`}>{crumb.label}</button>}
        </span>)}
      </nav>
      <button type="button" aria-label={tr('复制路径')} title={tr('复制路径')} onClick={() => copyPath(path)} className={`shrink-0 rounded p-1.5 ${theme.textMuted}`}><Copy size={14} /></button>
    </div>
    <div className="flex flex-wrap gap-1.5">
      {(isHarmony ? harmonyShortcuts : androidShortcuts).map(value => <button type="button" key={value} disabled={!isOnline || value === path && loaded && !error}
        aria-current={value === path ? 'location' : undefined} className={button} onClick={() => browse(value)}>{value}</button>)}
    </div>
    <div className={`flex min-w-0 items-center gap-2 rounded-lg border px-2.5 focus-within:outline focus-within:outline-1 ${theme.input}`}>
      <Search size={14} className={theme.textMuted} aria-hidden="true" />
      <input type="search" aria-label={tr('筛选当前目录')} placeholder={tr('筛选当前目录')} value={filter} onChange={e => setFilter(e.target.value)}
        className={`min-w-0 flex-1 bg-transparent py-2 text-sm outline-none [&::-webkit-search-cancel-button]:hidden ${theme.text}`} />
      {filter && <button type="button" aria-label={tr('清除筛选')} title={tr('清除筛选')} onClick={() => setFilter('')} className={`rounded p-1 ${theme.textMuted}`}><X size={13} /></button>}
    </div>
    {error && <div role="alert" className={`flex items-center justify-between gap-2 text-xs ${dark ? 'text-amber-300' : 'text-amber-800'}`}>
      <span className="min-w-0 break-words">{error}</span><button type="button" className={button} disabled={!isOnline || loading}
        onClick={() => browse(requested.current || path)}>{tr('重试')}</button>
    </div>}
    <WindowedDeviceList key={JSON.stringify([path, filter])} aria-busy={!!loading} className={`max-h-72 overflow-auto rounded-lg border ${border}`}
      items={loaded ? matches : []} itemHeight={44} itemKey={item => item.path} separators={`${dark ? 'divide-[#3e4145]' : 'divide-slate-100'} divide-y`}
      empty={<p role="status" className={`p-4 text-center text-sm ${theme.textMuted}`}>{!isOnline && !loaded ? tr('设备未连接')
        : !loaded ? (error ? tr('无法读取设备目录。') : loading ? tr('加载中...') : tr('待读取目录'))
        : filter.trim() ? tr('没有匹配的文件或目录') : tr('目录为空')}</p>}>
      {item => item.isDirectory ? <button data-file-row="" type="button" disabled={!isOnline} onClick={() => browse(item.path)}
          title={item.name} className={`flex h-full w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-current/5 disabled:opacity-50 ${theme.text}`}>
          <Folder size={15} className="shrink-0 text-amber-500" /><span className="min-w-0 flex-1 truncate">{item.name}</span><ChevronRight size={14} className={theme.textMuted} />
        </button> : <div data-file-row="" className="flex h-full items-center gap-2 px-3 py-1.5">
          <File size={15} className={`shrink-0 ${theme.textMuted}`} /><span title={item.name} className={`min-w-0 flex-1 truncate text-sm ${theme.text}`}>{item.name}</span>
          <button type="button" title={tr('复制路径')} className={iconButton} onClick={() => copyPath(item.path)}><Copy size={12} />{tr('复制')}</button>
          <button type="button" disabled={!isOnline || isPulling(item.path)} onClick={() => onPullFile?.(item.path)} className={iconButton}>
            {isPulling(item.path) ? <RefreshCw size={12} className="animate-spin" /> : <Download size={12} />}{isPulling(item.path) ? tr('拉取中') : tr('拉取')}
          </button>
        </div>}
    </WindowedDeviceList>
  </section>;
}
