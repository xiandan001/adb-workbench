import { tr, useLocale, getLocale } from '../shared/i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkPlus, ChevronLeft, MapPin, Search, Trash2, X } from 'lucide-react';
import { logEntryIdentity } from '../shared/logMarkers';
import AiContextButton from './AiContextButton';
import './LogLibraryDialogs.css';
import './LogMarkers.css';

export default function LogMarkers({ markers, onChange, draft, onDismissDraft, isDark, onLocate, disabled = false, portalDialog = false, returnFocus }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [removeId, setRemoveId] = useState('');
  const [locateMessage, setLocateMessage] = useState('');
  const [query, setQuery] = useState('');
  const dialogRef = useRef(null);
  const openedFromMenu = useRef(false);
  const search = useRef(null);
  const anchor = useRef(null);
  const visible = open || Boolean(draft);
  const trigger = portalDialog ? 'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-xs hover:bg-slate-400/10 disabled:opacity-40' : 'wb-btn wb-compact disabled:opacity-40';
  const matches = useMemo(() => {
    if (!open || draft) return [];
    const term = query.trim().toLowerCase();
    const rows = term ? markers.filter(({ note, entry }) =>
      [note, entry.deviceId, entry.fileName, entry.tag, entry.pkg, entry.processName].some(value => value?.toLowerCase().includes(term))
    ) : markers;
    return rows.slice().reverse();
  }, [markers, open, draft, query]);
  const selected = matches.find(item => item.id === selectedId) || matches[0];
  const removal = removeId && matches.find(item => item.id === removeId);
  const rows = selected?.context?.length ? selected.context : selected ? [selected.entry] : [];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (visible && !dialog?.open) dialog?.showModal();
    if (!visible && dialog?.open) {
      dialog.close();
      if (portalDialog && openedFromMenu.current) returnFocus?.();
      openedFromMenu.current = false;
    }
  }, [visible, portalDialog, returnFocus]);
  useEffect(() => {
    const line = anchor.current;
    if (!line) return;
    const list = line.parentElement;
    list.scrollTop = line.offsetTop - Math.max(0, (list.clientHeight - line.offsetHeight) / 2);
  }, [selected, selectedId, locateMessage]);

  function choose(id) {
    setSelectedId(id);
    setRemoveId('');
    setLocateMessage('');
  }
  function close() {
    setOpen(false);
    choose('');
    setQuery('');
    onDismissDraft();
  }
  function closeForNavigation() { openedFromMenu.current = false; close(); }
  function locate() {
    const result = onLocate(selected);
    if (result === true) closeForNavigation();
    else setLocateMessage(result);
  }

  function back() {
    const row = dialogRef.current?.querySelector('.log-marker-pick[aria-pressed=true]');
    choose('');
    requestAnimationFrame(() => row?.focus());
  }
  function cancel(event) {
    event.preventDefault();
    if (removal) setRemoveId('');
    else if (selectedId && window.matchMedia('(max-width:760px)').matches) back();
    else close();
  }

  const options = useMemo(() => {
    const date = new Intl.DateTimeFormat(locale, { dateStyle:'short', timeStyle:'medium' });
    return matches.map(marker => {
      const entry = marker.entry;
      const stamp = Number.isFinite(entry.ts) ? date.format(entry.ts) : tr('原日志未记录时间');
      return <div key={marker.id} className="log-marker-row" data-selected={selected?.id === marker.id}>
        <button type="button" className="log-marker-pick" aria-pressed={selected?.id === marker.id}
          title={marker.note} onClick={() => choose(marker.id)}>
          <strong>{marker.note}</strong>
          <small>{stamp} · {entry.deviceId || entry.fileName || tr('文件日志')}</small>
          {entry.tag && <small>{entry.tag}</small>}
        </button>
        <button type="button" className="wb-icon-btn wb-ghost log-marker-remove" aria-label={tr('移除标记 {0}', { 0: marker.note })}
          title={tr('移除标记 {0}', { 0: marker.note })} onClick={() => setRemoveId(marker.id)}><Trash2 size={14}/></button>
      </div>;
    });
  }, [matches, selected, locale]);

  const preview = useMemo(() => {
    if (!selected) return null;
    const identity = logEntryIdentity(selected.entry);
    return (selected.context?.length ? selected.context : [selected.entry]).map((entry, index) => {
      const current = entry.id === selected.entry.id && logEntryIdentity(entry) === identity;
      return <pre key={index} ref={current ? anchor : null} aria-current={current || undefined}>{entry.raw}</pre>;
    });
  }, [selected]);

  const dialog = (
    <dialog ref={dialogRef} aria-label={draft ? tr('添加问题标记') : tr('问题标记')} onCancel={cancel}
      className="log-vault log-markers" data-dark={isDark} data-editor={!!draft}>
      <header className="log-vault-head">
        <span className="log-vault-icon"><BookmarkPlus/></span>
        <h2>{draft ? tr('标记这个问题') : tr('问题标记')}</h2>
        <button type="button" aria-label={tr('关闭问题标记')} className="wb-icon-btn wb-ghost" onClick={close}><X/></button>
      </header>
      {draft ? <MarkerEditor key={draft.id} draft={draft} onClose={close} onSave={note => {
        onChange(previous => [...previous, { ...draft, note }]);
        setQuery(''); choose(draft.id); setOpen(true); onDismissDraft();
      }} /> : open && <>
        <div className="log-marker-tools">
          <div className="log-vault-search">
            <Search/>
            <input ref={search} autoFocus value={query} maxLength={240} placeholder={tr('搜索备注、设备或 Tag')}
              aria-label={tr('搜索备注、设备或 Tag')} onChange={event => { choose(''); setQuery(event.target.value); }}/>
            {query && <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('清空搜索')}
              onClick={() => { choose(''); setQuery(''); search.current?.focus(); }}><X/></button>}
          </div>
          <span className="log-vault-badge">{matches.length} / {markers.length}</span>
        </div>

        {selected ? <div className="log-marker-split" data-preview={selected.id === selectedId}>
          <div key={query} className="log-marker-list wb-compact">{options}</div>
          <section className="log-marker-preview">
            <div className="log-marker-heading wb-compact">
              <button type="button" className="log-marker-back wb-icon-btn wb-ghost" aria-label={tr('返回标记列表')} onClick={back}><ChevronLeft/></button>
              <h3 title={selected.note}>{selected.note}</h3>
            </div>
            <p className="log-vault-feedback">{tr('标记时冻结的上下文。定位仅查找当前视图，不改变过滤条件。')}</p>
            <div className="log-marker-lines" tabIndex={0} role="region" aria-label={tr('上下文')}>{preview}</div>
            {locateMessage && <p role="status" className="log-vault-feedback">{locateMessage}</p>}
            <div className="log-marker-actions">
              <AiContextButton key={selected.id} disabled={disabled} className="wb-btn wb-compact"
                context={() => ({ view: { origin: 'log-marker', title: tr('日志问题标记'), question: selected.note,
                  deviceId: selected.entry.deviceId || '', text: [selected.note, ...rows.map(entry => entry.raw)].join('\n') } })}
                onCreated={closeForNavigation}/>
              <button type="button" className="wb-btn wb-primary wb-compact" disabled={disabled} onClick={locate}>
                <MapPin size={14}/>{tr('定位原日志')}
              </button>
            </div>
          </section>
        </div> : <div className="log-vault-blank">
          <BookmarkPlus size={26}/>
          {markers.length ? tr('没有匹配的标记') : tr('还没有问题标记，例如可备注“这里开始黑屏”。')}
        </div>}
        {removal ? <div className="log-marker-confirm wb-compact">
          <strong className="block truncate">{removal.note}</strong>
          <p className="log-vault-feedback">{tr('移除这个标记？原始日志和已保存的会话不受影响。')}</p>
          <div className="log-marker-actions">
            <button type="button" className="wb-btn wb-ghost" onClick={() => setRemoveId('')}>{tr('取消')}</button>
            <button type="button" className="wb-btn wb-danger" disabled={disabled} onClick={() => {
              onChange(previous => previous.filter(marker => marker.id !== removal.id));
              if (removal.id === selected.id) choose('');
              else setRemoveId('');
            }}>{tr('确认移除')}</button>
          </div>
        </div> : <details className="log-marker-help log-vault-feedback">
          <summary>{tr('标记说明')}</summary>
          <p>{tr('点击日志时间旁的标记图标，备注问题发生的位置。标记保留原文与当时前后各最多 5 条日志，不受过滤或清空影响；请用“保存会话”持久保存。')}</p>
        </details>}
      </>}
    </dialog>
  );

  return <>
    <button type="button" disabled={disabled} className={trigger} onClick={() => { openedFromMenu.current = true; setOpen(true); }}>
      <BookmarkPlus size={13}/>{tr('问题标记')}{markers.length ? ` ${markers.length}` : ''}
    </button>
    {portalDialog ? createPortal(dialog, document.body) : dialog}
  </>;
}


function MarkerEditor({ draft, onSave, onClose }) {
  useLocale();
  const [note, setNote] = useState('');
  const stamp = Number.isFinite(draft.entry.ts) ? new Date(draft.entry.ts).toLocaleString(getLocale()) : tr('原日志未记录时间');
  return <form className="log-marker-editor" onSubmit={event => { event.preventDefault(); if (note.trim()) onSave(note.trim()); }}>
    <p className="log-vault-feedback">{stamp} · {draft.entry.deviceId || draft.entry.fileName || tr('文件日志')}{tr(' · 原文和上下文已冻结')}</p>
    <pre>{draft.entry.raw}</pre>
    <label htmlFor="log-marker-note">{tr('问题备注')}<span>{note.length}/240</span></label>
    <input autoFocus id="log-marker-note" maxLength={240} value={note} onChange={event => setNote(event.target.value)}
      placeholder={tr('例如：这里开始黑屏')} className="wb-field w-full"/>
    <div className="log-marker-actions">
      <button type="button" className="wb-btn wb-ghost" onClick={onClose}>{tr('取消')}</button>
      <button type="submit" disabled={!note.trim()} className="wb-btn wb-primary"><BookmarkPlus/>{tr('添加标记')}</button>
    </div>
  </form>;
}
