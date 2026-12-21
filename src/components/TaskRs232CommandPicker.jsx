import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Code2, Pencil, Plus, Search, X } from 'lucide-react';
import { confirmAppMessage, trapAppMessageFocus } from '../shared/appMessageDialog.js';
import { tr, useLocale } from '../shared/i18n.js';
import { getProtocolParameters } from '../shared/rs232Protocol.js';
import { defaultProtocolPreferences, readProtocolPreferences, saveProtocolPreferences, upsertProtocolCommand } from '../shared/rs232ProtocolPreferences.js';
import { formatHex } from '../shared/serialFormat.js';
import { filterTaskProtocolRows, MAX_REVIEW_HEX_INPUT, normalizeTaskReviewHex, taskProtocolRestriction, taskProtocolRows, taskProtocolSnapshot } from '../shared/taskRs232Picker.js';
import Rs232ProtocolCommandEditor from './Rs232ProtocolCommandEditor.jsx';
import SelectMenu from './SelectMenu.jsx';

const fallbackTheme = isDark => ({
  card: isDark ? 'bg-[#202124] border-[#5F6368]' : 'bg-white border-slate-200',
  text: isDark ? 'text-[#E8EAED]' : 'text-slate-800',
  textMuted: isDark ? 'text-[#BDC1C6]' : 'text-slate-500',
  input: isDark ? 'bg-[#2D2F33] border-[#5F6368]' : 'bg-slate-50 border-slate-200',
  button: { secondary: isDark ? 'bg-[#3E4145] text-[#E8EAED] hover:bg-[#515457]' : 'bg-slate-100 text-slate-700 hover:bg-slate-200', primary: 'bg-emerald-700 text-white hover:bg-emerald-600' },
});

function statusLabel(row) {
  if (row.singleKind === 'receive') return tr('等待设备上报');
  if (row.singleKind === 'review') return tr('需核对报文');
  if (row.singleOnly) return tr('限单次任务');
  const restriction = taskProtocolRestriction(row);
  if (restriction === 'reference') return tr('上报参考');
  if (restriction === 'review' || restriction === 'custom-review') return tr('回包待核对');
  if (restriction) return tr('仅供查阅');
  if (row.coverage === 'ack-only') return tr('仅接收回执');
  return row.role === 'read' ? tr('只读查询') : tr('运行前确认');
}

function restrictionText(code, row) {
  if (code === 'single-stress') return row.singleKind === 'receive' ? tr('等待上报仅在单次任务中可用。')
    : tr('这条指令仅可加入单次任务，执行前需单独确认，不参加压测。');
  if (code === 'reference') return tr('这是设备主动上报参考，不可作为任务命令。');
  if (code === 'review') return tr('协议或回包定义待核对，不加入自动任务。');
  if (code === 'custom-review') return tr('请核对自定义模板并配置最终回包规则，再加入任务。');
  return tr('此命令仅供查阅，不加入自动任务。');
}

function ReviewInput({ review, valid, onChange, onConfirm, theme }) {
  return <section className={`min-w-0 space-y-2 rounded-lg border p-3 text-xs ${theme.input}`}>
    <p className="leading-5">{tr('原始协议定义存在疑点。请从设备的实测或已核对文档取得完整发送报文，包含长度和适用校验字节；应用不会猜测修正。')}</p>
    <label className="grid gap-1.5"><span className="font-semibold">{tr('已核对的发送 HEX')}</span>
      <textarea rows={3} maxLength={MAX_REVIEW_HEX_INPUT} spellCheck={false} autoCapitalize="off" value={review.hex}
        onChange={event => onChange(event.target.value)} className={`w-full resize-y rounded-lg border p-2 font-mono outline-none focus:ring-2 focus:ring-emerald-500 ${theme.input}`} /></label>
    {review.hex.trim() && !valid && <p role="alert" className="text-amber-600 dark:text-amber-300">{tr('请检查 HEX 帧的字节、长度和校验，应用不会自动修正。')}</p>}
    <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 shrink-0 accent-emerald-500" disabled={!valid}
      checked={review.confirmed} onChange={event => onConfirm(event.target.checked)} />{tr('我已核对发送字节与目标设备的协议一致。')}</label>
  </section>;
}

function ParameterInputs({ parameters, values, onChange, isDark, theme, locale }) {
  const field = `min-h-10 w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500 ${theme.input}`;
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2">
    {parameters.map(parameter => {
      const label = parameter.labels?.[locale] || parameter.label || parameter.key;
      const value = values[parameter.key] ?? '';
      if (parameter.options?.length) return <div className="grid min-w-0 gap-1.5 text-xs" key={parameter.key}>
        <span>{label}</span><SelectMenu ariaLabel={label} isDark={isDark} value={String(value)} onChange={next => onChange(parameter.key, next)}
          options={[{ value: '', label: tr('请选择参数') }, ...parameter.options.map(option => ({ value: String(option.value), label: option.labels?.[locale] || option.label }))]} />
      </div>;
      if (parameter.type === 'hex') return <label key={parameter.key} className="grid min-w-0 gap-1.5 text-xs sm:col-span-2">
        <span>{label}</span><textarea value={value} rows={3} maxLength={Math.min(262108, parameter.maxBytes * 4)} spellCheck={false} autoCapitalize="off"
          placeholder={tr('输入 HEX 数据')} className={`${field} resize-y font-mono`} onChange={event => onChange(parameter.key, event.target.value)} />
      </label>;
      return <label key={parameter.key} className="grid min-w-0 gap-1.5 text-xs">
        <span>{label}</span><input value={value} maxLength={parameter.type === 'ascii' ? parameter.maxBytes || 247 : 8} spellCheck={false}
          onChange={event => onChange(parameter.key, event.target.value)} className={field}
          placeholder={parameter.type === 'byte' ? tr('十进制 {0}–{1}，或 0x 前缀 HEX', { 0: parameter.min, 1: parameter.max }) : tr('输入 ASCII 数据')} />
      </label>;
    })}
  </div>;
}

function ReplySummary({ row, theme }) {
  const rule = row.command.replyCheck;
  const caption = rule?.kind === 'exact' ? tr('固定回包') : rule?.kind === 'range' ? tr('单字节范围') : rule?.kind === 'payload' ? tr('数据长度') : '';
  const value = rule?.kind === 'exact' ? formatHex(rule.expectedHex) : rule?.kind === 'range' ? `${rule.min}–${rule.max}`
    : rule?.kind === 'payload' ? tr('允许 {0}–{1} 字节', { 0: rule.minBytes, 1: rule.maxBytes }) : row.command.sourceResponse || row.command.ack2 || row.command.ack1;
  if (['raw', 'review'].includes(row.singleKind)) return <section className={`min-w-0 space-y-1.5 rounded-lg border p-3 ${theme.input}`}>
    <h4 className="text-xs font-semibold">{tr('设备结果未验证')}</h4>
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('没有可用于判定的最终回包，发送或收到数据均不判 PASS / FAIL。')}</p>
  </section>;
  return <section className={`min-w-0 space-y-1.5 rounded-lg border p-3 ${theme.input}`}>
    <h4 className="text-xs font-semibold">{tr('回包校验')}{caption ? ` · ${caption}` : ''}</h4>
    {row.coverage === 'ack-only' && <p className={`text-xs ${theme.textMuted}`}>{tr('只有通用回执，没有该命令独立的最终回包，不判 PASS / FAIL。')}</p>}
    {value && <code className={`block select-text break-all text-xs ${theme.textMuted}`}>{value}</code>}
  </section>;
}

export default function TaskRs232CommandPicker({ currentId, onlyId, mode, isDark, theme: providedTheme, onClose, onApply }) {
  const locale = useLocale(), title = useId(), listId = useId();
  const theme = providedTheme || fallbackTheme(isDark);
  const dialog = useRef(null), search = useRef(null), alive = useRef(true), dirty = useRef(false), saving = useRef(false), gate = useRef(false);
  const [boot] = useState(() => {
    try { return { preferences: readProtocolPreferences(), error: '' }; }
    catch (error) { return { preferences: defaultProtocolPreferences(), error: error.message }; }
  });
  const [preferences, setPreferences] = useState(boot.preferences), [error, setError] = useState(boot.error);
  const [query, setQuery] = useState(''), [protocol, setProtocol] = useState(''), [category, setCategory] = useState('');
  const [activeId, setActiveId] = useState(currentId), [selectedId, setSelectedId] = useState(currentId);
  const [values, setValues] = useState({}), [editor, setEditor] = useState(null), [busy, setBusy] = useState(false);
  const [review, setReview] = useState({ hex: '', confirmed: false });
  const rows = useMemo(() => taskProtocolRows(preferences, locale).filter(row => !onlyId || row.id === onlyId), [preferences, locale, onlyId]);
  const filtered = useMemo(() => filterTaskProtocolRows(rows, { query, protocol, category }), [rows, query, protocol, category]);
  const active = filtered.find(row => row.id === activeId) || filtered[0];
  const selected = rows.find(row => row.id === selectedId);
  const restriction = taskProtocolRestriction(selected, mode);
  const receive = selected?.singleKind === 'receive';
  const needsReview = selected?.singleKind === 'review';
  const reviewedHex = useMemo(() => normalizeTaskReviewHex(selected, review.hex), [selected, review.hex]);
  const categories = [...new Map(rows.map(row => [row.category, { value: row.category, label: row.categoryLabel }])).values()];
  const details = useMemo(() => {
    if (restriction || !selected) return { parameters: [], snapshot: null, problem: '' };
    if (receive || needsReview) return { parameters: [], snapshot: taskProtocolSnapshot(selected, values, mode, review), problem: '' };
    let parameters = [];
    try {
      parameters = getProtocolParameters(selected.command);
      if (parameters.some(parameter => values[parameter.key] === undefined || values[parameter.key] === '')) return { parameters, snapshot: null, problem: '' };
      return { parameters, snapshot: taskProtocolSnapshot(selected, values, mode), problem: '' };
    } catch (problem) { return { parameters, snapshot: null, problem: problem.message }; }
  }, [mode, needsReview, receive, restriction, review, selected, values]);

  useEffect(() => {
    const node = dialog.current, previous = document.activeElement;
    alive.current = true;
    node.showModal(); search.current?.focus({ preventScroll: true });
    return () => { alive.current = false; node.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  const visibleActiveId = active?.id;
  useEffect(() => {
    if (visibleActiveId == null || editor || dialog.current?.ownerDocument.activeElement !== search.current) return;
    dialog.current.querySelector(`[data-task-protocol-option="${visibleActiveId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [visibleActiveId, editor]);

  async function leave(action) {
    if (saving.current || gate.current || !alive.current) return;
    if (!dirty.current) { action(); return; }
    gate.current = true; setBusy(true);
    try {
      const discard = await confirmAppMessage({ type: 'warning', title: tr('放弃未保存的命令修改？'), message: tr('这些修改尚未保存。放弃后无法恢复，不会发送任何数据。'), confirmLabel: tr('放弃修改'), cancelLabel: tr('继续编辑') });
      if (discard && alive.current) { dirty.current = false; action(); }
    } finally { gate.current = false; if (alive.current) setBusy(false); }
  }
  function choose(row) {
    if (row.id === selectedId) return;
    setSelectedId(row.id); setActiveId(row.id); setValues({}); setReview({ hex: '', confirmed: false });
  }
  function navigate(event) {
    if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'Enter' && active) { event.preventDefault(); choose(active); return; }
    if (!['ArrowUp', 'ArrowDown'].includes(event.key) || !filtered.length) return;
    event.preventDefault();
    const index = filtered.findIndex(row => row.id === active?.id);
    const next = Math.max(0, Math.min(filtered.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
    setActiveId(filtered[next].id);
  }
  function saveCommand(draft) {
    const next = saveProtocolPreferences(upsertProtocolCommand(readProtocolPreferences(), draft));
    setPreferences(next); setEditor(null); dirty.current = false; setError('');
    setActiveId(draft.id); setSelectedId(draft.id); setValues({}); setReview({ hex: '', confirmed: false }); setProtocol('custom'); setCategory(''); setQuery('');
    requestAnimationFrame(() => { if (alive.current) search.current?.focus({ preventScroll: true }); });
  }
  const openEditor = command => {
    dirty.current = false;
    setEditor(command ? { id: command.id, name: command.name, category: command.category, template: command.template,
      note: command.note || '', reviewed: command.reviewed === true, parameterOverrides: command.parameterOverrides, replyCheck: command.replyCheck }
      : { id: `custom-${crypto.randomUUID()}`, name: '', category: tr('自定义命令'), template: '', note: '', reviewed: false });
  };
  const button = `inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium disabled:opacity-40 ${theme.button.secondary}`;
  return <dialog ref={dialog} aria-labelledby={title} onKeyDown={trapAppMessageFocus}
    onCancel={event => { event.preventDefault(); void leave(onClose); }}
    className={`m-auto max-h-[90vh] w-[min(66rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border p-0 shadow-2xl open:flex backdrop:bg-black/60 ${theme.card} ${theme.text}`}>
    <header className="flex shrink-0 items-start gap-3 border-b border-current/10 px-4 py-4 sm:px-5">
      <span className="rounded-xl bg-emerald-500/10 p-2 text-emerald-500"><Code2 size={20} aria-hidden="true" /></span>
      <div className="min-w-0 flex-1"><h2 id={title} className="text-base font-semibold">{tr('选择协议命令')}</h2>
        <p className={`mt-1 text-xs ${theme.textMuted}`}>{tr('选择后仅加入任务步骤，不会发送。')}</p></div>
      <button type="button" aria-label={tr('关闭')} disabled={busy} onClick={() => leave(onClose)} className="rounded-lg p-2 hover:bg-slate-500/10 disabled:opacity-40"><X size={18} aria-hidden="true" /></button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
      {error && <p role="alert" className="mb-3 break-words rounded-lg bg-amber-500/10 p-2.5 text-xs text-amber-600 dark:text-amber-300">{error}</p>}
      {editor ? <Rs232ProtocolCommandEditor key={editor.id} initial={editor} theme={theme} isDark={isDark} categoryOptions={categories}
        onSave={saveCommand} onCancel={() => leave(() => { setEditor(null); requestAnimationFrame(() => { if (alive.current) search.current?.focus(); }); })}
        onDirtyChange={value => { dirty.current = value; }} onSavingChange={value => { saving.current = value; if (alive.current) setBusy(value); }} replyCheckEnabled taskMode />
        : <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,0.93fr)_minmax(0,1.07fr)]">
          <section className="min-w-0 space-y-3" aria-label={tr('协议功能列表')}>
            <label className={`flex items-center gap-2 rounded-lg border px-3 py-2 focus-within:ring-2 focus-within:ring-emerald-500 ${theme.input}`}>
              <Search className="shrink-0 opacity-60" size={15} aria-hidden="true" />
              <input ref={search} type="search" role="combobox" aria-label={tr('搜索协议功能')} maxLength={256} autoComplete="off" spellCheck={false}
                aria-expanded="true" aria-controls={listId} aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
                value={query} onChange={event => { setQuery(event.target.value); setActiveId(''); }} onKeyDown={navigate}
                placeholder={tr('搜索名称、命令码或 HEX')} className="w-full min-w-0 bg-transparent text-sm outline-none" />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <SelectMenu ariaLabel={tr('协议类型')} isDark={isDark} value={protocol} onChange={next => { setProtocol(next); setCategory(''); setActiveId(''); }}
                options={[{ value: '', label: tr('全部协议') }, { value: 'xbh', label: 'XBHCMD' }, { value: 'tcl', label: 'TCL' }, { value: 'custom', label: tr('自定义命令') }]} compact className="min-w-28 flex-1" />
              <SelectMenu ariaLabel={tr('命令分类')} isDark={isDark} value={category} onChange={next => { setCategory(next); setActiveId(''); }}
                options={[{ value: '', label: tr('全部分类') }, ...categories]} compact className="min-w-28 flex-1" />
              {!onlyId && <button type="button" onClick={() => openEditor()} className={button}><Plus size={14} aria-hidden="true" />{tr('添加命令')}</button>}
            </div>
            <p className={`text-[11px] ${theme.textMuted}`} aria-live="polite">{tr('匹配 {0} 条 · 点击查看参数与报文', { 0: filtered.length })}</p>
            <div id={listId} role="listbox" aria-label={tr('协议功能列表')} className="h-[min(25rem,42vh)] overflow-y-auto rounded-lg border border-current/15 p-1">
              {!filtered.length && <p className={`px-2 py-5 text-center text-xs ${theme.textMuted}`}>{tr('没有匹配命令，试试更短的关键词。')}</p>}
              {filtered.map(row => <button type="button" key={row.id} id={`${listId}-${row.id}`} data-task-protocol-option={row.id}
                role="option" aria-selected={row.id === selectedId} tabIndex={-1} onMouseDown={event => event.preventDefault()} onClick={() => choose(row)}
                className={`block w-full rounded-md px-2.5 py-2 text-left ${row.id === selectedId ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/40' : row.id === active?.id ? 'bg-slate-500/15' : 'hover:bg-slate-500/10'}`}>
                <span className="flex flex-wrap items-center justify-between gap-1"><span className="min-w-0 break-words text-sm font-medium">{row.name}</span>
                  <span className={`rounded border border-current/15 px-1.5 py-0.5 text-[10px] ${theme.textMuted}`}>{statusLabel(row)}</span></span>
                <span className={`mt-0.5 block truncate text-[11px] ${theme.textMuted}`}>{row.categoryLabel} · {row.id} · {row.singleKind === 'receive' ? 'RX' : row.command.template}</span>
              </button>)}
            </div>
          </section>
          <section className="min-w-0 space-y-3 rounded-xl border border-current/10 p-3 sm:p-4" aria-label={tr('命令详情')}>
            {selected ? <>
              <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0 break-words"><p className={`text-xs ${theme.textMuted}`}>{selected.id} · {selected.categoryLabel}</p><h3 className="mt-1 text-base font-semibold">{selected.name}</h3></div>
                {!onlyId && !selected.command.builtin && <button type="button" className={button} onClick={() => openEditor(selected.command)}><Pencil size={13} aria-hidden="true" />{tr('编辑协议命令')}</button>}</div>
              {restriction && <p className="rounded-lg bg-amber-500/10 p-2.5 text-xs leading-5 text-amber-600 dark:text-amber-300">{restrictionText(restriction, selected)}</p>}
              {!restriction && selected.singleOnly && !receive && <p className="rounded-lg bg-amber-500/10 p-2.5 text-xs leading-5 text-amber-600 dark:text-amber-300">{tr('仅限单次任务，执行前将单独确认实际发送报文和串口。')}</p>}
              {!restriction && mode === 'stress' && selected.singleKind && !selected.singleOnly && !receive && <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('可加入压测，运行前需逐条确认。')}</p>}
              {!restriction && needsReview && <ReviewInput review={review} valid={Boolean(reviewedHex)} theme={theme}
                onChange={hex => setReview({ hex, confirmed: false })} onConfirm={confirmed => setReview(current => ({ ...current, confirmed }))} />}
              {!restriction && !needsReview && !receive && <ParameterInputs parameters={details.parameters} values={values}
                onChange={(key, value) => setValues(current => ({ ...current, [key]: value }))} isDark={isDark} theme={theme} locale={locale} />}
              {receive ? <section className={`min-w-0 space-y-1.5 rounded-lg border p-3 ${theme.input}`}>
                <h4 className="text-xs font-semibold">{tr('等待设备上报')}</h4>
                <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('在本次使用的串口等待该设备上报，不发送任何字节。')}</p>
              </section> : <><section className={`min-w-0 space-y-1.5 rounded-lg border p-3 ${theme.input}`}>
                <h4 className="text-xs font-semibold">{details.snapshot || reviewedHex ? `${tr('发送预览')} · TX` : tr('HEX 帧模板')}</h4>
                <code className="block max-h-36 select-text overflow-y-auto break-all text-xs">{details.snapshot || reviewedHex ? formatHex(details.snapshot?.hex || reviewedHex) : selected.command.template}</code>
                {!restriction && details.parameters.length > 0 && !details.snapshot && <p className={`text-xs ${theme.textMuted}`}>{tr('请选择参数')}</p>}
                {details.problem && <p role="alert" className="text-xs text-amber-600 dark:text-amber-300">{details.problem}</p>}
              </section>
              <ReplySummary row={selected} theme={theme} /></>}
              {selected.command.note && <details><summary className={`cursor-pointer text-xs ${theme.textMuted}`}>{tr('命令备注')}</summary><p className="mt-1 select-text whitespace-pre-wrap break-words text-xs">{selected.command.note}</p></details>}
            </> : <p className={`py-6 text-center text-sm ${theme.textMuted}`}>{tr('选择协议命令')}</p>}
          </section>
        </div>}
    </div>
    {!editor && <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-current/10 px-4 py-3 sm:px-5">
      <p className={`text-xs ${theme.textMuted}`}>{tr('已保存的步骤不会随协议库修改而改变。')}</p>
      <div className="ml-auto flex items-center gap-2"><button type="button" className={button} onClick={onClose}>{tr('取消')}</button>
        <button type="button" disabled={!details.snapshot} onClick={() => { if (details.snapshot) onApply(details.snapshot); }}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-40 ${theme.button.primary}`}><ArrowDownToLine size={15} aria-hidden="true" />{receive ? tr('加入等待步骤') : tr('加入任务步骤')}</button></div>
    </footer>}
  </dialog>;
}
