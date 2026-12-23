import { tr, useLocale } from '../shared/i18n';
import { canUseMembershipFeature } from '../shared/membershipEntitlements';
// 性能监控面板：设备指标实时采样、曲线、阈值、告警和会员导出。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Activity, AlertTriangle, Check, ChevronDown, Cpu, Database, Download, FileText, FolderOpen, Gauge, Lock, Play, RefreshCw, Save, Smartphone, Square, Thermometer, Zap } from 'lucide-react';
import { isDarkTheme } from '../shared/theme';
import PerformanceTrendChart from './PerformanceTrendChart';
import PerformanceIncidentEvidence from './PerformanceIncidentEvidence';
import { buildPerformanceTimeline } from '../shared/performanceChart';
import { measuredFps, displayRefreshRate } from '../../electron/lib/performance-fps.mjs';
import './DiagnosticWorkspace.css';
import './PerformanceDashboard.css';

const INTERVAL_OPTIONS = () => ([
  { value: 1000, label: tr("1 秒"), description: tr("高频采样") },
  { value: 3000, label: tr("3 秒"), description: tr("更及时") },
  { value: 5000, label: tr("5 秒"), description: tr("均衡") },
  { value: 10000, label: tr("10 秒"), description: tr("低负载") }
]);

function PerformanceDashboard({ devices, deviceNames, theme, vipStatus, performancePath, showToast, onOpenMemberCenter, onRefreshVipStatus, activeDeviceId, onActiveDeviceChange }) {
  const locale = useLocale();
  const t = theme;
  const isDark = isDarkTheme(t);
  const hasVipAccess = canUseMembershipFeature(vipStatus, 'performance');
  const isVipLoading = vipStatus?.reason === 'loading';
  const isVip = hasVipAccess || isVipLoading;
  const [localDeviceId, setLocalDeviceId] = useState(() => activeDeviceId ?? devices.find(device => device.status === 'device')?.id ?? '');
  const selectedDeviceId = activeDeviceId ?? localDeviceId;
  const [monitorRunning, setRunning] = useState(false);
  const [dataDeviceId, setDataDeviceId] = useState('');
  const running = dataDeviceId === selectedDeviceId && monitorRunning;
  // 默认 3 秒采样，让面板数值变化更及时。
  const [intervalMs, setIntervalMs] = useState(3000);
  const [storedSnapshot, setSnapshot] = useState(null);
  const [sampleError, setSampleError] = useState('');
  const [hasMonitorSample, setHasMonitorSample] = useState(false);
  const [storedHistory, setHistory] = useState([]);
  const [incident, setIncident] = useState(null);
  const selectedIncident = incident?.deviceId === selectedDeviceId ? incident : null;
  const snapshot = dataDeviceId === selectedDeviceId ? storedSnapshot : null;
  const history = useMemo(() => { void locale; return dataDeviceId === selectedDeviceId ? storedHistory : []; }, [dataDeviceId, selectedDeviceId, storedHistory, locale]);
  const [thresholds, setThresholds] = useState({ cpu: 85, memory: 85, batteryTemp: 45, dataUsed: 90 });
  const [loading, setLoading] = useState(false);
  const [savingThresholds, setSavingThresholds] = useState(false);
  const [includeAiSummary, setIncludeAiSummary] = useState(true);
  const [includeLogs, setIncludeLogs] = useState(true);
  const [monitorLogs, setMonitorLogs] = useState(false);
  const [exportResult, setExportResult] = useState(null);
  const [reportResult, setReportResult] = useState(null);
  const lastExportPath = exportResult?.deviceId === selectedDeviceId ? exportResult.path : '';
  const lastReportPath = reportResult?.deviceId === selectedDeviceId ? reportResult.path : '';
  const lastReportAiSummary = reportResult?.deviceId === selectedDeviceId ? reportResult.aiSummary : null;
  const [reportTask, setReportTask] = useState(null);
  // 记录当前视图对应的后端运行设备；停止采样只由用户显式触发。
  const runningDeviceRef = useRef('');
  const selectedDeviceIdRef = useRef('');
  const deviceContextRef = useRef({ deviceId: selectedDeviceId, generation: 0 });
  const monitorActionRef = useRef(null);
  const stateRequestSeqRef = useRef(0);
  const latestEventRevision = useRef(0);
  const lastUiUpdateRef = useRef(0);
  const pendingUpdateRef = useRef(null);
  const uiUpdateTimerRef = useRef(null);

  const selectedDevice = devices.find(device => device.id === selectedDeviceId);
  const selectedDeviceOnline = selectedDevice?.status === 'device';
  const deviceOptions = useMemo(() => {
    void locale;
    const options = devices.map(device => {
      const name = deviceNames?.[device.proof?.assetKey] || deviceNames?.[device.id] || device.model || device.name;
      return {
        value: device.id,
        label: name || device.id,
        selectedLabel: name && name !== device.id ? `${name} · ${device.id}` : device.id,
        description: device.status === 'device' ? device.id : `${device.id} · ${device.status === 'unauthorized' ? tr("未授权") : tr("离线")}`,
        disabled: device.status !== 'device',
        icon: Smartphone
      };
    });
    if (selectedDeviceId && !devices.some(device => device.id === selectedDeviceId)) options.unshift({ value: selectedDeviceId, label: selectedDeviceId, description: tr("离线 · 保留所选设备，不自动切换"), disabled: true, icon: Smartphone });
    if (!selectedDeviceId) options.unshift({ value: '', label: tr("请选择设备"), description: tr("只操作明确选中的在线设备"), disabled: true, icon: Smartphone });
    return options;
  }, [devices, deviceNames, selectedDeviceId, locale]);
  const intervalOptions = useMemo(() => { void locale; return INTERVAL_OPTIONS().map(option => ({
    ...option,
    disabled: loading,
    description: option.value < 5000 && !isVip ? tr("{0} · 会员", { 0: option.description }) : option.description
  })); }, [isVip, locale, loading]);
  const chartPoints = useMemo(() => { void locale; return buildPerformanceTimeline(history.map(item => ({
    timestamp: item.timestamp,
    cpu: item.cpu?.usage,
    memory: item.memory?.usage,
    data: getDataDisk(item)?.usage,
    temp: getBatteryTemperature(item),
    thermal: item.thermal?.hottest,
    foregroundFps: measuredFps(item.fps?.foreground),
    surfaceFps: measuredFps(item.fps?.surfaceFlinger),
    warnings: item.warnings
  }))); }, [history, locale]);
  const selectIncident = point => {
    if (point && selectedDeviceId && selectedDeviceIdRef.current === selectedDeviceId) {
      setIncident(previous => previous?.deviceId === selectedDeviceId && previous.point.timestamp === point.timestamp
        ? previous : { deviceId: selectedDeviceId, point });
    }
  };
  const updateIncidentLogTimes = useCallback((deviceId, timestamp, logTimes) => {
    setIncident(previous => previous?.deviceId === deviceId && previous.point.timestamp === timestamp
      ? { ...previous, logTimes } : previous);
  }, []);
  const dataDisk = getDataDisk(snapshot);
  const batteryTemperature = getBatteryTemperature(snapshot);
  const thermalTemperature = snapshot?.thermal?.hottest;
  const thermalName = snapshot?.thermal?.sensors?.find(sensor=>sensor.value===thermalTemperature)?.name;
  // 当前 FPS 指标快照。
  const foregroundFps = snapshot?.fps?.foreground;
  const surfaceFlingerFps = snapshot?.fps?.surfaceFlinger;
  const surfaceFps = measuredFps(surfaceFlingerFps);
  const refreshRate = displayRefreshRate(surfaceFlingerFps);

  const applyPerformanceSnapshot = useCallback((nextSnapshot, historyLimit) => {
    setDataDeviceId(selectedDeviceId);
    setSnapshot(nextSnapshot);
    setHistory(prev => {
      const sameDevice = dataDeviceId === selectedDeviceId ? prev : [];
      const retained = sameDevice.at(-1)?.timestamp === nextSnapshot.timestamp ? sameDevice.slice(0, -1) : sameDevice;
      return [...retained, nextSnapshot].slice(-historyLimit);
    });
  }, [dataDeviceId, selectedDeviceId]);

  const applyPerformanceState = useCallback((deviceId, res, options = {}) => {
    if (!res?.ok) return;
    const nextHistory = res.history || [];
    setDataDeviceId(deviceId);
    const monitorRunning = res.monitor?.running === true;
    setRunning(monitorRunning);
    setMonitorLogs(Boolean(res.monitor?.includeLogs));
    setSampleError(res.monitor?.sampleError || '');
    setHasMonitorSample(Boolean(res.monitor?.lastGoodAt));
    runningDeviceRef.current = monitorRunning ? deviceId : '';
    if (res.monitor?.intervalMs) setIntervalMs(res.monitor.intervalMs);
    if (options.replaceHistory !== false || nextHistory.length > 0) {
      setHistory(nextHistory);
      setSnapshot(nextHistory[nextHistory.length - 1] || null);
    }
  }, []);

  const refreshPerformanceState = useCallback(async (deviceId, options = {}) => {
    if (!deviceId || !window.electronAPI?.perfState) return;
    const context = deviceContextRef.current;
    if (context.deviceId !== deviceId) return;
    const requestId = ++stateRequestSeqRef.current;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await window.electronAPI.perfState({ deviceId });
      if (requestId !== stateRequestSeqRef.current || selectedDeviceIdRef.current !== deviceId || deviceContextRef.current !== context) return;
      if (Number.isSafeInteger(res?.revision) && res.revision < latestEventRevision.current) continue;
      if (Number.isSafeInteger(res?.revision)) latestEventRevision.current = res.revision;
      clearTimeout(uiUpdateTimerRef.current); uiUpdateTimerRef.current = null; pendingUpdateRef.current = null;
      applyPerformanceState(deviceId, res, options);
      return;
    }
  }, [applyPerformanceState]);

  useLayoutEffect(() => {
    selectedDeviceIdRef.current = selectedDeviceId;
    latestEventRevision.current = 0; lastUiUpdateRef.current = 0;
    deviceContextRef.current = { deviceId: selectedDeviceId, generation: deviceContextRef.current.generation + 1 };
    return () => { deviceContextRef.current = { deviceId: '', generation: deviceContextRef.current.generation + 1 }; };
  }, [selectedDeviceId]);

  useEffect(() => {
    window.electronAPI?.perfGetThresholds?.().then(res => {
      if (res.ok) setThresholds(res.thresholds);
    });
  }, []);

  useEffect(() => {
    if (vipStatus?.reason === 'loading') onRefreshVipStatus?.();
  }, [onRefreshVipStatus, vipStatus?.reason]);

  useEffect(() => {
    if (!window.electronAPI?.onPerformanceUpdate) return undefined;
    const context = deviceContextRef.current;
    const visibility = () => {
      clearTimeout(uiUpdateTimerRef.current);
      uiUpdateTimerRef.current = null;
      if (document.hidden || deviceContextRef.current !== context || !pendingUpdateRef.current) return;
      const latest = pendingUpdateRef.current;
      pendingUpdateRef.current = null;
      lastUiUpdateRef.current = Date.now();
      applyPerformanceSnapshot(latest.snapshot, latest.historyLimit);
      // The worker kept sampling. Restore its full bounded history rather than
      // plotting every skipped tick or starting another monitor.
      void refreshPerformanceState(selectedDeviceId, { replaceHistory:false }).catch(() => {});
    };
    document.addEventListener('visibilitychange', visibility);
    const unsubscribe = window.electronAPI.onPerformanceUpdate((event) => {
      if (event.deviceId !== selectedDeviceId || deviceContextRef.current !== context) return;
      if (Number.isSafeInteger(event.revision)) {
        if (event.revision <= latestEventRevision.current) return;
        latestEventRevision.current = event.revision;
      }
      if (event.intervalMs) setIntervalMs(event.intervalMs);
      if (!event.ok || event.snapshot?.sampleError) {
        if (uiUpdateTimerRef.current) clearTimeout(uiUpdateTimerRef.current);
        uiUpdateTimerRef.current = null;
        if (pendingUpdateRef.current && !event.historyInvalidated) applyPerformanceSnapshot(pendingUpdateRef.current.snapshot, pendingUpdateRef.current.historyLimit);
        pendingUpdateRef.current = null; lastUiUpdateRef.current = 0;
        if (event.historyInvalidated) { setSnapshot(null); setHistory([]); }
        setDataDeviceId(selectedDeviceId); setSampleError(event.error || event.snapshot?.sampleError || tr('性能采样失败'));
        setHasMonitorSample(false);
        if (typeof event.running === 'boolean') { setRunning(event.running); runningDeviceRef.current = event.running ? selectedDeviceId : ''; }
        return;
      }
      if (event.running === false) { setRunning(false); runningDeviceRef.current = ''; }
      if (!event.snapshot) return;
      if (document.hidden && event.running) {
        pendingUpdateRef.current = event;
        return;
      }
      setSampleError(''); setHasMonitorSample(true);
      if (event.running) { setRunning(true); runningDeviceRef.current = selectedDeviceId; }
      const now = Date.now();
      const elapsed = now - lastUiUpdateRef.current;
      if (elapsed >= 900) {
        clearTimeout(uiUpdateTimerRef.current);
        uiUpdateTimerRef.current = null;
        pendingUpdateRef.current = null;
        lastUiUpdateRef.current = now;
        applyPerformanceSnapshot(event.snapshot, event.historyLimit);
        return;
      }
      pendingUpdateRef.current = event;
      if (!uiUpdateTimerRef.current) {
        uiUpdateTimerRef.current = setTimeout(() => {
          if (deviceContextRef.current !== context) return;
          uiUpdateTimerRef.current = null;
          if (!pendingUpdateRef.current) return;
          lastUiUpdateRef.current = Date.now();
          applyPerformanceSnapshot(pendingUpdateRef.current.snapshot, pendingUpdateRef.current.historyLimit);
          pendingUpdateRef.current = null;
        }, 900 - elapsed);
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      unsubscribe?.();
      if (uiUpdateTimerRef.current) clearTimeout(uiUpdateTimerRef.current);
      uiUpdateTimerRef.current = null;
      pendingUpdateRef.current = null;
    };
  }, [applyPerformanceSnapshot, selectedDeviceId, refreshPerformanceState]);

  useEffect(() => {
    return () => {
      if (uiUpdateTimerRef.current) clearTimeout(uiUpdateTimerRef.current);
    };
  }, []);

  useEffect(() => {
    refreshPerformanceState(selectedDeviceId);
  }, [refreshPerformanceState, selectedDeviceId]);

  const applyReportTask = useCallback((task) => {
    if (!task || task.deviceId !== selectedDeviceId || selectedDeviceIdRef.current !== selectedDeviceId) return;
    setReportTask(task);
    if (task.result?.ok) {
      setReportResult({ deviceId: task.deviceId, path: task.result.path || '', aiSummary: task.result.aiSummary || null });
    }
  }, [selectedDeviceId]);

  useEffect(() => {
    if (!selectedDeviceId || !window.electronAPI?.perfReportState) return undefined;
    let alive = true;
    window.electronAPI.perfReportState({ deviceId: selectedDeviceId }).then((res) => {
      if (!alive || !res?.ok) return;
      if (res.task) applyReportTask(res.task);
    });
    return () => { alive = false; };
  }, [applyReportTask, selectedDeviceId]);

  useEffect(() => {
    if (!window.electronAPI?.onPerfReportProgress || !window.electronAPI?.onPerfReportDone) return undefined;
    const offProgress = window.electronAPI.onPerfReportProgress((task) => {
      applyReportTask(task);
    });
    const offDone = window.electronAPI.onPerfReportDone((task) => {
      applyReportTask(task);
    });
    return () => {
      offProgress?.();
      offDone?.();
    };
  }, [applyReportTask]);

  const requireVip = (featureName) => {
    if (hasVipAccess) return true;
    if (isVipLoading) return false;
    onOpenMemberCenter?.({ deviceId: selectedDeviceId, feature: featureName, capability: 'performance' });
    return false;
  };

  const startMonitor = async () => {
    const targetDeviceId = selectedDeviceId;
    const context = deviceContextRef.current;
    if (!targetDeviceId || !selectedDeviceOnline) return;
    if (intervalMs < 5000 && !hasVipAccess) {
      if (isVipLoading) {
        showToast?.(tr("正在加载会员状态，请稍后再试"));
        onRefreshVipStatus?.();
      } else {
        requireVip(tr("高频采样"));
      }
      return;
    }
    stateRequestSeqRef.current += 1;
    const action = {}; monitorActionRef.current = action;
    setLoading(true);
    try {
      const res = await window.electronAPI.perfStart({
        deviceId: targetDeviceId,
        intervalMs,
        includeProcesses: hasVipAccess,
        includeLogs,
        logBinding: includeLogs ? { id:targetDeviceId, generation:selectedDevice.generation, transportId:selectedDevice.transportId,
          serverSession:selectedDevice.serverSession, targetKey:selectedDevice.targetKey } : undefined
      });
      if (deviceContextRef.current !== context || selectedDeviceIdRef.current !== targetDeviceId) return;
      if (res.ok) {
        flushSync(() => {
          setRunning(true);
          setMonitorLogs(res.includeLogs === true);
          setSampleError(''); setHasMonitorSample(false);
          if (res.intervalMs) setIntervalMs(res.intervalMs);
        });
        runningDeviceRef.current = targetDeviceId;
        refreshPerformanceState(targetDeviceId, { replaceHistory: false });
        showToast?.(tr("性能监控已启动"));
      } else {
        showToast?.(tr("启动失败：{0}", { 0: res.error || tr("未知错误") }));
      }
    } catch (error) {
      if (deviceContextRef.current === context) showToast?.(tr("启动失败：{0}", { 0: error.message || tr("未知错误") }));
    } finally {
      if (monitorActionRef.current === action) { monitorActionRef.current = null; setLoading(false); }
    }
  };

  const stopMonitor = async () => {
    const targetDeviceId = selectedDeviceId;
    const context = deviceContextRef.current;
    if (!targetDeviceId) return;
    stateRequestSeqRef.current += 1;
    const action = {}; monitorActionRef.current = action;
    setLoading(true);
    try {
      const res = await window.electronAPI.perfStop({ deviceId: targetDeviceId });
      if (deviceContextRef.current !== context || selectedDeviceIdRef.current !== targetDeviceId) return;
      if (res.ok) {
        flushSync(() => { setRunning(false); setSampleError(''); setHasMonitorSample(false); });
        if (runningDeviceRef.current === targetDeviceId) runningDeviceRef.current = '';
        refreshPerformanceState(targetDeviceId, { replaceHistory: false });
        showToast?.(tr("性能监控已停止"));
      } else {
        showToast?.(tr("停止失败：{0}", { 0: res.error || tr("未知错误") }));
        refreshPerformanceState(targetDeviceId, { replaceHistory: false });
      }
    } catch (error) {
      if (deviceContextRef.current === context) {
        showToast?.(tr("停止失败：{0}", { 0: error.message || tr("未知错误") }));
        refreshPerformanceState(targetDeviceId, { replaceHistory: false });
      }
    } finally {
      if (monitorActionRef.current === action) { monitorActionRef.current = null; setLoading(false); }
    }
  };

  const changeInterval = async value => {
    if (value === intervalMs || monitorActionRef.current) return;
    if (value < 5000 && !isVip) {
      requireVip(tr("高频采样"));
      return;
    }
    if (!running) {
      setIntervalMs(value);
      return;
    }
    const context = deviceContextRef.current;
    const action = {}; monitorActionRef.current = action;
    setLoading(true);
    try {
      const result = await window.electronAPI.perfStart({ deviceId: selectedDeviceId, intervalMs: value, updateInterval: true }).catch(() => null);
      if (deviceContextRef.current !== context) return;
      if (result?.ok) setIntervalMs(result.intervalMs);
      else {
        showToast?.(tr('采样间隔未更改，请重试。'));
        await refreshPerformanceState(selectedDeviceId).catch(() => {});
      }
    } finally {
      if (monitorActionRef.current === action) { monitorActionRef.current = null; setLoading(false); }
    }
  };

  // 切换设备只切换当前视图，已启动的采样任务继续留在后台运行。
  const switchDevice = async (nextDeviceId) => {
    if (nextDeviceId === selectedDeviceId) return;
    stateRequestSeqRef.current += 1;
    if (onActiveDeviceChange) onActiveDeviceChange(nextDeviceId);
    else setLocalDeviceId(nextDeviceId);
    setSnapshot(null);
    setHistory([]);
    setRunning(false);
  };

  const takeSnapshot = async () => {
    if (!selectedDeviceId || !selectedDeviceOnline) return;
    const context = deviceContextRef.current;
    const action = {}; monitorActionRef.current = action;
    setLoading(true);
    try {
      const res = await window.electronAPI.perfSnapshot({ deviceId: selectedDeviceId });
      if (selectedDeviceIdRef.current !== selectedDeviceId || deviceContextRef.current !== context) return;
      if (res.ok) {
        setSampleError('');
        applyPerformanceSnapshot(res.snapshot, res.historyLimit);
      } else {
        setSampleError(res.error || tr('性能采样失败'));
        showToast?.(tr("采样失败：{0}", { 0: res.error || tr("未知错误") }));
      }
    } finally {
      if (monitorActionRef.current === action) { monitorActionRef.current = null; setLoading(false); }
    }
  };

  const exportHistory = async () => {
    if (!requireVip(tr("性能数据导出"))) return;
    const context = deviceContextRef.current;
    const res = await window.electronAPI.perfExport({ deviceId: selectedDeviceId, outputBaseDir: performancePath || undefined });
    if (deviceContextRef.current !== context) return;
    if (res.ok) {
      setExportResult({ deviceId: selectedDeviceId, path: res.path || '' });
      showToast?.(tr("已导出：{0}", { 0: res.path }));
    }
    else showToast?.(tr("导出失败：{0}", { 0: res.error || tr("未知错误") }));
  };

  const exportReport = async () => {
    if (!requireVip(tr("性能分析报告"))) return;
    const context = deviceContextRef.current;
    try {
      const res = await window.electronAPI.perfReport({ deviceId: selectedDeviceId, outputBaseDir: performancePath || undefined, includeAiSummary });
      if (deviceContextRef.current !== context) return;
      if (res.ok) {
        if (res.task) setReportTask(res.task);
        showToast?.(tr("性能报告已在后台生成"));
      }
      else showToast?.(tr("报告生成失败：{0}", { 0: res.error || tr("未知错误") }));
    } catch (e) {
      if (deviceContextRef.current === context) showToast?.(tr("报告生成失败：{0}", { 0: e.message || tr("未知错误") }));
    }
  };

  const openPerformanceDir = async (targetPath) => {
    const folder = getFolderFromPath(targetPath) || performancePath || await getDefaultPerformanceDir();
    if (!folder) return;
    await window.electronAPI?.ensureFolder?.(folder);
    const res = await window.electronAPI?.openFolder?.(folder);
    if (res && !res.success && !res.ok) showToast?.(tr("打开目录失败：{0}", { 0: res.error || tr("未知错误") }));
  };

  const getDefaultPerformanceDir = async () => {
    const res = await window.electronAPI?.getUserDataPath?.();
    return res?.success ? `${res.path}/performance-monitor` : '';
  };

  const saveThresholds = async () => {
    if (!requireVip(tr("阈值设置"))) return;
    setSavingThresholds(true);
    try {
      const res = await window.electronAPI.perfSetThresholds({ thresholds });
      if (res.ok) {
        setThresholds(res.thresholds);
        showToast?.(tr("阈值已保存"));
      } else {
        showToast?.(tr("保存失败：{0}", { 0: res.error || tr("未知错误") }));
      }
    } finally {
      setSavingThresholds(false);
    }
  };

  const panelClass = isDark ? 'bg-[#212121] border-[#3a3a3a]' : 'bg-white border-slate-200';
  const muted = 'text-[var(--control-muted)]';
  const reportActive = reportTask?.deviceId === selectedDeviceId && reportTask.status === 'running';
  const exportButton = isVip ? 'wb-btn' : 'wb-btn text-amber-600! dark:text-amber-400!';
  const folder = performancePath || tr("默认 %APPDATA%/adb-workbench/performance-monitor/");
  const [showThresholds, setShowThresholds] = useState(false);
  const latestPoint = snapshot?.warnings?.length ? chartPoints.find(point => point.timestamp === snapshot.timestamp) : null;

  return (
    <div className="diagnostic-workspace perf-monitor" data-dark={isDark}>
      <section className={`rounded-xl border ${panelClass}`}>
        <header className="diagnostic-header">
          <div className="flex items-center gap-3 min-w-0">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--control-tint)] text-[var(--control-accent)]">
              <Gauge size={22} />
            </span>
            <div>
              <h3 className="text-base font-semibold">{tr("性能监控")}</h3>
              <div className="perf-monitor-status" data-live={running}>
                <span>{running ? tr("运行中") : tr("待开始")}</span>
                {snapshot?.timestamp && <span>{tr("最近采样")} · {new Date(snapshot.timestamp).toLocaleTimeString(locale, { hour12:false })}</span>}
              </div>
            </div>
          </div>
          <div className="wb-actions">
            <button type="button" role="checkbox" aria-checked={includeAiSummary} className="perf-monitor-check"
              onClick={() => setIncludeAiSummary(value => !value)}>
              <span aria-hidden="true"><Check size={12} strokeWidth={3}/></span>{tr("报告包含 AI 分析")}
            </button>
            <button onClick={exportHistory} disabled={!selectedDeviceId || history.length === 0} className={exportButton}>
              {isVip ? <Download size={15} /> : <Lock size={15} />}{tr("导出")}
            </button>
            <button onClick={exportReport} disabled={!selectedDeviceId || history.length === 0 || reportActive} className={exportButton}>
              {isVip ? (reportActive ? <RefreshCw size={15} className="animate-spin" /> : <FileText size={15} />) : <Lock size={15} />}
              {reportActive ? tr("生成中") : tr("报告")}
            </button>
            <button onClick={() => openPerformanceDir('')} className="wb-icon-btn" aria-label={tr("打开目录")}
              title={tr("打开目录") + ' · ' + tr("保存目录：") + folder}><FolderOpen size={16} /></button>
          </div>
        </header>
        <div className="diagnostic-setup">
          <div className="perf-monitor-controls">
            <div className="min-w-0">
              <div className="mb-1.5 text-xs text-[var(--control-muted)]">{tr("目标设备")}</div>
              <CustomSelect value={selectedDeviceId} options={deviceOptions} onChange={switchDevice}
                isDark={isDark} ariaLabel={tr("目标设备")} className="w-full" />
            </div>
            <div className="min-w-0">
              <div className="mb-1.5 text-xs text-[var(--control-muted)]">{tr("采样间隔")}</div>
              <CustomSelect value={intervalMs} options={intervalOptions} onChange={changeInterval}
                isDark={isDark} ariaLabel={tr("采样间隔")} className="w-full" />
            </div>
            <div className="perf-monitor-buttons">
              <button onClick={takeSnapshot} disabled={!selectedDeviceOnline || loading} className="wb-btn">
                <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />{tr("采样")}</button>
              {running ? (
                <button onClick={stopMonitor} disabled={loading} className="wb-btn wb-danger">
                  {loading ? <RefreshCw size={16} className="animate-spin" /> : <Square size={16} />}{tr("停止")}</button>
              ) : (
                <button onClick={startMonitor} disabled={!selectedDeviceOnline || loading} className="wb-btn wb-primary">
                  {loading ? <RefreshCw size={16} className="animate-spin" /> : <Play size={16} />}{tr("开始")}</button>
              )}
            </div>
          </div>
          <div className="perf-log-option">
            <button type="button" role="checkbox" aria-checked={running ? monitorLogs : includeLogs}
              className="perf-monitor-check perf-log-toggle" disabled={running || loading}
              onClick={() => setIncludeLogs(value => !value)}>
              <span aria-hidden="true"><Check size={12} strokeWidth={3}/></span>{tr('同步保留附近日志')}
            </button>
            <span>{running && !monitorLogs ? tr('本次未同步日志；停止后可重新选择。') : tr('仅暂存于本机内存，最多 15 分钟，不随报告导出。')}</span>
          </div>
          {selectedDeviceId && !selectedDeviceOnline && <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-500">{tr("所选设备 ")}{selectedDeviceId} {selectedDevice?.status === 'unauthorized' ? tr("未授权") : tr("已离线")}{tr("。保留当前设备和已有结果，不会自动切换到其他设备。")}</div>}
        </div>
      </section>
      {!selectedDeviceId ? (
        <div className={`py-20 rounded-xl border border-dashed text-center ${isDark ? 'border-[#3E4145] text-[#80868B]' : 'border-slate-300 text-slate-400'}`}>
          <Smartphone size={44} className="mx-auto mb-3 opacity-50" />
          <div>{tr("暂无在线设备")}</div>
        </div>
      ) : (
        <>
          {dataDeviceId === selectedDeviceId && sampleError && <p role="status" data-performance-sample-error className={`rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm ${muted}`}>
            {snapshot?.timestamp ? tr('上次成功采样：{0}', { 0: new Date(snapshot.timestamp).toLocaleTimeString(locale) }) : tr('尚无成功采样')}
            {' · '}{running ? tr('采样失败：{0}', { 0: sampleError }) : `${tr('性能监控已停止')}：${sampleError}`}
          </p>}
          <div className="perf-monitor-metrics">
            <MetricCard icon={<Cpu size={16} />} label="CPU" value={formatPercent(snapshot?.cpu?.usage)} sub={running && hasMonitorSample && !sampleError ? tr("实时") : tr("最近采样")} color="emerald" />
            <MetricCard icon={<Activity size={16} />} label={tr("内存")} value={formatPercent(snapshot?.memory?.usage)} sub={formatKb(snapshot?.memory?.usedKb, snapshot?.memory?.totalKb)} color="sky" />
            <MetricCard icon={<Database size={16} />} label={tr("存储空间")} value={formatPercent(dataDisk?.usage)} sub={formatKb(dataDisk?.usedKb, dataDisk?.sizeKb)} color="amber" />
            <MetricCard icon={<Thermometer size={16} />}
              label={batteryTemperature!=null?tr('电池温度'):thermalTemperature!=null?tr('热区温度'):tr('温度')}
              value={formatTemp(batteryTemperature??thermalTemperature)}
              sub={batteryTemperature!=null ? formatBatterySub(snapshot?.battery) : thermalTemperature!=null ?
                [thermalName,formatBatterySub(snapshot?.battery)].filter(Boolean).join(' · ') : tr('温度缺测')}
              color="red" />
            <MetricCard icon={<Gauge size={16} />} label={tr("前台 FPS")} value={formatFps(measuredFps(foregroundFps))} sub={formatForegroundFpsSub(foregroundFps)} color="violet" />
            <MetricCard icon={<Zap size={16} />} label={surfaceFps == null ? tr('屏幕刷新率') : tr("合成 FPS")}
              value={surfaceFps == null ? formatRefreshRate(refreshRate) : formatFps(surfaceFps)}
              sub={formatSurfaceFpsSub(surfaceFlingerFps)} color="cyan" />
          </div>

          {snapshot?.unavailable?.length > 0 && (
            <div className={`px-4 py-3 rounded-xl border text-xs ${panelClass}`}>
              {snapshot.unavailable.map(item => <div key={item.metric}>{item.reason}</div>)}
            </div>
          )}

          {snapshot?.warnings?.length > 0 && (
            <div className={`p-4 rounded-xl border flex items-start gap-3 ${isDark ? 'bg-red-500/10 border-red-500/20 text-red-300' : 'bg-red-50 border-red-200 text-red-600'}`}>
              <AlertTriangle size={18} className="mt-0.5" />
              <div className="flex flex-wrap gap-2 text-sm">
                {snapshot.warnings.map(item => <button type="button" key={`${item.type}-${item.label}`}
                  disabled={!latestPoint}
                  onClick={() => selectIncident(latestPoint)}
                  className="rounded border border-red-500/20 bg-red-500/10 px-2 py-1 hover:border-red-500/45 disabled:opacity-50">{item.label}</button>)}
              </div>
            </div>
          )}

          <div className="perf-monitor-timeline" data-inspect={!!selectedIncident}>
            <section className={`rounded-xl border min-w-0 ${panelClass}`}>
              <header className="diagnostic-header">
                <h3 className="flex items-center gap-2 text-sm font-semibold"><Activity size={17} className="text-[var(--control-accent)]" />{tr("异常时间线")}</h3>
                <button type="button" className="wb-btn wb-compact" aria-expanded={showThresholds}
                  onClick={() => setShowThresholds(open => !open)}>
                  {!isVip && <Lock size={14} />}{tr("阈值设置")}<ChevronDown size={14} className={showThresholds ? 'rotate-180' : ''} />
                </button>
              </header>
              {showThresholds && <div className="perf-monitor-thresholds">
                <ThresholdInput label="CPU" value={thresholds.cpu} suffix="%" onChange={(value) => setThresholds(prev => ({ ...prev, cpu: value }))} isDark={isDark} />
                <ThresholdInput label={tr("内存")} value={thresholds.memory} suffix="%" onChange={(value) => setThresholds(prev => ({ ...prev, memory: value }))} isDark={isDark} />
                <ThresholdInput label={tr("电池温度")} value={thresholds.batteryTemp} suffix="°C" onChange={(value) => setThresholds(prev => ({ ...prev, batteryTemp: value }))} isDark={isDark} />
                <ThresholdInput label={tr("存储空间")} value={thresholds.dataUsed} suffix="%" onChange={(value) => setThresholds(prev => ({ ...prev, dataUsed: value }))} isDark={isDark} />
                <button onClick={saveThresholds} disabled={savingThresholds} className="wb-btn wb-primary">
                  {savingThresholds ? <RefreshCw size={16} className="animate-spin" /> : <Save size={16} />}{tr("保存阈值")}</button>
              </div>}
              <div className="perf-monitor-trend">
                <PerformanceTrendChart key={selectedDeviceId} points={chartPoints} isDark={isDark}
                  selectedTimestamp={selectedIncident?.point.timestamp} logTimes={selectedIncident?.logTimes}
                  onSelectIncident={selectIncident} />
              </div>
            </section>
            {selectedIncident && <PerformanceIncidentEvidence key={`${selectedIncident.deviceId}:${selectedIncident.point.timestamp}`}
              incident={selectedIncident} deviceName={selectedDevice?.name} onClose={() => setIncident(null)}
              monitoring={running && monitorLogs} latestTimestamp={snapshot?.timestamp}
              onLogTimes={updateIncidentLogTimes} theme={t} panelClass={panelClass} />}
          </div>

          {(lastExportPath || lastReportPath) && (
            <div className={`p-4 rounded-xl border ${panelClass}`}>
              <div className="flex flex-col gap-2 text-sm">
                {lastExportPath && (
                  <PathRow label={tr("最近导出")} path={lastExportPath} isDark={isDark} onOpen={() => openPerformanceDir(lastExportPath)} />
                )}
                {lastReportPath && (
                  <PathRow label={tr("最近报告")} path={lastReportPath} isDark={isDark} onOpen={() => openPerformanceDir(lastReportPath)} />
                )}
                {lastReportAiSummary && !lastReportAiSummary.skipped && (
                  lastReportAiSummary.ok ? (
                    <div className={`rounded-lg border px-3 py-2 text-xs ${isDark ? 'bg-[#202124] border-[#3E4145] text-[#9AA0A6]' : 'bg-slate-50 border-slate-200 text-slate-500'}`}>{tr("AI 分析已写入最近报告")}</div>
                  ) : (
                    <div className="text-xs text-amber-500">{tr("AI 分析未生成：")}{lastReportAiSummary.error || tr("未知错误")}</div>
                  )
                )}
              </div>
            </div>
          )}
          <div className={`perf-monitor-processes rounded-xl border overflow-hidden ${panelClass}`}>
            <div className="diagnostic-header">
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <Cpu size={17} className="text-[var(--control-accent)]" />{tr("进程占用")}</h3>
              {!isVip && <button onClick={() => requireVip(tr("进程占用明细"))} className="text-xs text-amber-400 flex items-center gap-1"><Lock size={12} />{tr("会员")}</button>}
            </div>
            <div className="max-h-96 overflow-auto">
              <table className="w-full table-fixed text-[13px]">
                <thead className="sticky top-0 bg-[var(--control-field)] text-[var(--control-muted)]">
                  <tr>
                    <th className="text-left px-5 py-3 font-medium">PID</th>
                    <th className="text-left px-5 py-3 font-medium">{tr("进程")}</th>
                    <th className="text-right px-5 py-3 font-medium">CPU</th>
                    <th className="text-right px-5 py-3 font-medium">{tr("内存")}</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${isDark ? 'divide-[#3E4145]' : 'divide-slate-100'}`}>
                  {!isVip ? (
                    <tr><td colSpan="4" className={`px-5 py-8 text-center ${muted}`}>{tr("会员版可查看进程占用明细")}</td></tr>
                  ) : (snapshot?.processes || []).length === 0 ? (
                    <tr><td colSpan="4" className={`px-5 py-8 text-center ${muted}`}>{tr("暂无进程数据")}</td></tr>
                  ) : snapshot.processes.map(proc => (
                    <tr key={`${proc.pid}-${proc.name}`} className={isDark ? 'text-[#E8EAED]' : 'text-slate-700'}>
                      <td className="px-5 py-3 font-mono text-xs">{proc.pid}</td>
                      <td className="px-5 py-3 truncate" title={proc.name}>{proc.name}</td>
                      <td className="px-5 py-3 text-right">{formatPercent(proc.cpu)}</td>
                      <td className="px-5 py-3 text-right">{formatPercent(proc.memory)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function MetricCard({ icon, label, value, sub, color }) {
  return (
    <div className="perf-monitor-metric" data-color={color}>
      <span>{icon}{label}</span>
      <strong>{value}</strong>
      <div title={sub} className="truncate text-xs text-[var(--control-muted)]">{sub}</div>
    </div>
  );
}

function PathRow({ label, path, isDark, onOpen }) {
  useLocale();
  return (
    <div className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-slate-50 border-slate-200'}`}>
      <span className={`shrink-0 font-medium ${isDark ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{label}</span>
      <span className={`min-w-0 flex-1 truncate font-mono text-xs ${isDark ? 'text-[#9AA0A6]' : 'text-slate-500'}`} title={path}>{path}</span>
      <button
        type="button"
        onClick={onOpen}
        className="wb-btn wb-compact shrink-0"
      >{tr("打开")}</button>
    </div>
  );
}

function CustomSelect({ ariaLabel, value, options, onChange, isDark, className = '' }) {
  useLocale();
  const rootRef = useRef(null);
  const menuRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState(null);
  const selectedIndex = Math.max(0, options.findIndex(option => option.value === value));
  const selected = options[selectedIndex] || options[0] || { value: '', label: '-' };
  const allDisabled = options.length === 0 || options.every(option => option.disabled);
  const SelectedIcon = selected.icon || Gauge;
  const [activeIndex, setActiveIndex] = useState(selectedIndex);

  useEffect(() => {
    if (!open) return undefined;
    const updatePosition = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const gap = 8;
      const viewportHeight = window.innerHeight || 720;
      const viewportWidth = window.innerWidth || 1024;
      const width = Math.max(rect.width, 180);
      const maxHeight = Math.min(320, viewportHeight - gap * 2);
      const openUp = rect.bottom + maxHeight + gap > viewportHeight && rect.top > maxHeight;
      const top = openUp
        ? Math.max(gap, rect.top - maxHeight - gap)
        : Math.min(viewportHeight - maxHeight - gap, rect.bottom + gap);
      const left = Math.min(viewportWidth - width - gap, Math.max(gap, rect.left));
      setMenuStyle({ top, left, width, maxHeight });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(selectedIndex);
  }, [selectedIndex]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex(prev => findEnabledIndex(options, prev, event.key === 'ArrowDown' ? 1 : -1));
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const option = options[activeIndex];
        if (!option?.disabled) {
          onChange(option.value);
          setOpen(false);
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [activeIndex, onChange, open, options]);

  const menu = open && menuStyle && typeof document !== 'undefined' ? createPortal(
    <div
      ref={menuRef}
      role="listbox"
      style={{
        position: 'fixed',
        top: menuStyle.top,
        left: menuStyle.left,
        width: menuStyle.width,
        maxHeight: menuStyle.maxHeight
      }}
      className="wb-select-menu" data-dark={isDark}
    >
      {options.map((option, index) => {
        const Icon = option.icon || Gauge;
        const selectedOption = option.value === value;
        const active = index === activeIndex;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="option"
            aria-selected={selectedOption}
            disabled={option.disabled}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => {
              if (option.disabled) return;
              onChange(option.value);
              setOpen(false);
            }}
            data-active={active && !option.disabled}
          >
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[var(--control-tint)] text-[var(--control-accent)]">
              <Icon size={15} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{option.label}</span>
              {option.description && <span className="mt-0.5 block truncate text-xs text-[var(--control-muted)]">{option.description}</span>}
            </span>
            {selectedOption && <Check size={15} className="shrink-0" />}
          </button>
        );
      })}
    </div>,
    document.body
  ) : null;

  return (
    <div ref={rootRef} className={`relative min-w-0 ${className}`}>
      <button
        type="button"
        disabled={allDisabled}
        onClick={() => setOpen(prev => !prev)}
        className="wb-select-trigger"
        aria-label={ariaLabel}
        title={selected.selectedLabel || selected.label}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2 min-w-0">
          <SelectedIcon size={15} className="text-[var(--control-accent)] shrink-0" />
          <span className="truncate">{selected.selectedLabel || selected.label}</span>
        </span>
        <ChevronDown size={15} className="transition-transform" />
      </button>
      {menu}
    </div>
  );
}

function findEnabledIndex(options, currentIndex, direction) {
  if (options.length === 0) return 0;
  for (let offset = 1; offset <= options.length; offset += 1) {
    const nextIndex = (currentIndex + direction * offset + options.length) % options.length;
    if (!options[nextIndex]?.disabled) return nextIndex;
  }
  return currentIndex;
}

function ThresholdInput({ label, value, suffix, onChange, isDark }) {
  useLocale();
  return (
    <label className="block">
      <div className={`flex items-center justify-between mb-1 text-sm ${isDark ? 'text-[#E8EAED]' : 'text-slate-700'}`}>
        <span>{label}</span>
        <span>{value}{suffix}</span>
      </div>
      <input type="range" min="1" max="100" value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--control-solid)]" />
    </label>
  );
}

function formatPercent(value) {
  return value == null ? '--' : `${Number(value).toFixed(1)}%`;
}

function formatTemp(value) {
  return value == null ? '--' : `${Number(value).toFixed(1)}°C`;
}

// FPS 展示格式与辅助说明。
function formatFps(value) {
  return value == null ? '--' : `${Number(value).toFixed(1)} FPS`;
}

function formatForegroundFpsSub(fps) {
  if (!fps) return tr("前台应用 -");
  if (fps.packageName) return fps.packageName;
  if (fps.error) return tr("前台应用不可用");
  return tr("等待前台应用");
}

function formatRefreshRate(value) {
  return value == null ? '--' : value.toFixed(1) + ' Hz';
}

function formatSurfaceFpsSub(fps) {
  if (!fps) return 'SurfaceFlinger -';
  if (measuredFps(fps) != null) return tr("刷新率 {0}", { 0: formatRefreshRate(displayRefreshRate(fps)) });
  if (displayRefreshRate(fps) != null) return 'SurfaceFlinger';
  if (fps.error) return tr("合成数据不可用");
  return tr("等待合成数据");
}

function formatKb(used, total) {
  if (!used || !total) return '-';
  return `${(used / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} GB`;
}

function getDataDisk(snapshot) {
  const disks = snapshot?.disk || [];
  return disks.find(item => item.mount === '/data') || disks.find(item => item.mount === '/storage/emulated') || null;
}

function getBatteryTemperature(snapshot) {
  return snapshot?.battery?.present===false ? null : snapshot?.battery?.temperature ?? null;
}

function formatBatterySub(battery) {
  if (!battery) return tr("电量 -");
  if (battery.present === false) return tr("无电池设备");
  return tr("电量 {0}%", { 0: battery.level ?? '-' });
}

function getFolderFromPath(filePath) {
  const value = String(filePath || '').trim();
  if (!value) return '';
  const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'));
  return index > 0 ? value.slice(0, index) : value;
}

export default PerformanceDashboard;
