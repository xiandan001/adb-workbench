import { useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { formatHex } from '../shared/serialFormat.js';
import { taskCommandDisplayName, taskProtocolSingleKind } from '../shared/taskRs232Picker.js';
import TaskRs232CommandPicker from './TaskRs232CommandPicker.jsx';
import TaskRs232ReadbackFields from './TaskRs232ReadbackFields.jsx';

export default function TaskRs232QueryFields({ step, onChange, isDark, theme, mode }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const name = taskCommandDisplayName(step, locale);
  const wire = step.rs232Command?.hex;
  const receive = taskProtocolSingleKind(step.rs232CommandId) === 'receive' && wire === '';
  const waitTime = Math.min(25000, Math.max(1000, Number(step.timeoutMs) || 5000)) / 1000;
  const button = theme?.button?.secondary || (isDark ? 'border-[#5F6368] bg-[#3E4145] text-[#E8EAED]' : 'border-slate-200 bg-slate-50 text-slate-700');
  return <div className="min-w-0 space-y-2">
    <button type="button" aria-haspopup="dialog" aria-label={tr('选择协议命令')} onClick={() => setOpen(true)}
      data-task-rs232-picker-trigger className={`flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm ${button}`}>
      <Search size={15} className="shrink-0 text-emerald-500" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate" title={name}>{name || tr('选择协议命令')}</span>
      <ChevronDown size={14} className="shrink-0 opacity-60" aria-hidden="true" />
    </button>
    {!step.rs232Readback && typeof wire === 'string' && /^(?:[a-f\d]{2})+$/iu.test(wire) && <p className="break-words text-xs opacity-75">
      <span className="font-medium">TX</span> <code className="select-text break-all">{formatHex(wire.slice(0, 160))}{wire.length > 160 ? '…' : ''}</code>
    </p>}
    {receive && <label className="flex flex-wrap items-center gap-2 text-xs">
      <span>{tr('等待超时（秒）')}</span><input type="number" min="1" max="25" step="any" value={waitTime}
        onChange={event => { const seconds = event.target.valueAsNumber; if (Number.isFinite(seconds)) onChange({ timeoutMs: Math.round(Math.min(25, Math.max(1, seconds)) * 1000) }); }}
        className={`min-h-8 w-20 rounded-md border px-2 py-1 ${theme?.input || button}`} />
    </label>}
    <p className="text-xs opacity-70">{receive ? tr('等待设备上报') + ' · RX' : tr('选入只保存命令，写入指令须运行前逐条确认。')}</p>
    <TaskRs232ReadbackFields key={step.rs232CommandId} step={step} onChange={onChange} mode={mode} theme={theme} isDark={isDark} />
    {open && <TaskRs232CommandPicker currentId={step.rs232CommandId} mode={mode} isDark={isDark} theme={theme}
      onClose={() => setOpen(false)} onApply={snapshot => {
        onChange({ rs232CommandId: snapshot.id, rs232Command: snapshot, rs232Readback: null, ...(taskProtocolSingleKind(snapshot.id) === 'receive' ? { timeoutMs: 5000 } : {}) });
        setOpen(false);
      }} />}
  </div>;
}
