import { tr, useLocale } from '../../shared/i18n.js';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CodeXml, Columns2, Copy, Ellipsis, Eye, FileCode2, Loader2, Save, X } from 'lucide-react';
import SelectMenu from '../SelectMenu.jsx';
import SshFileContextMenu from './SshFileContextMenu.jsx';
import SshMarkdownPreview from './SshMarkdownPreview.jsx';
import { isDarkTheme } from '../../shared/theme';
import { hexRows, isMarkdownPath } from '../../shared/sshMarkdown.js';
import { formatSshBytes, sshResult } from '../../shared/sshWorkspace';

export default function SshEditorTabs({ session, documents, activeDocumentId, onSelect, onEdit, onSave, onClose, onReload, loading, theme, showToast, active=true }) {
  useLocale();
  const document = documents.find(item => item.documentId === activeDocumentId) || documents[0];
  const [menu, setMenu] = useState(null);
  const [pages, setPages] = useState({});
  const [pageLoading, setPageLoading] = useState('');
  const [modes, setModes] = useState({});
  const [narrow, setNarrow] = useState(false);
  const tabList = useRef(null);
  const encodingId = useId();
  const alive = useRef(true);
  const editor = useRef(null);
  const positions = useRef(new Map());
  const openIds = useRef(new Set());
  const documentId = document?.documentId;
  const currentPage = pages[documentId];
  const preview = currentPage?.current || document;
  const sourceText = document?.readOnly ? preview.text || '' : document?.draft || '';
  const markdown = preview?.kind === 'text' && isMarkdownPath(document?.path);
  const mode = markdown ? modes[documentId] || (narrow ? 'preview' : 'split') : 'source';
  if (menu && (!active || menu.documentId !== documentId)) setMenu(null);
  const connected = session.status === 'connected';
  const button = `inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useLayoutEffect(() => {
    const list = tabList.current;
    const tab = list.querySelector('[role="tab"][aria-selected="true"]')?.parentElement;
    if (!active || !tab) return;
    const panel = list.closest('.ssh-file-editor');
    const reveal = () => {
      if (!list.clientWidth) return;
      if (markdown) setNarrow(panel.clientWidth < 560);
      const bounds = list.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      if (item.left < bounds.left || item.width > bounds.width) list.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) list.scrollLeft += item.right - bounds.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(tab);
    if (markdown) observer.observe(panel);
    return () => observer.disconnect();
  }, [markdown, active, documentId]);
  useLayoutEffect(() => {
    const ids = new Set(documents.map(item => item.documentId));
    openIds.current = ids;
    for (const key of positions.current.keys()) if (!ids.has(key)) positions.current.delete(key);
    if (Object.keys(pages).some(key => !ids.has(key))) {
      setPages(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => ids.has(key))));
    }
    if (Object.keys(modes).some(key => !ids.has(key))) {
      setModes(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => ids.has(key))));
    }
  }, [documents, pages, modes]);
  useLayoutEffect(() => {
    const area = editor.current;
    if (!area) return;
    const positionsById = positions.current;
    const mark = positionsById.get(documentId);
    if (mark) {
      area.setSelectionRange(mark.start, mark.end, mark.direction);
      area.scrollTop = mark.top;
      area.scrollLeft = mark.left;
    }
    // A detached textarea reports zero scroll offsets. Capture them while visible.
    let top = area.scrollTop, left = area.scrollLeft;
    const storeScroll = () => {
      if (area.clientHeight) { top = area.scrollTop; left = area.scrollLeft; }
    };
    area.addEventListener('scroll', storeScroll);
    return () => {
      storeScroll();
      area.removeEventListener('scroll', storeScroll);
      positionsById.set(documentId, { start: area.selectionStart, end: area.selectionEnd, direction: area.selectionDirection,
        top, left });
    };
  }, [documentId, preview?.kind]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(sourceText); showToast?.(tr("文件内容已复制")); }
    catch { showToast?.(tr("复制失败，请手动选择内容复制")); }
  };
  const page = async (direction, choice) => {
    if (pageLoading || !document?.readOnly || !connected) return;
    const captured = document;
    const reset = direction === 'encoding';
    const next = direction === 'next';
    const history = currentPage?.history || [0];
    const offset = reset ? 0 : next ? preview.nextOffset : history.at(-2) || 0;
    const encoding = reset ? choice : preview.encoding || currentPage?.encoding;
    setPageLoading(captured.documentId);
    try {
      const result = sshResult(await window.electronAPI.sshPreview({ sessionId: session.id, path: captured.path, offset,
        limit: 256 * 1024, ...(encoding && encoding !== 'auto' ? {encoding} : {}) }));
      if (result.sessionId !== session.id || result.path !== captured.path) throw new Error(tr("预览所属 SSH 会话不匹配"));
      if (alive.current && openIds.current.has(captured.documentId)) {
        if (editor.current?.dataset.documentId === captured.documentId) editor.current.scrollTop = 0;
        positions.current.delete(captured.documentId);
        setPages(previous => ({ ...previous, [captured.documentId]: { current: result, encoding:result.encoding || encoding,
          history: reset ? [0] : next ? [...history, offset] : history.slice(0, -1) } }));
      }
    } catch (error) { showToast?.(error.message); }
    finally { if (alive.current) setPageLoading(''); }
  };

  return <section aria-label={tr("SSH 文件编辑器")} className={`ssh-file-editor flex h-full min-h-0 min-w-0 flex-col rounded-lg border ${theme.card}`}>
    <div className="flex min-h-10 min-w-0 shrink-0 items-stretch gap-2 border-b border-slate-400/20">
      <div ref={tabList} role="tablist" aria-label={tr("SSH 文件标签")} className="flex min-w-0 flex-1 overflow-x-auto">
        {documents.map(item => {
          const current = item.documentId === document?.documentId;
          return <div key={item.documentId} className={`group flex min-w-0 max-w-[min(15rem,100%)] shrink-0 items-center gap-1 px-2 ${current
            ? 'bg-emerald-500/10 shadow-[inset_0_-2px_0_#10b981]' : theme.textMuted}`}>
            <button type="button" role="tab" aria-selected={current} onClick={() => {setMenu(null);onSelect(item.documentId);}}
              title={item.path+' · '+formatSshBytes(item.size)} className="flex h-full min-w-0 items-center gap-2 px-1 text-xs">
              <FileCode2 size={14} className={current?'shrink-0 text-emerald-500':'shrink-0'} />
              <span className="truncate">{item.path.split('/').at(-1) || item.path}{item.dirty ? ' ●' : ''}</span>
            </button>
            <button type="button" aria-label={tr("关闭文件 {0}", { 0: item.path })} disabled={item.saving} onClick={() => onClose(item)}
              className={`shrink-0 rounded p-1 hover:bg-slate-400/15 focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-30 ${current?'opacity-70':'opacity-0'}`}><X size={13} /></button>
          </div>;
        })}
        {!document && <span className={`px-3 py-2 text-xs ${theme.textMuted}`}>{tr("文件预览 / 编辑")}</span>}
      </div>
      {document && <div className="relative flex shrink-0 items-center gap-1 pr-2">
        {markdown && <div role="group" aria-label={tr('Markdown 视图')} className="ssh-editor-switch">
          {[
            ['source', tr('源码'), <CodeXml size={14}/>], ['split', tr('分屏'), <Columns2 size={14}/>], ['preview', tr('预览'), <Eye size={14}/>]
          ].map(([value, label, icon]) => <button type="button" key={value} data-ssh-md-mode={value}
            aria-label={label} title={label} aria-pressed={mode === value}
            onClick={() => setModes(previous => ({...previous, [documentId]:value}))}>
            {icon}<span>{label}</span>
          </button>)}
        </div>}
        {document.kind==='text' && !document.readOnly && <button type="button" onClick={() => onSave(document)}
          aria-label={tr('保存到远端')} title={tr('保存到远端')+' · Ctrl+S'} disabled={!connected || document.remoteMissing || !document.dirty || document.saving}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-emerald-500 hover:bg-emerald-500/10 disabled:text-current disabled:opacity-45">
          {document.saving?<Loader2 size={14} className="animate-spin"/>:<Save size={14}/>}<span className="ssh-save-caption">{document.saving ? tr("保存中…") : tr("保存")}</span>
        </button>}
        <button type="button" className="rounded-md p-1.5 hover:bg-slate-400/15" title={tr('更多操作')} aria-label={tr('文件操作')}
          aria-haspopup="menu" aria-expanded={Boolean(menu)} onClick={event=>{
            const rect=event.currentTarget.getBoundingClientRect();
            setMenu({x:rect.right-195,y:rect.bottom+4,documentId});
          }}><Ellipsis size={17}/></button>
      </div>}
    </div>
    {active && menu && menu.documentId===documentId && <SshFileContextMenu x={menu.x} y={menu.y} theme={theme} label={tr('文件操作')}
      onClose={()=>setMenu(null)} items={[
        {id:'copy',label:tr("复制当前内容"),disabled:preview.kind!=='text'},
        {id:'path',label:tr("复制路径")},
        {id:'reload',label:tr("重新读取远端文件"),separator:true,disabled:!connected || document.saving},
        {id:'download',label:tr("下载当前文件"),disabled:!connected || document.remoteMissing}
      ]} onAction={async action=>{
        if (action==='copy') return copy();
        if (action==='reload') return onReload(document);
        try {
          if (action==='path') { await navigator.clipboard.writeText(document.path); showToast?.(tr("远端路径已复制")); }
          if (action==='download') sshResult(await window.electronAPI.sshDownload({ sessionId:session.id, sources:[document.path] }));
        } catch (error) { showToast?.(error.message); }
      }}/>}
    {loading && <p className={`flex items-center gap-2 px-3 py-2 text-xs ${theme.textMuted}`}><Loader2 size={13} className="animate-spin" />{tr("正在打开远端文件…")}</p>}
    {!document ? <div className={`flex min-h-0 flex-1 items-center justify-center p-5 text-center text-xs leading-6 ${theme.textMuted}`}>{tr("从左侧选择文件即可查看或编辑")}<br />{tr("文件区和终端可同时操作")}</div> : <>
      {document.remoteMissing && <div role="alert" className="shrink-0 break-words px-3 py-2 text-xs text-amber-500"><p>{document.kind === 'text' ? tr("远端文件已删除，本地内容仍保留，可复制") : tr("远端文件已删除，本地预览仍保留")}</p>{document.kind === 'text' && <button type="button" onClick={copy} className={`mt-1 ${button}`}><Copy size={12} />{tr("复制草稿")}</button>}</div>}
      {document.error && !document.remoteMissing && <div role="alert" className="shrink-0 break-words px-3 py-2 text-xs text-red-500"><p>{tr(document.error)}{document.errorCode.includes('CONFLICT') ? tr("。请先复制当前修改，再重新读取远端文件后合并；不会强制覆盖。") : ''}</p>{document.kind === 'text' && !document.readOnly && <button type="button" onClick={copy} className={`mt-1 ${button}`}><Copy size={12} />{tr("复制草稿")}</button>}</div>}
      {preview.kind === 'text' ? <div className="ssh-editor-body" data-mode={mode}>
        <textarea key={documentId} ref={editor} data-document-id={documentId} aria-label={tr("SSH 文件编辑内容")} value={sourceText} readOnly={document.readOnly} spellCheck={false} maxLength={2 * 1024 * 1024} onChange={event => onEdit(document.documentId, event.target.value)} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (connected && !document.readOnly && !document.remoteMissing && document.dirty && !document.saving) onSave(document); }
          if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !document.readOnly) { event.preventDefault(); const target = event.currentTarget; const start = target.selectionStart; const end = target.selectionEnd; onEdit(document.documentId, document.draft.slice(0, start) + '\t' + document.draft.slice(end)); requestAnimationFrame(() => { if (target === editor.current) target.setSelectionRange(start + 1, start + 1); }); }
        }} className={`min-h-0 w-full flex-1 resize-none border-0 p-3 font-mono text-xs leading-5 outline-none ${theme.input}`} />
        {active && markdown && mode !== 'source' && <SshMarkdownPreview
          key={documentId+':'+(preview.offset || 0)+':'+preview.encoding} text={sourceText}
          paged={Boolean(preview.hasMore || preview.offset)} />}
      </div> : preview.kind === 'image' && /^data:image\/(png|jpeg|gif|webp);base64,/i.test(preview.dataUrl || '')
        ? <div className="min-h-0 flex-1 overflow-auto p-3"><img src={preview.dataUrl} alt={document.path.split('/').at(-1)} className="mx-auto max-h-full max-w-full object-contain" /></div>
        : <div className="min-h-0 flex-1 overflow-auto p-4 text-xs leading-5">
          <p className={theme.textMuted}>{preview.reason || tr("此文件不支持直接编辑，请下载后查看。")}</p>
          {preview.hexPreview && <>
            <p className="mt-3 mb-1 font-medium">{tr('十六进制预览 · 前 {0} 字节', {0:preview.previewBytes})}</p>
            <pre data-ssh-hex-preview="" className="w-fit select-text font-mono">{hexRows(preview.hexPreview)}</pre>
          </>}
        </div>}
      {(document.readOnly || document.dirty || !connected) && <div className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-400/20 px-3 py-1.5 text-[11px] ${theme.textMuted}`}>
        <span>{formatSshBytes(document.size)} · {document.readOnly ? tr("只读预览") : document.dirty ? tr("有未保存修改 · Ctrl+S 保存") : tr("与已读取 / 保存版本一致")}
          {!connected ? tr(" · 已断开，保留本地编辑") : ''}
          {preview.paddingBytes > 0 && <span className="ml-2">{tr('已忽略末尾 {0} 个填充字节，仅供查看。',{0:preview.paddingBytes})}</span>}
        </span>
        {document.readOnly && preview.kind !== 'image' && <div className="flex items-center gap-2">
          {Boolean(preview.hasMore || currentPage?.history.length > 1) && <>
            <button type="button" disabled={!connected || Boolean(pageLoading) || !(currentPage?.history.length > 1)} onClick={() => page('previous')} className="disabled:opacity-40">{tr("上一页")}</button>
            <span>{formatSshBytes(preview.offset || 0)}</span>
            <button type="button" disabled={!connected || Boolean(pageLoading) || !preview.hasMore} onClick={() => page('next')} className="disabled:opacity-40">{tr("下一页")}</button>
          </>}
          {pageLoading === documentId && <Loader2 size={14} className="animate-spin" />}
          <SelectMenu id={encodingId} ariaLabel={tr('预览编码')} compact isDark={isDarkTheme(theme)} className="w-28"
            disabled={!connected || Boolean(pageLoading) || document.remoteMissing}
            value={preview.encoding || currentPage?.encoding || 'auto'} onChange={value => page('encoding', value)}
            options={[{value:'auto',label:tr('自动识别')}, ...['UTF-8','GB18030','UTF-16LE','UTF-16BE'].map(value => ({value,label:value}))]} />
        </div>}
      </div>}
    </>}
  </section>;
}
