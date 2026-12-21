import { tr, getLocale, useLocale } from '../../shared/i18n.js';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, Ellipsis, ListFilter, RefreshCw, Search, Upload, X } from 'lucide-react';
import SshFileContextMenu from './SshFileContextMenu';
import SshDirectoryList from './SshDirectoryList.jsx';
import SshDirectoryPath from './SshDirectoryPath.jsx';
import useSshDirectory from './useSshDirectory.js';
import { formatSshBytes, remoteChild, remoteParent, sshResult } from '../../shared/sshWorkspace';
import { directoryRows, scopedSelection } from '../../shared/sshDirectoryView.js';
import { folderIdentity } from '../../shared/sshDirectoryFavorites.js';

function NameDialog({ operation, theme, onSubmit, onClose }) {
  useLocale();
  const ref = useRef(null);
  const id = useId();
  const [name, setName] = useState(operation.name || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { const dialog = ref.current; dialog.showModal(); return () => dialog.close(); }, []);
  const submit = async event => {
    event.preventDefault(); if (busy) return; setError(''); setBusy(true);
    try { await onSubmit(name); onClose(); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  };
  return <dialog ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} className={`m-auto w-[min(480px,calc(100vw-32px))] rounded-xl border p-4 backdrop:bg-black/50 ${theme.card} ${theme.text}`}>
    <h3 id={id} className="font-semibold">{operation.type === 'createfile' ? tr("新建远端文件") : operation.type === 'mkdir' ? tr("新建远端目录") : operation.type === 'move' ? tr("移动远端项") : tr("重命名远端项")}</h3><p className={`mt-2 break-all text-xs ${theme.textMuted}`}>{operation.path}</p>
    <form onSubmit={submit} className="mt-3 space-y-3"><label className="block space-y-1 text-xs">{operation.type === 'move' ? tr("目标绝对路径") : tr("远端名称")}<input aria-label={operation.type === 'move' ? tr("远端目标路径") : tr("远端名称")} autoFocus value={name} maxLength={operation.type === 'move' ? 4096 : 255} onChange={event => setName(event.target.value)} disabled={busy} className="wb-field w-full" /></label>{error && <p role="alert" className="text-xs text-red-500">{tr(error)}</p>}<div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={onClose} className="wb-btn">{tr("取消")}</button><button type="submit" disabled={busy || !name} className="wb-btn wb-primary">{busy ? tr("处理中…") : tr("确认")}</button></div></form>
  </dialog>;
}

export default function SshFileTree({ session, active, path, directoryRevision = 0, onPath, onOpen, onMoved, onDeleted, refreshKey, theme, showToast }) {
  useLocale();
  const [query,setQuery] = useState('');
  const [paths,setPaths] = useState([]);
  const [detailsPath,setDetailsPath] = useState('');
  const detailsId = useId(), detailsButton = useRef(null);
  const [error, setError] = useState('');
  const [operation, setOperation] = useState(null);
  const [menu, setMenu] = useState(null);
  const [busy, setBusy] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [sort, setSort] = useState('name');
  const anchor=useRef('');
  const connected = session.status === 'connected';
  const identity = folderIdentity(session);
  const resetSelection = useCallback(() => {setPaths([]); setDetailsPath(''); anchor.current=''; setMenu(null);},[]);
  const navigate = useCallback(()=>{ resetSelection(); setQuery(''); }, [resetSelection]);
  const { rootPath, nodes, expanded, recent, load } = useSshDirectory({
    sessionId:session.id, connected, active, path, directoryRevision, refreshKey, onPath, onNavigate:navigate, setError,
  });
  const button = 'wb-icon-btn wb-compact wb-ghost';
  const rows=useMemo(()=>directoryRows(rootPath,nodes,expanded,sort,showHidden,query),[rootPath,nodes,expanded,sort,showHidden,query]);
  const selectedPaths=useMemo(()=>new Set(paths),[paths]);
  const selection=useMemo(()=>paths.length ? rows.filter(item=>!item.hint && selectedPaths.has(item.path)) : [],[rows,selectedPaths,paths.length]);
  const selected=selection.length===1?selection[0]:null;
  const many=selection.length>1;
  const rootNode=nodes[rootPath];
  const downloadBlocked=!connected || busy || !selection.length || selected?.type==='symlink' || selection.length>100;
  useEffect(()=>{if (!active || !connected) setMenu(null);},[active,connected]);
  const browse=directory=>void load(directory,{asRoot:true,force:true});
  const choose=(item,event)=>{
    const next=scopedSelection(rows,paths,anchor.current,item,event);
    setDetailsPath('');
    if (!event.shiftKey || !anchor.current) anchor.current=item.path;
    setPaths(next);
    if (!connected || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (item.type==='directory') { if (query.trim()) browse(item.path); else void load(item.path); }
    else if (item.type==='file') onOpen(item.path);
  };

  const run = async action => {
    if (busy || !connected) return;
    setBusy(true); setError('');
    try { const result = sshResult(await action()); if (!result.cancelled) showToast?.(tr("SSH 文件操作已提交")); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };
  const destination = selected?.type === 'directory' ? selected.path : selected?.path ? remoteParent(selected.path) : rootPath;
  const nameSubmit = async name => {
    if (operation.type === 'move' && (!name.startsWith('/') || name.includes('\0'))) throw new Error(tr("请输入远端目标绝对路径"));
    const target = operation.type === 'move' ? name : remoteChild(['mkdir', 'createfile'].includes(operation.type) ? operation.path : remoteParent(operation.path), name);
    const result = operation.type === 'mkdir'
      ? await window.electronAPI.sshMkdir({ sessionId: session.id, parent: operation.path, name })
      : operation.type === 'createfile' ? await window.electronAPI.sshCreateFile({ sessionId: session.id, parent: operation.path, name })
        : await window.electronAPI.sshMove({ sessionId: session.id, source: operation.path, destination: target });
    sshResult(result);
    if (!result.cancelled) {
      if (['rename', 'move'].includes(operation.type)) {
        const source = result.source || operation.path; const path = result.path || target;
        onMoved?.({ source, path });
        resetSelection();
      }
      if (operation.type === 'createfile') onOpen(result.path || target);
    }
  };
  const fileAction = (action, item = selected, basePath = rootPath) => {
    const parent = item?.type === 'directory' ? item.path : item?.path ? remoteParent(item.path) : basePath;
    if (action === 'properties') { setPaths([item.path]); setDetailsPath(item.path); return; }
    if (action === 'copyPath') { void navigator.clipboard.writeText(item?.path || basePath).then(() => showToast?.(tr("远端路径已复制")), () => showToast?.(tr("复制失败，请手动复制路径"))); return; }
    if (!connected) return;
    if (action === 'open') { if (item?.type === 'directory') void load(item.path, { asRoot: true, force: true }); else if (item?.type === 'file') onOpen(item.path); }
    else if (action === 'refresh') void load(basePath, { asRoot: true, force: true });
    else if (action === 'uploadFiles' || action === 'uploadDirectory') void run(() => window.electronAPI.sshUpload({ sessionId: session.id, destination: parent, kind: action === 'uploadFiles' ? 'files' : 'directory' }));
    else if (action === 'download' && !downloadBlocked) void run(() => window.electronAPI.sshDownload({ sessionId: session.id, sources: selection.map(entry=>entry.path) }));
    else if (action === 'mkdir' || action === 'createfile') setOperation({ type: action, path: parent, name: '' });
    else if (action === 'rename' && item) setOperation({ type: 'rename', path: item.path, name: item.name });
    else if (action === 'move' && item) setOperation({ type: 'move', path: item.path, name: item.path });
    else if (action === 'delete' && item) void run(async () => {
      const result = await window.electronAPI.sshDelete({ sessionId: session.id, path: item.path });
      if (result?.success && !result.cancelled) onDeleted?.(item.path);
      return result;
    });
  };
  const openMenu = (event, item, mode = 'item') => {
    event.preventDefault(); event.stopPropagation();
    if (mode==='item' && (!item || !selectedPaths.has(item.path))) {
      setPaths(item?[item.path]:[]); anchor.current=item?.path||'';
    }
    const rect=event.currentTarget.getBoundingClientRect();
    setMenu({ x:event.clientX||rect.left+16, y:event.clientY||rect.bottom, item, rootPath, sessionId:session.id, mode });
  };
  const contextItems = menu ? [
    ...(menu.item && !many && menu.item.type !== 'symlink' ? [{ id: 'open', label: menu.item.type === 'directory' ? tr("打开目录") : tr("打开 / 编辑"), disabled: !connected }] : []),
    ...(menu.mode==='actions'?[{id:'home',label:tr('返回 SSH 主目录'),disabled:!connected}]:[]),
    { id: 'uploadFiles', label: tr("上传文件…"), disabled: !connected || busy || !menu.rootPath },
    { id: 'uploadDirectory', label: tr("上传文件夹…"), disabled: !connected || busy || !menu.rootPath },
    ...(selection.length ? [{ id: 'download', label: many ? tr('下载已选 {0} 项',{0:selection.length}) : tr("下载…"),disabled:downloadBlocked }] : []),
    { id: 'createfile', label: tr("新建远端文件"), separator:true, disabled: !connected || busy || !menu.rootPath },
    { id: 'mkdir', label: tr("新建远端目录"), disabled: !connected || busy || !menu.rootPath },
    ...(menu.item && !many ? [{ id:'rename',label:tr("重命名…"),disabled:!connected||busy },{id:'move',label:tr("移动…"),disabled:!connected||busy}] : []),
    { id:'copyPath',label:tr("复制路径"),separator:true,disabled:!menu.rootPath || many },
    { id:'refresh',label:tr("刷新"),disabled:!connected },
    ...(menu.item && !many ? [{id:'properties',label:tr("属性")},{id:'delete',label:tr("删除…"),danger:true,separator:true,disabled:!connected||busy}] : []),
  ] : [];
  const sortItems=[
    ...[['name',tr('按名称')],['size',tr('按大小')],['mtime',tr('按修改时间')]].map(([id,label])=>({id,label:(sort===id?'✓  ':'')+label})),
    {id:'hidden',label:(showHidden?'✓  ':'')+tr('显示隐藏项'),separator:true},
  ];
  const menuAction=action=>{
    if (!menu || menu.sessionId!==session.id || menu.rootPath!==rootPath) return;
    if (menu.mode==='sort') {
      if (action==='hidden') { resetSelection(); setShowHidden(current=>!current); }
      else setSort(action);
      return;
    }
    if (action==='home') browse('');
    else fileAction(action,many?null:menu.item,menu.rootPath);
  };
  const count=rows.length-(rows.at(-1)?.hint?1:0);
  const filtering=Boolean(query.trim());

  return <section aria-label={tr("SSH 远端文件")} className={`flex h-full min-h-0 min-w-0 flex-col rounded-lg border ${theme.card}`} onDragOver={event => { if (connected) event.preventDefault(); }} onDrop={event => {
    event.preventDefault(); const files = [...(event.dataTransfer?.files || [])];
    if (connected && files.length) void run(() => window.electronAPI.sshUploadDropped({ sessionId: session.id, destination: destination || rootPath }, files));
  }}>
    <div className="flex shrink-0 items-center gap-1 border-b border-slate-400/15 px-2 py-1.5">
      <h3 className="mr-auto min-w-0 truncate pl-1 text-xs font-semibold" title={tr('拖入上传 · Ctrl / Shift 多选')}>{tr('SFTP 文件')}</h3>
      <button type="button" aria-label={tr('上传 SSH 文件')} title={tr('上传文件到当前目录')} disabled={!connected || busy || !rootPath} onClick={()=>fileAction('uploadFiles')} className={button}><Upload size={14}/></button>
      <button type="button" aria-label={tr('刷新 SSH 文件')} title={tr('刷新')} disabled={!connected || rootNode?.loading} onClick={()=>browse(rootPath)} className={button}><RefreshCw size={14} className={rootNode?.loading?'animate-spin':''}/></button>
      <button type="button" aria-label={tr('SSH 文件操作')} title={tr('SSH 文件操作')} className={button} aria-haspopup="menu" onClick={event=>openMenu(event,selected,'actions')}><Ellipsis size={16}/></button>
    </div>
    <SshDirectoryPath key={JSON.stringify([session.id,identity])} root={rootPath} identity={identity} active={active} recent={recent} connected={connected}
      theme={theme} showToast={showToast} onNavigate={browse}/>
    <div className="flex shrink-0 items-center gap-1 px-2 pb-2">
      <div className="relative min-w-0 flex-1">
        <Search size={13} aria-hidden="true" className={`pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 ${theme.textMuted}`}/>
        <input type="search" aria-label={tr('搜索当前目录')} placeholder={tr('搜索当前目录')} maxLength={255} value={query}
          onChange={event=>{resetSelection();setQuery(event.target.value);}}
          onKeyDown={event=>{if (event.key==='Escape' && !event.nativeEvent.isComposing) {event.preventDefault();navigate();}}}
          className="wb-field wb-compact w-full min-w-0 pl-7 pr-8 [&::-webkit-search-cancel-button]:hidden"/>
        {query && <button type="button" aria-label={tr('清空搜索')} className={`absolute right-0 top-1/2 -translate-y-1/2 ${button}`} onClick={navigate}><X size={13}/></button>}
      </div>
      {filtering && <span role="status" className={`shrink-0 text-xs tabular-nums ${theme.textMuted}`}>{rootNode?.loading?'…':count}</span>}
      <button type="button" aria-label={tr('SSH 文件排序')} title={tr('SSH 文件排序')} className={button} aria-haspopup="menu" onClick={event=>openMenu(event,null,'sort')}><ListFilter size={14}/></button>
    </div>
    {error && <p role="alert" className="max-h-16 overflow-auto break-words px-2 pb-2 text-xs text-red-500">{tr(error)}</p>}
    {!connected && <p className={`px-3 py-2 text-xs ${theme.textMuted}`}>{tr("连接后可浏览文件；断开不会丢失已打开的编辑内容。")}</p>}
    <SshDirectoryList rows={rows} selected={selectedPaths} nodes={nodes} expanded={filtering?{}:expanded}
      key={JSON.stringify([rootPath,query,showHidden,sort])} onSelect={choose} onMenu={openMenu} theme={theme}
      fallback={!rootPath && !error ? connected?tr('正在读取主目录…'):tr('尚未连接'):''}/>
    {selection.length>0 && <div className={`shrink-0 border-t border-slate-400/15 px-2 py-1 text-xs ${theme.textMuted}`}>
      <div className="flex min-w-0 items-center gap-1">
        {many ? <button type="button" disabled={downloadBlocked} aria-label={tr('下载 SSH 选中项')}
          className="inline-flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-emerald-500 enabled:hover:bg-emerald-500/10 disabled:opacity-50" onClick={()=>fileAction('download')}>
          <ArrowDownToLine size={14} className="shrink-0"/><span className="truncate">{tr('下载已选 {0} 项',{0:selection.length})}</span>
        </button> : <>
          <button type="button" ref={detailsButton} aria-controls={detailsId} aria-label={tr('SSH 选中项属性')} aria-expanded={detailsPath===selected.path} title={selected.path}
            onKeyDown={event=>{ if (event.key==='Escape' && detailsPath===selected.path) { event.preventDefault(); event.stopPropagation(); setDetailsPath(''); } }}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left hover:bg-slate-400/10"
            onClick={()=>setDetailsPath(detailsPath===selected.path?'':selected.path)}>
            <ChevronDown size={12} className={`shrink-0 ${detailsPath===selected.path?'':'-rotate-90'}`}/>
            <span className="min-w-0 truncate">{selected.name}</span>
            {selected.type==='file' && <span className="ml-auto shrink-0 tabular-nums">{formatSshBytes(selected.size)}</span>}
          </button>
          <button type="button" aria-label={tr('下载 SSH 选中项')} title={tr('下载选中项')} disabled={downloadBlocked} onClick={()=>fileAction('download')} className={button}><ArrowDownToLine size={14}/></button>
        </>}
        <button type="button" className={button} onClick={resetSelection} aria-label={tr('取消选择')} title={tr('取消选择')}><X size={13}/></button>
      </div>
      {selection.length>100 && <p className="text-amber-500">{tr('每次最多下载 100 项，请分批选择。')}</p>}
      {selected && detailsPath===selected.path && <div id={detailsId} tabIndex={0} role="region" aria-label={tr('SSH 选中项属性')}
        onKeyDown={event=>{ if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setDetailsPath('');detailsButton.current?.focus({preventScroll:true});} }}
        className="max-h-24 space-y-1 overflow-auto break-all px-1 py-1">
        <p>{selected.path}</p>
        <p>{tr("{0} · {1} · 权限 {2}", { 0: selected.type === 'directory' ? tr("目录") : selected.type === 'symlink' ? tr("符号链接") : tr("文件"), 1: formatSshBytes(selected.size), 2: typeof selected.mode === 'number' ? (selected.mode & 0o7777).toString(8).padStart(4, '0') : selected.mode || '—' })}</p>
        <p>{tr("修改：{0}", { 0: selected.mtime ? new Date(typeof selected.mtime === 'number' && selected.mtime < 1e12 ? selected.mtime * 1000 : selected.mtime).toLocaleString(getLocale()) : '—' })}</p>
      </div>}
    </div>}
    {active && operation && <NameDialog operation={operation} theme={theme} onSubmit={nameSubmit} onClose={() => setOperation(null)} />}
    {active && menu && <SshFileContextMenu key={`${menu.x}-${menu.y}-${menu.item?.path || ''}`} x={menu.x} y={menu.y} items={menu.mode==='sort'?sortItems:contextItems} theme={theme} onClose={() => setMenu(null)} onAction={menuAction} />}
  </section>;
}
