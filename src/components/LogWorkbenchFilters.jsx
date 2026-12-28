import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Loader2, Scan, Settings2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import ApplicationPicker from './ApplicationPicker.jsx';
import LogFilterPresets from './LogFilterPresets.jsx';
import SelectMenu from './SelectMenu.jsx';
import './LogWorkbenchFilters.css';

function filterValue(field, value) {
  if (field !== 'pid') return value || undefined;
  const digits = value.trim();
  return /^\d+$/.test(digits) && Number(digits) <= 2147483647 ? Number(digits) : undefined;
}

function ForegroundAction({ deviceId, sourceIdentity, onPick }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  async function detect() {
    const ticket = ++request.current;
    setPending(true);
    setFailed(false);
    try {
      const result = await window.electronAPI.logIncidentForeground({ deviceId, sourceIdentity });
      if (ticket !== request.current) return;
      if (result?.ok && result.packageName) onPick(result.packageName, result.pids || []);
      else setFailed(true);
    } catch {
      if (ticket === request.current) setFailed(true);
    } finally {
      if (ticket === request.current) setPending(false);
    }
  }
  return <>
    <button type="button" disabled={pending} className="wb-btn log-use-app" onClick={detect}
      aria-label={tr('使用前台应用')} title={tr('使用前台应用')}>
      {pending ? <Loader2 size={14} className="animate-spin" /> : <Scan size={14} />}{tr('前台应用')}
    </button>
    {failed && <small className="log-app-error" role="status">{tr('未识别到前台应用，请手动选择。')}</small>}
  </>;
}

function LevelStrip({ levels, counts, filter, onFilter }) {
  const locale = useLocale();
  const format = useMemo(() => new Intl.NumberFormat(locale, {notation:'compact', maximumFractionDigits:1}), [locale]);
  return <div className="log-filter-field">
    <h3>{tr('日志级别')}</h3>
    <div className="log-level-grid" role="group" aria-label={tr('日志级别')}>
      {levels.map(({v, label}) => {
        const count = counts[v] || 0;
        const full = count.toLocaleString(locale);
        const compact = count < 10000 ? full : format.format(count);
        const hint = tr('仅查看 {0} 级日志', {0:v});
        return <button type="button" key={v} data-level={v} aria-pressed={filter.level === v}
          aria-label={hint} title={label + ' · ' + full + ' · ' + hint}
          onClick={() => onFilter(previous => ({ ...previous, minLevel: undefined, level: previous.level === v ? undefined : v }))}>
          <strong>{v}</strong><span>{compact}</span>
        </button>;
      })}
    </div>
  </div>;
}

export default function LogWorkbenchFilters({ filter, onFilter, filterText, source, filterDevice, timeRange, onTimeRange,
  sourceIdentity, running, buffers, onApplyPreset, levels, counts, harmony, theme, isDark, children, tools, changeTools }) {
  useLocale();
  const picker = source === 'realtime' && filterDevice?.id;
  const canDetect = picker && running && !harmony && !filterDevice.id.startsWith('hdc:') && filterDevice.status === 'device';
  const [presetRevision, setPresetRevision] = useState(0);
  const setApplication = (pkg, pids) => {
    changeTools({ foreground: pids ? {pkg, pids, source: sourceIdentity} : null });
    update('pkg', pkg);
  };
  const update = (field, value) => onFilter(previous => ({ ...previous, [field]: filterValue(field, value) }));
  const fieldInput = ([field, label, placeholder]) => <label key={field} className="log-filter-field"><span>{label}</span>
    <input value={filter[field] ?? ''} maxLength={5000} placeholder={placeholder} onChange={event => update(field, event.target.value)}
      className="wb-field w-full min-w-0" />
  </label>;
  const currentTimeRange = timeRange.kind === 'recent' ? String(timeRange.durationMs) : timeRange.kind;
  const advanced = [
    ['excludeText', tr('排除'), tr('排除文本')],
    ['regex', tr('正则'), tr('例如: (ActivityManager|WindowManager)')],
    ...(harmony ? [['domain', tr('日志域（Domain）'), 'A03200']] : []),
    ['pid', 'PID', tr('例如: 12345')],
  ];
  const advancedCount = advanced.filter(([field]) => filter[field] != null && filter[field] !== '').length;
  return <div className="log-filter-panel wb-compact">
    {children}
    <LogFilterPresets filter={{ ...filter, text: filterText || undefined }} buffers={buffers} isDark={isDark}
      onApply={preset => {
        setPresetRevision(previous => previous + 1);
        onApplyPreset(preset);
      }} />
    <section className="log-filter-basic">
      {picker ? <div className="log-filter-field">
        <h3>{tr('当前应用')}</h3>
        <div className="log-filter-application">
          <ApplicationPicker device={filterDevice} value={filter.pkg || ''} onChange={pkg => setApplication(pkg)} theme={theme} label={tr('当前应用')} />
          {canDetect && <ForegroundAction key={JSON.stringify([sourceIdentity, filter.pkg, presetRevision])} deviceId={filterDevice.id}
            sourceIdentity={sourceIdentity} onPick={setApplication} />}
        </div>
      </div> : fieldInput(['pkg', harmony ? tr('应用 / 进程名') : tr('包名'), tr('例如: com.example.app')])}
      <div className="log-filter-pair">
        <div className="log-filter-field"><h3>{tr('最小级别')}</h3>
          <SelectMenu ariaLabel={tr('最小级别')} value={filter.level ? 'exact' : filter.minLevel || ''}
            onChange={value => onFilter(previous => ({ ...previous, level:undefined, minLevel:value || undefined }))} isDark={isDark} compact
            options={[...(filter.level ? [{value:'exact', label:tr('仅 {0}', {0:filter.level}), disabled:true}] : []),
              { value:'', label:tr('不过滤') }, ...levels.map(level => ({value:level.v,label:level.label}))]} />
        </div>
        <div className="log-filter-field"><h3>{tr('时间范围')}</h3>
        <SelectMenu ariaLabel={tr('时间范围')} compact value={currentTimeRange} onChange={value => { if (value !== 'around') onTimeRange(value === 'all' ? { kind: 'all' } : { kind: 'recent', durationMs: Number(value), basis: timeRange.basis || 'source' }); }} isDark={isDark}
          options={[{ value: 'all', label: tr('全部时间') }, { value: '30000', label: tr('最近30秒') }, { value: '300000', label: tr('最近5分钟') }, ...(timeRange.kind === 'around' ? [{ value: 'around', label: tr('所选日志前后30秒') }] : [])]} />
        </div>
      </div>
    {timeRange.kind !== 'all' && <SelectMenu ariaLabel={tr('时间基准')} compact value={timeRange.basis || 'source'} onChange={basis => onTimeRange(previous => ({ ...previous, basis }))} isDark={isDark}
      options={[{ value: 'source', label: tr('日志源时间') }, { value: 'received', label: tr('本机接收时间') }]} />}
      {fieldInput(['tag', 'Tag', tr('例如: ActivityTaskManager')])}
      <LevelStrip {...{levels, counts, filter, onFilter}} />
    </section>
    <div className="wb-actions">
      <input className="wb-field min-w-0 flex-1" maxLength={120} aria-label={tr('仅高亮')} placeholder={tr('仅高亮')} value={tools.highlight || ''}
        onChange={event => changeTools({highlight:event.target.value})}/>
      <button type="button" className="wb-btn" aria-pressed={!!tools.hideRepeats} onClick={() => changeTools({hideRepeats:!tools.hideRepeats})}>{tr('隐藏重复')}</button>
    </div>
    <details className="log-filter-advanced" onToggle={event => {
      const panel = event.currentTarget;
      if (panel.open) panel.scrollIntoView({block:'nearest'});
    }}>
      <summary><Settings2 size={15} />{tr('高级过滤')}
        {advancedCount > 0 && <span className="log-filter-badge">{advancedCount}</span>}<ChevronRight size={15} />
      </summary>
      <div className="log-filter-basic">
        {advanced.map(fieldInput)}
        <p>{tr('组合搜索示例：ANR OR timeout AND NOT tag:Debug')}</p>
      </div>
    </details>
  </div>;
}
