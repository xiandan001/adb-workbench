import { useMemo, useState } from 'react';
import { getProtocolParameters } from '../shared/rs232Protocol.js';
import { readProtocolPreferences } from '../shared/rs232ProtocolPreferences.js';
import { taskProtocolRows } from '../shared/taskRs232Picker.js';
import { canReadBack, expectedIsValid, parseCaseInput, readbackQueries, suggestReadback } from '../shared/taskRs232Readback.js';
import { tr, useLocale } from '../shared/i18n.js';
import TaskRs232CommandPicker from './TaskRs232CommandPicker.jsx';
import SelectMenu from './SelectMenu.jsx';

export default function TaskRs232ReadbackFields({ step, onChange, mode, isDark, theme }) {
  const locale = useLocale();
  const [editRow, setEditRow] = useState(null), [bulk, setBulk] = useState(''), [error, setError] = useState('');
  const options = useMemo(() => { try { return taskProtocolRows(readProtocolPreferences(), locale); } catch { return taskProtocolRows(undefined, locale); } }, [locale]);
  const queries = useMemo(() => [{ value:'', label:tr('选择协议命令') },
    ...options.filter(row => readbackQueries.has(row.id)).map(row => ({ value:row.id, label:row.name + ' · ' + row.id }))], [options]);
  const action = options.find(row => row.id === step.rs232CommandId);
  const table = step.rs232Readback;
  if (!table && (!step.rs232Command || !canReadBack(action))) return null;
  const button = `rounded-md border px-2 py-1 text-xs disabled:opacity-40 ${theme?.button?.secondary || ''}`;
  const field = `min-w-0 rounded-md border px-2 py-1.5 text-sm ${theme?.input || ''}`;
  const update = patch => onChange({ rs232Readback: { ...table, ...patch } });
  const updateRow = (index, patch) => update({ rows: table.rows.map((row, i) => i === index ? { ...row, ...patch } : row) });
  const params = action ? getProtocolParameters(action.command) : [];
  return <section className="space-y-2 rounded-lg border border-current/15 p-3" data-task-rs232-readback>
    <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={Boolean(table)} onChange={event => {
      setError(''); setBulk(''); setEditRow(null); onChange({ rs232Readback: event.target.checked ? { queryId: suggestReadback(action, options), format: 'byte', rows: [{ action: step.rs232Command, expected: '' }] } : null });
    }} />{tr('动作后读回验收')}</label>
    {table && <>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid min-w-0 flex-1 basis-48 gap-1 text-xs">{tr('只读查询')}
          <SelectMenu compact isDark={isDark} ariaLabel={tr('只读查询')} options={queries}
            value={table.queryId} onChange={queryId => update({ queryId })} />
        </div>
        <div className="grid w-40 gap-1 text-xs">{tr('期望值格式')}
          <SelectMenu compact isDark={isDark} ariaLabel={tr('期望值格式')} value={table.format} onChange={format => update({ format })}
            options={[{value:'byte',label:tr('单字节十进制')},{value:'ascii',label:'ASCII'},{value:'hex',label:'HEX'}]} />
        </div>
      </div>
      <ol className="max-h-64 space-y-2 overflow-auto">{table.rows.map((row, i) => <li key={i} className="flex flex-wrap items-center gap-2 rounded-md border border-current/15 p-2 text-xs">
        <b>{i + 1}.</b><code className="min-w-24 flex-1 break-all" title={row.action.hex}>{row.action.hex}</code>
        {action && <button type="button" className={button} onClick={() => setEditRow(i)}>{tr('编辑参数')}</button>}
        <label className="flex items-center gap-1">{tr('期望值')}<input value={row.expected} maxLength={768} className={`${field} w-24`}
          aria-invalid={!expectedIsValid(table.format, row.expected)} onChange={e => updateRow(i, { expected: e.target.value })} /></label>
        <button type="button" className={button} disabled={table.rows.length < 2} onClick={() => update({ rows: table.rows.filter((_, n) => n !== i) })}>{tr('删除')}</button>
      </li>)}</ol>
      <button type="button" className={button} disabled={table.rows.length >= 50 || !action} onClick={() => update({ rows: [...table.rows, { action: table.rows.at(-1).action, expected: '' }] })}>{tr('添加参数行')}</button>
      {action && <details className="space-y-2 text-xs"><summary className="cursor-pointer">{tr('批量填写参数表')}</summary>
        <p>{tr('每行一个用例。按顺序填写下列列，用竖线或制表符分隔；应用后替换当前参数行。')}</p>
        <code>{[...params.map(p => p.labels?.[locale] || p.label || p.key), tr('期望值')].join(' | ')}</code>
        <textarea className={`${field} block w-full font-mono`} rows={4} value={bulk} maxLength={49152} aria-label={tr('批量填写参数表')} onChange={e => { setBulk(e.target.value); setError(''); }} />
        {error && <p role="alert">{error}</p>}<button type="button" className={button} disabled={!bulk.trim()} onClick={() => {
          const result = parseCaseInput(bulk, action, table.format, mode);
          if (!result.rows) setError(tr('参数表无效（行 {0}），未替换原数据。最多 50 行。', { 0: result.error || '—' }));
          else { update({ rows: result.rows }); setBulk(''); setError(''); }
        }}>{tr('应用参数表')}</button>
      </details>}
      {editRow != null && <TaskRs232CommandPicker currentId={step.rs232CommandId} onlyId={step.rs232CommandId} mode={mode} isDark={isDark} theme={theme} onClose={() => setEditRow(null)} onApply={snapshot => {
        updateRow(editRow, { action: snapshot }); setEditRow(null);
      }} />}
    </>}
  </section>;
}
