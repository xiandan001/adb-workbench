import { tr, useLocale } from '../shared/i18n';
import { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { PERFORMANCE_METRICS, makePerformancePath, nearestPerformanceSample, performanceAxisMax, performanceLogPositions, performanceNoticeLabel, performanceTimeTicks, performanceTimelinePositions } from '../shared/performanceChart';

const GROUPS = () => ([
  { id: 'percent', label: tr("占用率 %"), unit: '%' },
  { id: 'temperature', label: tr("温度 °C"), unit: '°C' },
  { id: 'fps', label: tr("帧率 FPS"), unit: 'FPS' }
]);

export default function PerformanceTrendChart({ points, isDark, selectedTimestamp, onSelectIncident, logTimes = [] }) {
  const locale = useLocale();
  const [group, setGroup] = useState('percent');
  const [hidden, setHidden] = useState([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const metrics = useMemo(() => PERFORMANCE_METRICS.filter(metric => metric.group === group), [group]);
  const visible = useMemo(() => metrics.filter(metric => !hidden.includes(metric.key)), [metrics, hidden]);
  const unit = GROUPS().find(item => item.id === group).unit;
  const width = 720;
  const height = 180;
  const max = useMemo(() => performanceAxisMax(group, points, metrics), [group, points, metrics]);
  const fixedIndex = points.findIndex(point => point.timestamp === selectedTimestamp);
  const selectedIndex = activeIndex >= 0 ? Math.min(activeIndex, points.length - 1) : fixedIndex;
  const selected = points[selectedIndex];
  const ticks = Array.from({ length: 5 }, (_, index) => max * (4 - index) / 4);
  const times = useMemo(() => performanceTimeTicks(points), [points]);
  const positions = useMemo(() => performanceTimelinePositions(points), [points]);
  // Pointer movement changes the cursor, not the trace geometry.
  const paths = useMemo(() => {
    const timestamps = points.map(point => point.timestamp);
    return visible.map(metric => makePerformancePath(points.map(point => point[metric.key]), width, height, 0, max, positions, timestamps));
  }, [points, visible, positions, max]);
  const loggedPositions = performanceLogPositions(points, logTimes);
  const xAt = index => positions[index] * width;
  const recent = points.filter(point => point.notices?.length).slice(-4).reverse();
  const field = isDark ? 'border-[#5F6368] bg-[#202124] text-[#E8EAED]' : 'border-slate-300 bg-white text-slate-700';
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const shortSpan = times.length === 2 && times[1] - times[0] < 1000;
  const formatTime = useMemo(() => new Intl.DateTimeFormat(locale, {
    hourCycle:'h23', hour:'2-digit', minute:'2-digit', second:'2-digit',
    ...(shortSpan && { fractionalSecondDigits:3 })
  }).format, [locale, shortSpan]);
  const pointerIndex = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    return nearestPerformanceSample(rect.width ? (event.clientX - rect.left) / rect.width : 0, positions);
  };
  const selectPoint = index => {
    if (points[index]) onSelectIncident?.(points[index]);
  };
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div role="group" aria-label={tr("趋势图单位分组")} className="flex flex-wrap gap-1">
          {GROUPS().map(item => <button key={item.id} type="button" aria-pressed={group === item.id} onClick={() => setGroup(item.id)} className="wb-btn wb-compact">{item.label}</button>)}
        </div>
        <span className={`text-xs ${muted}`}>{tr("显示最近 {0} 个样本（最多 80 个）", { 0: points.length })}</span>
      </div>
      <div className="perf-legend" role="group" aria-label={tr("显示的性能指标")}>
        {metrics.map(metric => (
          <button key={metric.key} type="button" role="checkbox" aria-checked={!hidden.includes(metric.key)}
            style={{ '--metric-color': metric.color }}
            onClick={() => setHidden(previous => previous.includes(metric.key)
              ? previous.filter(key => key !== metric.key) : [...previous, metric.key])}>
            <span aria-hidden="true"><Check size={12} strokeWidth={3} /></span>
            {metric.label}
          </button>
        ))}
      </div>
      <div className={`overflow-hidden rounded-lg border ${points.length < 2 ? 'h-24' : 'h-[250px]'} ${field}`}>
        {points.length < 2 ? <div className={`flex h-full items-center justify-center text-sm ${muted}`}>{tr("至少需要 2 个样本显示趋势")}</div> : visible.length === 0 ? <div className={`flex h-full items-center justify-center text-sm ${muted}`}>{tr("勾选至少一个指标以显示曲线")}</div> : (
          <div className="perf-plot">
            <div className="perf-y-axis">
              {ticks.map(value => <span key={value}>{Number(value.toFixed(1))}{unit === 'FPS' ? ' FPS' : unit}</span>)}
            </div>
            <div className="perf-plot-area">
              <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className={onSelectIncident ? 'cursor-crosshair' : ''}
                role="img" aria-label={tr("{0} 性能趋势图", { 0: unit })}
                onPointerMove={event => setActiveIndex(pointerIndex(event))} onPointerLeave={() => setActiveIndex(-1)}
                onClick={event => selectPoint(pointerIndex(event))}>
                {ticks.map((value, i) => <line key={value} x1={0} x2={width} y1={height * i / 4} y2={height * i / 4} className="perf-gridline" strokeDasharray={value ? "4 5" : undefined} />)}
                {visible.map((metric,index) => <path key={metric.key} d={paths[index]} fill="none" stroke={metric.color} strokeWidth="2" />)}
                {fixedIndex >= 0 && <line x1={xAt(fixedIndex)} x2={xAt(fixedIndex)} y1={0} y2={height} stroke="var(--control-accent)" strokeDasharray="3 3" />}
                {selected && selectedIndex !== fixedIndex && <line x1={xAt(selectedIndex)} x2={xAt(selectedIndex)} y1={0} y2={height} stroke="var(--control-muted)" strokeDasharray="3 3" />}
              </svg>
              {points.map((point, index) => point.notices?.length > 0 &&
                <i key={point.timestamp} className="perf-alert-mark" style={{ left: `${positions[index] * 100}%` }} />)}
              {loggedPositions.map(position => <i key={position} className="perf-log-mark" style={{ left: `${position * 100}%` }} />)}
            </div>
            <div className="perf-x-axis">
              {times.map((time, index) => <time key={time} dateTime={new Date(time).toISOString()}
                style={{ left: `${100 * index / (times.length - 1)}%` }}>{formatTime(time)}</time>)}
            </div>
          </div>
        )}
      </div>
      <div className={`mt-2 min-h-8 text-xs ${muted}`} aria-live="polite">
        {selected ? <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>{formatTime(selected.timestamp)}</span>
          {visible.map(metric => <span key={metric.key}>{metric.label}：{Number.isFinite(selected[metric.key]) ? `${selected[metric.key].toFixed(1)} ${metric.unit}` : tr("无数据")}</span>)}
        </div> : tr("点击曲线查看同一设备附近的日志。")}
      </div>
      {points.length > 1 && <input type="range" min="0" max={points.length - 1} value={selectedIndex < 0 ? points.length - 1 : selectedIndex} onChange={event => setActiveIndex(Number(event.target.value))} aria-label={tr("用键盘选择趋势样本")} className="w-full accent-[var(--control-solid)]" />}
      {!!points.length && <button type="button" onClick={() => selectPoint(selectedIndex < 0 ? points.length - 1 : selectedIndex)}
        className="wb-btn wb-compact mt-2">{tr('查看该时刻日志')}</button>}
      {!!loggedPositions.length && <span className={`ms-3 inline-flex items-center gap-1.5 text-xs ${muted}`}>
        <span aria-hidden="true" className={`h-2 w-0.5 ${isDark ? 'bg-sky-300' : 'bg-sky-700'}`} />{tr('日志时间标记')}</span>}
      {!!recent.length && <div className="mt-4 space-y-2 border-t border-current/10 pt-3">
        <h4 className="text-xs font-semibold">{tr('近期异常与告警')}</h4>
        <div className="flex flex-wrap gap-2">{recent.map(point => <button key={point.timestamp} type="button"
          aria-pressed={selectedTimestamp === point.timestamp} onClick={() => onSelectIncident?.(point)}
          className={`rounded-lg border px-2.5 py-1.5 text-left text-xs ${selectedTimestamp === point.timestamp ? 'border-emerald-500/50 bg-emerald-500/10' : field}`}>
          <span className={`me-2 ${muted}`}>{formatTime(point.timestamp)}</span>
          {point.notices.map(performanceNoticeLabel).join(' · ')}
        </button>)}</div>
      </div>}
    </div>
  );
}
