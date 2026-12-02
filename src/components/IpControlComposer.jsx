import { lazy, Suspense, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Code2, Send, Star } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { formatHex } from '../shared/serialFormat.js';
import { inspectHex, ipControlError } from '../shared/ipControlModel.js';
import IpControlSavedCommands from './IpControlSavedCommands.jsx';

const ProtocolPanel = lazy(() => import('./Rs232ProtocolPanel.jsx'));
const memoryScope = { workspace: 'rs232', schemeId: 'ip-control' };

export default function IpControlComposer({ theme, isDark, showToast, mode, sending, canSend, sendBlockedReason, onSend, commandRevision, active = true }) {
  useLocale();
  const toolsId = useId();
  const [draft, setDraft] = useState(''), [protocolOpen, setProtocolOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  if (!active && protocolOpen) setProtocolOpen(false);
  const input = useRef(null), validation = useMemo(() => inspectHex(draft, mode), [draft, mode]);
  const compact = useMemo(() => validation.code ? '' : draft.replace(/[ \t\r\n]/g, '').toUpperCase(), [draft, validation.code]);
  const field = `w-full min-w-0 rounded-lg border px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-emerald-500 ${theme.input}`;
  const button = `inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  function fill(hex) {
    if (!active || inspectHex(hex).code) return false;
    setDraft(hex); setProtocolOpen(false); showToast?.(tr('已填入发送区，尚未发送'));
    requestAnimationFrame(() => input.current?.focus()); return true;
  }
  function submit() { if (active && !validation.code && canSend && !sending) onSend(draft); }
  return <div data-serial-send-card className="min-w-0 space-y-3 rounded-xl border border-slate-400/20 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor="ip-control-send" className="text-sm font-semibold">{tr('发送数据')}</label>
      <span className={`rounded-lg border border-slate-400/20 px-3 py-1.5 text-xs ${theme.textMuted}`} aria-label={tr('发送格式')}>HEX</span>
    </div>
    <textarea id="ip-control-send" ref={input} aria-label={tr('IP Control 发送内容')} rows={4} spellCheck={false} value={draft} placeholder={tr('输入 HEX 数据')}
      onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.ctrlKey && e.key === 'Enter' && !e.isComposing && !e.nativeEvent?.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); } }} className={`${field} resize-y font-mono`} />
    <div className={`relative flex min-w-0 flex-wrap items-start justify-between gap-x-2 gap-y-1 text-xs ${theme.textMuted}`}>
      <span>{draft && validation.code ? <span role="alert" className="text-amber-600">{ipControlError(validation.code)}</span>
        : mode === 'udp' ? <>{validation.bytes} B · {tr('UDP 单次最多 65507 B')}</> : tr('待发送 {0} B · 单次最多 64 KiB', { 0: validation.bytes })}</span>
      <details className="min-w-0">
        <summary className="cursor-pointer underline decoration-current/30 underline-offset-2">{tr('编辑器操作')}</summary>
        <div className={`absolute bottom-full right-0 z-20 mb-1 w-full max-w-xs space-y-2 rounded-lg border p-3 shadow-xl ${theme.card} ${theme.text}`}>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={button} disabled={!compact} onClick={() => setDraft(formatHex(compact))}>{tr('整理 HEX')}</button>
            <button type="button" className={button} disabled={!draft} onClick={() => setDraft('')}>{tr('清空输入')}</button>
          </div>
          <p className={`leading-5 ${theme.textMuted}`}>{tr('HEX 严格发送原始字节，不追加换行；整理只修改显示格式。')}</p>
        </div>
      </details>
    </div>
    <p className={`text-xs ${theme.textMuted}`}>{sending || canSend ? tr('写入成功不代表设备已执行或回应。') : sendBlockedReason || ipControlError('NOT_CONNECTED')}</p>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => setProtocolOpen(true)} className={button}><Code2 size={15} />{tr('RS232 协议面板')}</button>
    </div>
    <div data-serial-send-actions className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-400/15 pt-2.5">
      <button type="button" className={button} aria-expanded={commandsOpen} aria-controls={commandsOpen ? toolsId : undefined} onClick={() => setCommandsOpen(previous => !previous)}><Star size={14} />{tr('命令工具')}<ChevronDown size={13} className={commandsOpen ? 'rotate-180' : ''} /></button>
      <button type="button" aria-label={tr('发送')} disabled={!active || !canSend || sending || Boolean(validation.code)} onClick={submit} className={`ml-auto inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${theme.button.primary}`}><Send size={14}/>{sending ? tr('写入中…') : tr('发送')}<span aria-hidden="true" className="hidden text-[10px] opacity-75 sm:inline">Ctrl+Enter</span></button>
    </div>
    {compact && <details aria-label={tr('实际发送字节预览')} className={`rounded-lg border border-slate-400/20 px-3 py-2 text-xs ${theme.textMuted}`}>
      <summary className="cursor-pointer font-medium">{tr('查看实际发送字节')}</summary>
      <span className="mt-2 block">{tr('实际发送字节（HEX）')}{validation.bytes > 32 && tr(' · 仅预览前 32 B')}</span>
      <code className="mt-1 block break-all leading-5">{formatHex(compact.slice(0, 64))}{validation.bytes > 32 ? ' …' : ''}</code>
    </details>}
    <div id={toolsId} hidden={!commandsOpen} className="space-y-3 rounded-lg border border-slate-400/20 p-3">
      <IpControlSavedCommands expanded={commandsOpen} desk theme={theme} draft={compact} revision={commandRevision} onFill={hex => fill(formatHex(hex))} />
    </div>
    {active && protocolOpen && <Suspense fallback={<p role="status">{tr('正在打开协议面板…')}</p>}><ProtocolPanel theme={theme} isDark={isDark} memoryScope={memoryScope} onClose={() => setProtocolOpen(false)} onUse={frame => fill(frame?.hex)} /></Suspense>}
  </div>;
}
