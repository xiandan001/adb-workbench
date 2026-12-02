import { tr, useLocale } from '../shared/i18n.js';
import ApplicationPicker from './ApplicationPicker.jsx';
import LogFilterPresets from './LogFilterPresets.jsx';
import SelectMenu from './SelectMenu.jsx';

function filterValue(field, value) {
  if (field !== 'pid') return value || undefined;
  const digits = value.trim();
  return /^\d+$/.test(digits) && Number(digits) <= 2147483647 ? Number(digits) : undefined;
}

export default function LogWorkbenchFilters({ filter, onFilter, filterText, source, filterDevice, timeRange, onTimeRange,
  onReset, buffers, onApplyPreset, levels, harmony, theme, isDark, children }) {
  useLocale();
  const update = (field, value) => onFilter(previous => ({ ...previous, [field]: filterValue(field, value) }));
  const fieldInput = ([field, label, placeholder]) => <label key={field} className="block space-y-1 text-xs"><span>{label}</span>
    <input value={filter[field] ?? ''} maxLength={5000} placeholder={placeholder} onChange={event => update(field, event.target.value)}
      className={`w-full min-w-0 rounded-lg border px-3 py-2 text-xs ${theme.input}`} />
  </label>;
  const currentTimeRange = timeRange.kind === 'recent' ? String(timeRange.durationMs) : timeRange.kind;
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <LogFilterPresets filter={{ ...filter, text: filterText || undefined }} buffers={buffers} onApply={onApplyPreset} isDark={isDark} />
      <button type="button" onClick={onReset} className="text-xs underline">{tr('重置')}</button>
    </div>
    {source === 'realtime' && filterDevice?.id
      ? <div className="space-y-1"><p className="text-xs">{tr('当前应用')}</p><ApplicationPicker device={filterDevice} value={filter.pkg || ''} onChange={value => update('pkg', value)} theme={theme} label={tr('当前应用')} /></div>
      : fieldInput(['pkg', harmony ? tr('应用 / 进程名') : tr('包名'), tr('例如: com.example.app')])}
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="min-w-0 space-y-1"><p className="text-xs">{tr('最小级别')}</p><SelectMenu ariaLabel={tr('最小级别')} value={filter.minLevel || ''} onChange={value => update('minLevel', value)} isDark={isDark} compact
        options={[{ value: '', label: tr('不过滤') }, ...levels.map(level => ({ value: level.v, label: level.label }))]} /></div>
      <div className="min-w-0 space-y-1"><p className="text-xs">{tr('时间范围')}</p>
        <SelectMenu ariaLabel={tr('时间范围')} compact value={currentTimeRange} onChange={value => { if (value !== 'around') onTimeRange(value === 'all' ? { kind: 'all' } : { kind: 'recent', durationMs: Number(value), basis: timeRange.basis || 'source' }); }} isDark={isDark}
          options={[{ value: 'all', label: tr('全部时间') }, { value: '30000', label: tr('最近30秒') }, { value: '300000', label: tr('最近5分钟') }, ...(timeRange.kind === 'around' ? [{ value: 'around', label: tr('所选日志前后30秒') }] : [])]} />
      </div>
    </div>
    {timeRange.kind !== 'all' && <SelectMenu ariaLabel={tr('时间基准')} compact value={timeRange.basis || 'source'} onChange={basis => onTimeRange(previous => ({ ...previous, basis }))} isDark={isDark}
      options={[{ value: 'source', label: tr('日志源时间') }, { value: 'received', label: tr('本机接收时间') }]} />}
    {fieldInput(['tag', 'Tag', tr('例如: ActivityTaskManager')])}
    <details className={`rounded-lg border p-3 ${theme.input}`}>
      <summary className="cursor-pointer text-xs font-medium">{tr('高级过滤')}</summary>
      <div className="mt-3 space-y-2">{[
        ...(source === 'realtime' && filterDevice?.id ? [['pkg', harmony ? tr('应用 / 进程名') : tr('包名'), tr('例如: com.example.app')]] : []),
        ['excludeText', tr('排除'), tr('排除文本')], ['regex', tr('正则'), tr('例如: (ActivityManager|WindowManager)')],
        ...(harmony ? [['domain', tr('日志域（Domain）'), 'A03200']] : []), ['pid', 'PID', tr('例如: 12345')],
      ].map(fieldInput)}</div>
    </details>
    {children}
  </section>;
}
