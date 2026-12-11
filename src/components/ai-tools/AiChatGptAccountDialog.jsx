import { useState } from 'react';
import { Check, Circle, Loader2, Plus, Trash2, Unplug } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import AiToolsDialog from './AiToolsDialog';

export default function AiChatGptAccountDialog({ groups, profileId, appliedProfileId, can, busy, error, theme, onChoose, onAction, onClose }) {
  useLocale();
  const [removal, setRemoval] = useState(null);
  const button = `inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:opacity-50 ${theme.button.secondary}`;
  const confirm = removal && groups.some(records => records.some(record => record.id === removal.id));
  const close = () => { if (confirm) setRemoval(null); else onClose(); };

  return <AiToolsDialog key={confirm ? 'remove' : 'list'} title={confirm ? tr('删除授权记录？') : tr('ChatGPT 账户管理')}
    theme={theme} busy={busy} onClose={close}>
    {confirm ? <>
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <bdi className="break-all">{removal.account}</bdi>
        {removal.label && <span className={theme.textMuted}>· {removal.label}</span>}
      </p>
      <p className={`mt-3 text-sm leading-6 ${theme.textMuted}`}>{tr('仅从卓控台移除此授权，不会注销 ChatGPT 账户或影响其他工具。')}</p>
      {removal.restoreBuiltin && <p className="chatgpt-authorization-feedback mt-3 text-xs leading-5" data-kind="warning">
        {tr('此授权已用于本应用。删除后将恢复内置 AI，使用内置 AI 需要会员。')}
      </p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={close}>{tr('取消')}</button>
        <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
          disabled={busy || !can('chatgpt_remove')} onClick={() => onAction('chatgpt_remove', { profileId: removal.id, restoreBuiltin: removal.restoreBuiltin })}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}{tr('确认删除')}
        </button>
      </div>
    </> : <>
      <div className="space-y-4">
        {groups.map((records, groupIndex) => {
          const account = records[0].email || tr('ChatGPT 账户 {0}', { 0: groupIndex + 1 });
          return <section key={records[0].id} aria-label={account}>
            <h4 className="mb-2 break-all text-sm font-medium"><bdi>{account}</bdi></h4>
            <div className="divide-y divide-slate-400/20 overflow-hidden rounded-xl border border-slate-400/20">
              {records.map((record, index) => {
                const chosen = record.id === profileId;
                const applied = record.id === appliedProfileId;
                const label = records.length > 1 ? tr('授权记录 {0}', { 0: index + 1 }) : '';
                const removeLabel = label ? tr('删除授权记录 {0}', { 0: index + 1 }) : tr('删除');
                return <div key={record.id} className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 ${chosen ? 'bg-emerald-500/[0.07]' : ''}`}>
                  <button type="button" aria-pressed={chosen} disabled={busy} title={label ? tr('选择授权记录 {0}', { 0: index + 1 }) : account}
                    className="flex min-w-36 flex-1 items-center gap-2.5 rounded py-1 text-left text-xs" onClick={() => onChoose(record.id)}>
                    {chosen ? <Check size={16} className="shrink-0 text-emerald-500" /> : <Circle size={15} className={`shrink-0 ${theme.textMuted}`} />}
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {label && <span className="font-medium">{label}</span>}
                      <span className={record.connected ? 'chatgpt-authorization-copy' : theme.textMuted} data-eligible={record.connected}>
                        {record.connected ? tr('已连接') : tr('已断开')}
                      </span>
                      {applied && <span className={theme.textMuted}>{tr('已用于本应用')}</span>}
                    </span>
                  </button>
                  <div className="ml-auto flex flex-wrap items-center gap-1">
                    {can('chatgpt_sign_in') && <button type="button" data-oai-siwc-button="" disabled={busy}
                      className="rounded-lg px-2 py-2 text-xs hover:bg-slate-400/15 disabled:opacity-50"
                      onClick={() => onAction('chatgpt_sign_in', { profileId: record.id })}>{tr('重新授权')}</button>}
                    {can('chatgpt_disconnect') && <button type="button" disabled={busy || !record.connected}
                      aria-label={[tr('断开 ChatGPT 账户'), account, label].filter(Boolean).join(' · ')} title={tr('断开 ChatGPT 账户')}
                      style={record.connected ? undefined : { visibility: 'hidden' }}
                      className={`rounded-lg p-2 hover:bg-slate-400/15 disabled:opacity-50 ${theme.textMuted}`}
                      onClick={() => onAction('chatgpt_disconnect', { profileId: record.id })}><Unplug size={15} /></button>}
                    {can('chatgpt_remove') && <button type="button" disabled={busy} title={removeLabel}
                      aria-label={removeLabel + ' · ' + account}
                      className="chatgpt-remove flex items-center gap-1.5 rounded-lg p-2 text-xs hover:bg-red-500/10 disabled:opacity-50"
                      onClick={() => setRemoval({ id: record.id, account, label, restoreBuiltin: applied })}>
                      <Trash2 size={14} />{tr('删除')}
                    </button>}
                  </div>
                </div>;
              })}
            </div>
          </section>;
        })}
      </div>
      <div className="mt-5 flex flex-wrap justify-between gap-2">
        {can('chatgpt_sign_in') && <button type="button" data-oai-siwc-button="" className={button} disabled={busy}
          onClick={() => onAction('chatgpt_sign_in', { addAccount: true })}><Plus size={14} />{tr('添加其他账户或工作区')}</button>}
        <button type="button" className={`ml-auto ${button}`} disabled={busy} onClick={close}>{tr('关闭')}</button>
      </div>
    </>}
    {error && <p role="alert" data-kind="error" className="chatgpt-authorization-feedback mt-3 text-xs leading-5">{tr(error)}</p>}
  </AiToolsDialog>;
}
