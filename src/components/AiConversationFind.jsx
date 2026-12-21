import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { conversationMatchIndex } from '../../electron/lib/ai-message-search.mjs';

export default function AiConversationFind({ active, report, initial, log, trigger, clearHighlight, onJump }) {
  useLocale();
  const [open, setOpen] = useState(Boolean(initial?.query));
  const [request, setRequest] = useState({ text:initial?.query || '', origin:initial });
  const [result, setResult] = useState(null);
  const field = useRef(null), restore = useRef(null);
  const query = request.text.trim();

  // Typing is local to this bar; only a completed match changes the chat.
  useEffect(() => {
    if (!open || !active || !query || request.composing || result) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      const index = await conversationMatchIndex(report, request.origin || { query }, () => stopped);
      if (stopped) return;
      setResult({ index, position:index?.initial ?? 0 });
      if (index && !request.origin) onJump(index.at(index.initial));
    }, request.origin ? 0 : 140);
    return () => { stopped = true; clearTimeout(timer); };
  }, [active, open, query, request, result, report, onJump]);

  function focus() {
    if (!open) {
      restore.current = log.current.ownerDocument.activeElement;
      if (result?.index) onJump(result.index.at(result.position));
      setOpen(true);
    } else {
      field.current?.focus({ preventScroll:true });
      field.current?.select();
    }
  }
  useImperativeHandle(trigger, () => focus);
  useLayoutEffect(() => {
    if (open && restore.current) {
      field.current?.focus({ preventScroll:true });
      field.current?.select();
    }
  }, [open]);

  function dismiss() {
    clearHighlight.current?.();
    setOpen(false);
    const target = restore.current;
    restore.current = null;
    if (target?.isConnected && target !== log.current.ownerDocument.body) target.focus({ preventScroll:true });
    else log.current.focus({ preventScroll:true });
  }

  // Listen in the document hosting this pane (it can be detached).
  useEffect(() => {
    if (!active || !log.current) return;
    const panel = log.current;
    const doc = panel.ownerDocument;
    const keyDown = event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const find = event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey &&
        (event.key?.toLowerCase() === 'f' || event.code === 'KeyF');
      if (!find && !(open && event.key === 'Escape')) return;
      if (!panel.getClientRects().length || doc.querySelector('dialog[open], :popover-open, [aria-modal="true"]:not(dialog,[hidden])')) return;
      const target = event.target?.closest ? event.target : doc.activeElement;
      if (panel.closest('.desk-live-page') !== target?.closest?.('.desk-live-page')) return;
      if (panel.closest('.desk-live-page') && !panel.closest('.ai-workspace-shell')?.contains(target)) return;
      event.preventDefault();
      if (find) focus();
      else dismiss();
    };
    doc.addEventListener('keydown', keyDown);
    return () => doc.removeEventListener('keydown', keyDown);
  });

  if (!open) return null;
  const total = result?.index?.total ?? 0;
  const number = total ? result.position + 1 : 0;
  const pending = query && !result;
  function edit(text, composing = false) {
    clearHighlight.current?.();
    setResult(null);
    setRequest({ text, composing });
  }
  function move(delta) {
    if (!total) return;
    const position = (result.position + delta + total) % total;
    setResult({ index:result.index, position });
    onJump(result.index.at(position));
  }
  const previous = tr('上一处匹配'), next = tr('下一处匹配');
  const label = tr('搜索当前对话');
  return <div className="ai-match-nav" data-ai-match-nav="" data-current={number} data-total={total}
    role="search" aria-label={tr('对话内匹配')}>
    <Search size={14} aria-hidden="true"/>
    <input ref={field} data-ai-match-input="" className="ai-match-query" aria-label={label}
      placeholder={label} maxLength={200} autoComplete="off" spellCheck={false} value={request.text}
      onChange={event=>edit(event.target.value,event.nativeEvent.isComposing)}
      onCompositionEnd={event=>edit(event.currentTarget.value)}
      onKeyDown={event=>{
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        move(event.shiftKey ? -1 : 1);
      }}/>
    <span className="ai-match-count" role="status" aria-atomic="true" data-empty={!!query && !pending && !total}>
      {pending ? '…' : number+' / '+total}
    </span>
    <button type="button" data-ai-match-prev="" disabled={!total} aria-label={previous} title={previous+' · Shift+Enter'} onClick={()=>move(-1)}><ChevronUp size={16}/></button>
    <button type="button" data-ai-match-next="" disabled={!total} aria-label={next} title={next+' · Enter'} onClick={()=>move(1)}><ChevronDown size={16}/></button>
    <button type="button" data-ai-match-close="" aria-label={tr('关闭')} title={tr('关闭')+' · Esc'} onClick={dismiss}><X size={14}/></button>
  </div>;
}
