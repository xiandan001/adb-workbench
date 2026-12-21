import { tr, useLocale, getLocale } from '../shared/i18n';
import { refreshTaskState, subscribeTaskState } from '../shared/taskStateFeed.js';
import { repairReturnView, reviewTargets } from '../shared/inlineRepair.js';
// 任务中心：复现脚本、多设备批量执行和运行历史。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isConfirmSuppressed, rememberConfirmSuppressed } from '../shared/confirmMemory';
import { isDarkTheme } from '../shared/theme';
import { draftFingerprint, readTaskDraft, writeTaskDraft, resolveScriptAfterSave, targetNames } from '../shared/taskCenterWorkspace';
import { checkpoint } from '../shared/deskRecovery.js';
import { appendRecorderGesturePoint, classifyRecorderGesture, decodeRecordedSwipePath, mergeRecordedStepPatch, recorderPreviewPoint } from '../shared/taskRecorderGesture.js';
import { addUiConditions } from '../shared/recordingAssist.js';
import { privateNode, sensitiveText, mapGesture } from '../../electron/lib/task-recording-guard.mjs';
import { taskPlatformForDevice, taskPlatformMismatch, adaptPristineBuiltin, createHarmonyTaskTemplate } from '../shared/taskPlatform';
import {
  advanceOnboardingStage,
  createSingleReplayScript,
  findOnboardingTask,
  isTerminalTask,
  ONBOARDING_EVENTS,
  ONBOARDING_STAGES
} from '../shared/taskCenterOnboarding';
import TaskCenterOnboarding from './TaskCenterOnboarding';
import TaskCenterQuickStart from './TaskCenterQuickStart';
import TaskSavedRunDialog from './TaskSavedRunDialog';
import TaskStationQueue from './TaskStationQueue';
import TaskCenterFlow from './TaskCenterFlow';
import TaskRs232QueryFields from './TaskRs232QueryFields.jsx';
import TaskIpQueryFields from './TaskIpQueryFields.jsx';
import TaskSerialConnection from './TaskSerialConnection.jsx';
import { isSerialOnlyTask, prepareSavedTaskRun } from '../shared/taskQuickRun';
import { getTaskReadiness, getTaskRequiredFields, prefillTaskApplication, taskApplicationTarget, TASK_PACKAGE_PLACEHOLDER } from '../shared/taskLibrary.js';
import TaskCenterRecordingWorkspace from './TaskCenterRecordingWorkspace';
import TaskCenterResultDrawer from './TaskCenterResultDrawer';
import { taskOutcomeLabel, outcomeStatus } from '../shared/taskOutcomeLabels.js';
import TaskStressProgress from './TaskStressProgress';
import TaskAiTargets from './TaskAiTargets';
import TaskCenterDraftDialog from './TaskCenterDraftDialog';
import TaskRunComparisonDialog from './TaskRunComparisonDialog';
import SelectMenu from './SelectMenu';
import './WorkbenchTabs.css';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  ClipboardList,
  Download,
  FolderOpen,
  Gauge,
  HelpCircle,
  History,
  Loader2,
  Maximize2,
  Package,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Smartphone,
  Square,
  Terminal,
  Trash2,
  Upload
} from 'lucide-react';

const STEP_TYPES = (platform = 'android') => ([
  { value: 'shell', label: tr("Shell 命令"), description: tr("执行一条 ADB shell 命令"), icon: Terminal },
  { value: 'installApk', label: tr("安装 APK"), description: tr("安装本地 APK 到设备"), icon: Package },
  { value: 'launchApp', label: tr('启动鸿蒙应用'), description: tr('按 Bundle 名称读取真实 Ability 后启动'), icon: Package },
  { value: 'pushFile', label: tr("推送文件"), description: tr("推送本地文件到设备路径"), icon: Upload },
  { value: 'screenshot', label: tr("截图"), description: tr("保存当前设备画面"), icon: Camera },
  { value: 'imageCompare', label: tr("截图比对"), description: tr("采集截图并与基准图做相似度验收"), icon: Camera },
  { value: 'perfSnapshot', label: tr("性能采样"), description: tr("采集一次性能快照"), icon: Gauge },
  { value: 'tap', label: tr("点击"), description: tr("按坐标或控件选择器点击"), icon: Smartphone },
  { value: 'longPress', label: tr("长按"), description: tr("按坐标或控件选择器长按"), icon: Smartphone },
  { value: 'swipe', label: tr("滑动"), description: tr("按坐标执行滑动手势"), icon: Smartphone },
  { value: 'input', label: tr("输入文本"), description: tr("向当前焦点输入文本"), icon: Terminal },
  { value: 'keyevent', label: tr("按键"), description: tr("发送 Android keyevent"), icon: Terminal },
  { value: 'waitText', label: tr("等待文本"), description: tr("等待界面出现指定文本"), icon: Search },
  { value: 'assertText', label: tr("断言文本"), description: tr("校验界面文本存在"), icon: CheckCircle2 },
  { value: 'inspection', label: tr("巡检摘要"), description: tr("生成巡检报告和证据包"), icon: ClipboardList },
  { value: 'waitLog', label: tr("等待日志"), description: tr("轮询直到日志命中"), icon: Search },
  { value: 'rs232Query', label: tr('RS232 协议命令'), description: tr('选择内置或自定义命令，按回包规则测试'), icon: Terminal },
  { value: 'ipControlQuery', label: tr('IP Control 只读查询'), description: tr('仅使用已连接的 IP Control 对端，不自动连接或重发。'), icon: Terminal },
  { value: 'externalScript', label: tr("外部脚本"), description: tr("调用 Appium、Maestro、UIAutomator2 或自定义命令"), icon: Terminal },
  { value: 'delay', label: tr("等待"), description: tr("等待指定毫秒数"), icon: Clock3 }
]).filter(item => platform === 'harmony' || item.value !== 'launchApp').map(item => platform === 'harmony' ? {
  ...item,
  ...(item.value === 'installApk' ? { label: tr('安装 HAP/HSP'), description: tr('安装本地鸿蒙应用包到设备') } : {}),
  ...(item.value === 'shell' ? { description: tr('执行所选鸿蒙设备的 Shell 命令') } : {}),
  ...(item.value === 'keyevent' ? { description: tr('发送鸿蒙逻辑按键或显式原生键码') } : {})
} : item);

const RECORD_ACTIONS_REFRESH_SNAPSHOT = new Set(['tap', 'longPress', 'swipe', 'input', 'keyevent']);
const RECORDER_BACKGROUND_REFRESH_DELAY_MS = 300;

const QUICK_TEMPLATES = () => ([
  {
    id: 'record',
    title: tr("录制操作流程"),
    description: tr("读取设备界面后，直接点击或拖拽设备画面生成步骤。"),
    icon: Smartphone,
    action: 'template'
  },
  {
    id: 'launch',
    title: tr("启动应用稳定性"),
    description: tr("填写包名后循环启动应用，自动采集截图和性能快照。"),
    icon: Package,
    action: 'template'
  },
  {
    id: 'compare',
    title: tr("截图比对验收"),
    description: tr("采集当前画面并与基准图比对，适合页面稳定性验证。"),
    icon: Camera,
    action: 'template'
  },
  {
    id: 'install-launch',
    title: tr("安装后启动验证"),
    description: tr("安装 APK、启动应用并采集首屏与性能证据。"),
    icon: Package,
    action: 'template'
  },
  {
    id: 'crash-capture',
    title: tr("崩溃复现采集"),
    description: tr("启动应用，等待本轮崩溃或 ANR 日志并保留证据。"),
    icon: AlertCircle,
    action: 'template'
  },
  {
    id: 'smoke',
    title: tr("基础冒烟检查"),
    description: tr("读取设备状态、返回桌面、截图并生成巡检摘要。"),
    icon: CheckCircle2,
    action: 'template'
  },
  {
    id: 'performance-watch',
    title: tr("性能观察模板"),
    description: tr("循环启动目标应用，间隔采集性能快照和页面截图。"),
    icon: Gauge,
    action: 'template'
  },
  {
    id: 'rs232-stress',
    title: tr('RS232 协议压测'),
    description: tr('在已连接的串口按轮次执行协议命令，保留每次回包。'),
    icon: Terminal,
    action: 'template'
  },
  {
    id: 'external',
    title: tr("导入外部脚本"),
    description: tr("导入现有 Python、bat、Maestro、Appium 或自定义脚本。"),
    icon: Terminal,
    action: 'import'
  }
]);

function TaskCenter({ devices, theme, taskCenterPath, showToast, onRefreshDevices, activeDeviceId, onActiveDeviceChange, initialScriptId = '', incomingTaskId = '', incomingTaskRequestId = 0, incomingDeviceIds, onDeviceRequestHandled, incomingFile, onFileHandled, onOpenAnalysis, onTaskRequestHandled, onOpenSerial, onOpenDevices, onReviewOpen, repairing = false, stationRef, queueRequested, onQueueOpened }) {
  const initialScriptIdRef = useRef(initialScriptId);
  const incomingTaskRef = useRef('');
  const locale = useLocale();
  const t = theme;
  const isDark = isDarkTheme(t);
  const onlineDevices = useMemo(() => devices.filter(device => device.status === 'device'), [devices]);
  const [scripts, setScripts] = useState([]);
  const [selectedScriptId, setSelectedScriptId] = useState('');
  const [draft, setDraft] = useState(createEmptyScript());
  const [previousScript,rememberScript]=useState(null);
  const [savedFingerprint, setSavedFingerprint] = useState('');
  const [draftStorageError, setDraftStorageError] = useState('');
  const [draftStorageBlocked, setDraftStorageBlocked] = useState(false);
  const [pendingDraftAction, setPendingDraftAction] = useState(null);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [starting, setStarting] = useState(false);
  const [savedRun, setSavedRun] = useState(null);
  const reviewOrigin = useRef(null);
  const reviewOpen = Boolean(savedRun);
  const targetKey = savedRun ? reviewTargets(savedRun.deviceIds, devices, activeDeviceId) : '';
  const openReview = request => {
    const trigger = document.activeElement, main = trigger?.closest('main');
    reviewOrigin.current = { trigger, main, scrollTop:main?.scrollTop };
    setSavedRun({ ...request, targetKey:reviewTargets(request.deviceIds, devices, activeDeviceId) });
  };
  useLayoutEffect(() => {
    onReviewOpen?.(reviewOpen);
    if (reviewOpen || !reviewOrigin.current) return;
    const { trigger, main, scrollTop } = reviewOrigin.current;
    reviewOrigin.current = null;
    if (trigger?.isConnected && trigger.getClientRects().length && document.activeElement === document.body) {
      if (main) main.scrollTop = scrollTop;
      trigger.focus({ preventScroll:true });
    }
  }, [reviewOpen, onReviewOpen]);
  const editReviewOrigin = useRef(null);
  const runInFlightRef = useRef(false);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState([]);
  const [ideTarget, setIdeTarget] = useState(null);
  const taskTarget = selectedDeviceIds.length === 1 && selectedDeviceIds[0] === ideTarget?.deviceId ? ideTarget : null;
  const [activeTasks, setActiveTasks] = useState([]);
  const [progressGap, setProgressGap] = useState(false);
  const [history, setHistory] = useState([]);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [comparisonSelection, setComparisonSelection] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [recorder, setRecorder] = useState(createRecorderState());
  const [editorMode, setEditorMode] = useState('simple');
  const [workspaceView, setWorkspaceView] = useState('home');
  const [configurationFocus, setConfigurationFocus] = useState(null);
  const [selectedRecordingStepId, setSelectedRecordingStepId] = useState('');
  const [supplementalRecording, setSupplementalRecording] = useState(false);
  const [historyFilter, setHistoryFilter] = useState('all');
  const defaultTargetChosen = useRef(false);
  const lastDraftView = useRef('');
  const editorRef = useRef(null);
  const recordingRunInFlightRef = useRef(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingLoaded, setOnboardingLoaded] = useState(false);
  const [onboardingLoadError, setOnboardingLoadError] = useState('');
  const [onboardingStatus, setOnboardingStatus] = useState(null);
  const [onboardingStage, setOnboardingStage] = useState(ONBOARDING_STAGES.WELCOME);
  const [recordingTaskId, setRecordingTaskId] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [externalImportDialog, setExternalImportDialog] = useState(null);
  const [externalImportLoading, setExternalImportLoading] = useState(false);
  const recorderMountedRef = useRef(true);
  const recorderRefreshTimerRef = useRef(null);
  const recorderActionInFlightRef = useRef(false);
  const recorderBackgroundRefreshInFlightRef = useRef(false);
  const recorderContextRef = useRef({ deviceId: recorder.deviceId, generation: 0 });

  const panelClass = isDark ? 'bg-slate-800/80 border-[#3E4145]' : 'bg-white border-slate-200';
  const softClass = isDark ? 'bg-[#2D2F33] border-[#3E4145]' : 'bg-slate-50 border-slate-200';
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  const onboardingInteractionActive = onboardingOpen
    && onboardingStage !== ONBOARDING_STAGES.WELCOME
    && onboardingStage !== ONBOARDING_STAGES.RESULT;

  const clearScheduledRecorderRefresh = ({ clearVisual = false } = {}) => {
    if (!recorderRefreshTimerRef.current) return;
    clearTimeout(recorderRefreshTimerRef.current);
    recorderRefreshTimerRef.current = null;
    if (clearVisual && !recorderBackgroundRefreshInFlightRef.current && recorderMountedRef.current) {
      setRecorder(prev => prev.backgroundLoading ? { ...prev, backgroundLoading: false } : prev);
    }
  };

  useLayoutEffect(() => {
    recorderContextRef.current = { deviceId: recorder.deviceId, generation: recorderContextRef.current.generation + 1 };
    clearScheduledRecorderRefresh();
    return () => { recorderContextRef.current = { deviceId: '', generation: recorderContextRef.current.generation + 1 }; };
  }, [recorder.deviceId]);

  useEffect(() => {
    recorderMountedRef.current = true;
    return () => {
      recorderMountedRef.current = false;
      clearScheduledRecorderRefresh();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    async function loadState() {
      setLoading(true);
      try {
        const [scriptRes, settingsRes] = await Promise.all([
          window.electronAPI?.taskScriptsList?.(),
          window.electronAPI?.loadAllSettings?.()
        ]);
        if (!alive) return;
        const nextScripts = scriptRes?.scripts || [];
        setScripts(nextScripts);
        const restored = readTaskDraft();
        const first = restored.workspace?.draft || nextScripts[0] || createEmptyScript();
        setSelectedScriptId(first.id);
        setDraft(cloneScript(first));
        setSavedFingerprint(restored.workspace?.savedFingerprint ?? draftFingerprint(first));
        setDraftStorageError(restored.error);
        setDraftStorageBlocked(Boolean(restored.error));
        if (restored.workspace) {
          const view = restored.workspace.workspaceView;
          if (view === 'editor' || view === 'recording') lastDraftView.current = view;
          if (view === 'recording') setSupplementalRecording(first.mode === 'stress' || nextScripts.some(script => script.id === first.id));
          setEditorMode(restored.workspace.editorMode === 'advanced' ? 'advanced' : 'simple');
          if (Array.isArray(restored.workspace.selectedDeviceIds)) {
            defaultTargetChosen.current = true;
            setSelectedDeviceIds(restored.workspace.selectedDeviceIds);
          }
        }
        const incoming = nextScripts.find(script => script.id === initialScriptIdRef.current);
        if (incoming) {
          const openIncoming = () => {
            setSelectedScriptId(incoming.id);
            setDraft(cloneScript(incoming));
            setSavedFingerprint(draftFingerprint(incoming));
            setEditorMode('simple');
            setWorkspaceView('editor');
          };
          if (restored.workspace && draftFingerprint(first) !== restored.workspace.savedFingerprint) setPendingDraftAction(() => openIncoming);
          else openIncoming();
        }
        const onboardingState = settingsRes?.success
          ? settingsRes.data?.settings?.taskCenterOnboarding
          : null;
        setOnboardingStatus(onboardingState?.status || null);
        setOnboardingLoadError(settingsRes?.success ? '' : (settingsRes?.error || tr("教程状态读取失败")));
        setOnboardingOpen(!incoming && !onboardingState && !restored.workspace);
        setOnboardingLoaded(true);
      } catch (error) {
        if (!alive) return;
        setOnboardingStatus(null);
        setOnboardingLoadError(error.message || tr("教程状态读取失败"));
        setOnboardingOpen(true);
        setOnboardingLoaded(true);
      } finally {
        if (alive) setLoading(false);
      }
    }
    loadState();
    return () => { alive = false; };
  }, []);

  const appliedDevices = useRef(null);
  useEffect(() => {
    if (loading || !incomingDeviceIds?.requestId || appliedDevices.current === incomingDeviceIds.requestId) return;
    const { requestId, deviceIds } = incomingDeviceIds;
    appliedDevices.current = requestId;
    // Preserve disconnected targets as explicit blockers rather than replacing
    // them with another online device. Existing tasks own separate snapshots.
    if (Array.isArray(deviceIds) && deviceIds.length && deviceIds.every(id => typeof id === 'string' && id.trim())) {
      defaultTargetChosen.current = true;
      const ids = [...new Set(deviceIds)];
      setSelectedDeviceIds(ids);
      const target = taskApplicationTarget(ids, incomingDeviceIds.packageName);
      setIdeTarget(target);
      if (target && lastDraftView.current === 'editor') setDraft(current => prefillTaskApplication(current, target));
    }
    onDeviceRequestHandled?.(requestId);
  }, [loading, incomingDeviceIds, onDeviceRequestHandled]);

  useEffect(() => {
    if (loading || !activeDeviceId || defaultTargetChosen.current) return;
    defaultTargetChosen.current = true;
    setSelectedDeviceIds(prev => prev.length ? prev : [activeDeviceId]);
  }, [activeDeviceId, loading]);

  useEffect(() => {
    if (workspaceView === 'editor' || workspaceView === 'recording') lastDraftView.current = workspaceView;
    if (workspaceView !== 'editor') editReviewOrigin.current = null;
  }, [workspaceView]);

  useLayoutEffect(() => {
    if (!configurationFocus || workspaceView !== 'editor') return;
    const target = editorRef.current?.querySelector(`[data-task-config="${configurationFocus.key}"]`);
    if (target?.tagName === 'SUMMARY') target.parentElement.open = true;
    target?.scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  }, [configurationFocus, workspaceView]);

  useEffect(() => {
    if (loading || draftStorageBlocked) return;
    setDraftStorageError(writeTaskDraft({
      draft, savedFingerprint, workspaceView: workspaceView === 'runs' || workspaceView === 'home' ? lastDraftView.current || 'home' : workspaceView, editorMode, selectedDeviceIds
    }));
  }, [draft, savedFingerprint, workspaceView, editorMode, selectedDeviceIds, loading, draftStorageBlocked]);

  useEffect(() => {
    return subscribeTaskState(window.electronAPI, (event) => {
      setProgressGap(Boolean(event?.progressGap));
      if (Array.isArray(event?.activeTasks)) setActiveTasks(event.activeTasks);
      if (Array.isArray(event?.history)) setHistory(event.history);
    });
  }, []);

  const activeCount = activeTasks.filter(task => task.status === 'running' || task.status === 'queued').length;
  const selectedScript = scripts.find(script => script.id === selectedScriptId);
  const draftDirty = draftFingerprint(draft) !== savedFingerprint;
  const platformMismatch = taskPlatformMismatch(draft, selectedDeviceIds);
  useEffect(() => {
    if (loading || draftDirty) return;
    const next = adaptPristineBuiltin(draft, activeDeviceId);
    if (next) { setDraft(next); setSelectedScriptId(next.id); setSavedFingerprint(draftFingerprint(next)); }
  }, [activeDeviceId, draft, draftDirty, loading]);
  const selectedTask = [...activeTasks, ...history].find(task => task.id === selectedTaskId);
  useEffect(() => {
    window.electronAPI?.taskReviewSelection?.(selectedTaskId);
    return () => window.electronAPI?.taskReviewSelection?.('');
  }, [selectedTaskId]);
  useEffect(() => {
    if (!queueRequested || loading || repairing) return;
    const frame = requestAnimationFrame(() => {
      setWorkspaceView('home');
      setOnboardingOpen(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [queueRequested, loading, repairing]);
  useEffect(() => {
    const requestKey = `${incomingTaskId}:${incomingTaskRequestId}`;
    if (!incomingTaskId || loading) { incomingTaskRef.current = ''; return; }
    if (incomingTaskRef.current === requestKey) return;
    incomingTaskRef.current = requestKey;
    const known = [...activeTasks, ...history].some(task => task.id === incomingTaskId);
    Promise.resolve(known ? null : window.electronAPI?.taskState?.()).then(response => {
      if (!recorderMountedRef.current || incomingTaskRef.current !== requestKey) return;
      if (!known) {
        if (!response?.ok) throw new Error(response?.error || tr('读取失败'));
        if (![...(response.activeTasks || []), ...(response.history || [])].some(task => task.id === incomingTaskId)) {
          showToast?.(tr('运行记录不存在或已移除。'));
          onTaskRequestHandled?.({ id: incomingTaskId, requestId: incomingTaskRequestId });
          return;
        }
        setActiveTasks(response.activeTasks || []); setHistory(response.history || []);
      }
      setWorkspaceView('runs');
      setSelectedTaskId(incomingTaskId);
      onTaskRequestHandled?.({ id: incomingTaskId, requestId: incomingTaskRequestId });
    }).catch(error => { if (recorderMountedRef.current && incomingTaskRef.current === requestKey) showToast?.(error.message); });
  }, [incomingTaskId, incomingTaskRequestId, loading, activeTasks, history, showToast, onTaskRequestHandled]);
  const offlineTargets = selectedDeviceIds.filter(id => !onlineDevices.some(device => device.id === id));
  const recordingTask = useMemo(
    () => { void locale; return findOnboardingTask(recordingTaskId, activeTasks, history); },
    [recordingTaskId, activeTasks, history, locale]
  );
  const recordingTaskView = recordingTaskId === 'pending'
    ? { id: 'pending', status: 'queued', totalSteps: draft.steps?.length || 0 }
    : recordingTask;

  useEffect(() => {
    if (!onboardingOpen
      || onboardingStage !== ONBOARDING_STAGES.REPLAY
      || !recordingTaskId
      || !isTerminalTask(recordingTask)) return;
    setOnboardingStage(current => advanceOnboardingStage(current, ONBOARDING_EVENTS.TASK_FINISHED));
  }, [onboardingOpen, onboardingStage, recordingTaskId, recordingTask]);

  useEffect(() => {
    if (!onboardingInteractionActive || !recorder.deviceId || recordingTaskId) return;
    if (onlineDevices.some(device => device.id === recorder.deviceId)) return;
    clearScheduledRecorderRefresh();
    setRecorder(prev => ({
      ...prev,
      deviceId: '',
      nodes: [],
      selectedNodeIndex: '',
      screenshotDataUrl: '',
      screenshotWidth: 0,
      screenshotHeight: 0,
      loading: false,
      recording: false,
      backgroundLoading: false
    }));
    setSelectedDeviceIds([]);
    setOnboardingStage(ONBOARDING_STAGES.DEVICE_SELECT);
  }, [onboardingInteractionActive, onlineDevices, recorder.deviceId, recordingTaskId]);

  const runConfirmDialog = async () => {
    if (!confirmDialog?.onConfirm) return;
    setConfirmLoading(true);
    try {
      const result = await confirmDialog.onConfirm();
      if (result !== false) {
        if (confirmDialog.rememberKey && confirmDialog.rememberChoice) {
          rememberConfirmSuppressed(confirmDialog.rememberKey);
        }
        setConfirmDialog(null);
      }
    } catch (error) {
      showToast?.(tr("操作失败：{0}", { 0: error.message || tr("未知错误") }));
    } finally {
      setConfirmLoading(false);
    }
  };

  const openConfirmDialog = (dialog) => {
    const next = {
      ...dialog,
      rememberChoice: false,
      rememberLabel: dialog.rememberLabel || tr("下次不再提示")
    };
    if (next.rememberKey && isConfirmSuppressed(next.rememberKey)) {
      Promise.resolve()
        .then(() => next.onConfirm?.())
        .catch((error) => showToast?.(tr("操作失败：{0}", { 0: error.message || tr("未知错误") })));
      return;
    }
    setConfirmDialog(next);
  };

  const persistOnboardingStatus = async (status) => {
    const result = await window.electronAPI?.saveSettingsPatch?.({
      taskCenterOnboarding: {
        schemaVersion: 1,
        status,
        updatedAt: new Date().toISOString()
      }
    });
    if (!result?.success) {
      showToast?.(tr("教程状态保存失败：{0}", { 0: result?.error || tr("未知错误") }));
      return false;
    }
    setOnboardingLoadError('');
    setOnboardingStatus(status);
    setOnboardingOpen(false);
    setOnboardingStage(ONBOARDING_STAGES.WELCOME);
    setWorkspaceView('home');
    return true;
  };

  const retryOnboardingStateLoad = async () => {
    try {
      const result = await window.electronAPI?.loadAllSettings?.();
      if (!result?.success) {
        setOnboardingLoadError(result?.error || tr("教程状态读取失败"));
        return false;
      }
      const nextState = result.data?.settings?.taskCenterOnboarding || null;
      setOnboardingStatus(nextState?.status || null);
      setOnboardingLoadError('');
      setOnboardingOpen(!nextState);
      return true;
    } catch (error) {
      setOnboardingLoadError(error.message || tr("教程状态读取失败"));
      return false;
    }
  };

  const requestSkipOnboarding = () => {
    openConfirmDialog({
      title: tr("跳过新手教程"),
      message: tr("确定跳过教程吗？之后仍可通过任务中心右上角的“新手教程”重新打开。"),
      confirmLabel: tr("确认跳过"),
      icon: HelpCircle,
      onConfirm: () => persistOnboardingStatus('skipped')
    });
  };

  const openOnboarding = () => {
    setOnboardingStage(ONBOARDING_STAGES.WELCOME);
    setRecordingTaskId('');
    setOnboardingOpen(true);
  };

  const startOnboarding = () => {
    clearScheduledRecorderRefresh();
    setWorkspaceView('home');
    setSelectedDeviceIds([]);
    setRecorder(createRecorderState());
    setRecordingTaskId('');
    setOnboardingStage(current => advanceOnboardingStage(current, ONBOARDING_EVENTS.START));
  };

  useEffect(() => {
    if (onlineDevices.length === 0) {
      clearScheduledRecorderRefresh();
      setRecorder(prev => prev.loading || prev.recording || prev.backgroundLoading ? { ...prev, loading: false, recording: false, backgroundLoading: false } : prev);
      return;
    }
    if (onboardingInteractionActive && (
      onboardingStage === ONBOARDING_STAGES.RECORDING_ENTRY
      || onboardingStage === ONBOARDING_STAGES.DEVICE_SELECT
    )) {
      setRecorder(prev => onlineDevices.some(device => device.id === prev.deviceId)
        ? prev
        : { ...prev, deviceId: '', loading: false, recording: false, backgroundLoading: false });
      return;
    }
    const preferred = activeDeviceId || selectedDeviceIds[0] || onlineDevices[0].id;
    setRecorder(prev => (activeDeviceId ? prev.deviceId === activeDeviceId : Boolean(prev.deviceId)) ? prev : {
      ...prev,
      deviceId: preferred,
      screenshotDataUrl: '',
      nodes: [],
      loading: false,
      recording: false,
      backgroundLoading: false
    });
  }, [onlineDevices, selectedDeviceIds, onboardingInteractionActive, onboardingStage, activeDeviceId]);

  const updateRecorder = (patch) => {
    if (Object.prototype.hasOwnProperty.call(patch, 'deviceId')) clearScheduledRecorderRefresh();
    if (patch.deviceId) onActiveDeviceChange?.(patch.deviceId);
    setRecorder(prev => ({ ...prev, ...patch }));
  };

  const replaceDraft = (action) => {
    if (draftDirty) setPendingDraftAction(() => action);
    else action();
  };

  const selectScript = (script, onSelected) => {
    replaceDraft((savedScript) => {
      const next = resolveScriptAfterSave(script, savedScript);
      setSelectedScriptId(next.id);
      const editable = prefillTaskApplication(cloneScript(next), taskTarget);
      setDraft(editable);
      setSavedFingerprint(draftFingerprint(next));
      onSelected?.(editable);
    });
  };

  const createScript = () => {
    replaceDraft(() => {
      const next = createEmptyScript(taskPlatformForDevice(activeDeviceId || selectedDeviceIds[0]));
      setSelectedScriptId(next.id);
      setDraft(next);
      setSavedFingerprint(draftFingerprint(next));
      setEditorMode('simple');
      setWorkspaceView('editor');
      setConfigurationFocus({ key: 'targets' });
    });
  };

  const openProtocolDraft = script => {
    if (runInFlightRef.current || recordingRunInFlightRef.current || starting) {
      showToast?.(tr('请等待当前操作结束。'));
      return;
    }
    setSelectedTaskId('');
    replaceDraft(() => {
      const next = cloneScript(script);
      editReviewOrigin.current = null;
      defaultTargetChosen.current = true;
      setSelectedScriptId(next.id); setDraft(next); setSavedFingerprint('');
      setSavedRun(null); setSelectedDeviceIds([]);
      setEditorMode('advanced'); setWorkspaceView('editor'); setConfigurationFocus({ key:'targets' });
      showToast?.(tr('仅载入新草稿，不会发送。请重新核对串口或 IP 对端，运行前需再次确认。'));
    });
  };

  const openPreparedDraft = () => replaceDraft(async () => {
    try {
      const response = await window.electronAPI?.taskPreparedDraft?.();
      if (!response?.ok || !response.script) { showToast?.(tr('没有可载入的 Agent 草案，或草案已过期。')); return; }
      const next = { ...cloneScript(response.script), id: 'script-' + crypto.randomUUID() };
      setSelectedScriptId(next.id); setDraft(next); setSavedFingerprint('');
      setSavedRun(null); setSelectedDeviceIds([]);
      setEditorMode('advanced'); setWorkspaceView('editor'); setConfigurationFocus({ key:'targets' });
      showToast?.(tr('草案已载入编辑器，尚未运行。请核对工位和参数。'));
    } catch { showToast?.(tr('无法读取草案，请重试。')); }
  });

  const applyQuickTemplate = (templateId, afterApply) => {
    if (templateId === 'external') {
      importStressScript();
      return;
    }
    replaceDraft(() => {
      const template = createTemplateScript(templateId, taskPlatformForDevice(taskTarget?.deviceId || activeDeviceId || selectedDeviceIds[0]));
      const next = prefillTaskApplication(template, taskTarget);
      setSelectedScriptId(next.id);
      setDraft(next);
      setSavedFingerprint('');
      setEditorMode(templateId === 'rs232-stress' ? 'advanced' : 'simple');
      if (templateId === 'record') showToast?.(tr("已创建录制流程，选择设备后读取界面即可开始"));
      if (next !== template) showToast?.(tr('已预填应用包名，请核对参数后运行。'));
      else if (templateId === 'launch') showToast?.(tr("已创建启动应用压测模板，请先填写应用包名"));
      else if (templateId === 'compare') showToast?.(tr("已创建截图比对模板，请设置基准图后运行"));
      else if (templateId === 'install-launch') showToast?.(next.targetPlatform === 'harmony' ? tr('已创建鸿蒙安装启动流程，请选择 HAP/HSP 并填写 Bundle 名称。') : tr("已创建安装后启动验证模板，请先选择 APK 并填写包名"));
      else if (templateId === 'crash-capture') showToast?.(tr("已创建崩溃复现采集模板，请填写目标应用包名"));
      else if (templateId === 'smoke') showToast?.(tr("已创建基础冒烟检查模板，可直接选择设备运行"));
      else if (templateId === 'performance-watch') showToast?.(tr("已创建性能观察模板，请填写目标应用包名"));
      if (afterApply) afterApply();
      else {
        setWorkspaceView('editor');
        setConfigurationFocus({ key: getTaskReadiness(next, selectedDeviceIds, devices).issue?.key || 'targets' });
      }
    });
  };

  const openScriptEditor = (script, issue) => selectScript(script, next => {
    setEditorMode('simple');
    setWorkspaceView('editor');
    const latest = issue && getTaskReadiness(next, selectedDeviceIds, devices).issue;
    setConfigurationFocus(latest ? { key: latest.key } : null);
  });

  const previewSavedRun = script => {
    if (runInFlightRef.current) return;
    const readiness = getTaskReadiness(script, selectedDeviceIds, devices);
    if (!readiness.ready) { openScriptEditor(script, readiness.issue); return; }
    const targets = isSerialOnlyTask(script) ? [] : [...selectedDeviceIds];
    const adapted = targets.length && targets.every(id => taskPlatformForDevice(id) === 'harmony') ? adaptPristineBuiltin(script, targets[0]) : null;
    openReview({ script: cloneScript(adapted || script), deviceIds: targets, error: '' });
  };

  const startRecording = () => {
    applyQuickTemplate('record', () => {
      setRecordingTaskId('');
      setSelectedRecordingStepId('');
      setSupplementalRecording(false);
      if (onboardingOpen && onboardingStage === ONBOARDING_STAGES.RECORDING_ENTRY) {
        setSelectedDeviceIds([]);
        setRecorder(createRecorderState());
        setOnboardingStage(current => advanceOnboardingStage(current, ONBOARDING_EVENTS.OPEN_RECORDING));
      }
      setWorkspaceView('recording');
    });
  };

  const openAdvancedEditor = () => {
    setEditorMode('advanced');
    setWorkspaceView('editor');
  };

  const saveScript = async () => {
    setSaving(true);
    try {
      const res = await window.electronAPI?.taskScriptSave?.({ script: draft });
      if (res?.ok) {
        if(selectedScript?.id===res.script.id && draftFingerprint(selectedScript)!==draftFingerprint(res.script)){
          rememberScript(selectedScript);
          checkpoint('script',selectedScript.name,selectedScript);
        }
        setScripts(res.scripts || []);
        setSelectedScriptId(res.script.id);
        setDraft(cloneScript(res.script));
        setSavedFingerprint(draftFingerprint(res.script));
        showToast?.(tr("复现脚本已保存"));
        return res.script;
      } else {
        showToast?.(tr("保存失败：{0}", { 0: res?.error || tr("未知错误") }));
        return false;
      }
    } catch (error) {
      showToast?.(tr("保存失败：{0}", { 0: error.message || tr("未知错误") }));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const deleteScript = async () => {
    if (!selectedScript) return;
    const scriptToDelete = selectedScript;
    openConfirmDialog({
      title: tr("删除复现脚本"),
      message: tr("确定删除「{0}」吗？", { 0: scriptToDelete.name }),
      detail: tr("脚本中的 {0} 个步骤会一并删除；已有运行历史和证据文件不会被清除。", { 0: scriptToDelete.steps?.length || 0 }),
      confirmLabel: tr("删除脚本"),
      rememberKey: 'taskCenter.deleteScript',
      icon: Trash2,
      onConfirm: async () => {
        const res = await window.electronAPI?.taskScriptDelete?.({ id: scriptToDelete.id });
        if (!res?.ok) {
          showToast?.(tr("删除失败：{0}", { 0: res?.error || tr("未知错误") }));
          return false;
        }
        rememberScript(scriptToDelete);
        checkpoint('script',scriptToDelete.name,scriptToDelete);
        const nextScripts = res.scripts || [];
        setScripts(nextScripts);
        const next = nextScripts[0] || createEmptyScript();
        setSelectedScriptId(next.id);
        setDraft(cloneScript(next));
        setSavedFingerprint(draftFingerprint(next));
        showToast?.(tr("脚本已删除"));
        return true;
      }
    });
  };

  const completeStressScriptImport = async (filePath, scriptArgs = '') => {
    const res = await window.electronAPI?.taskStressImport?.({ filePath, scriptArgs });
    if (res?.ok) {
      setScripts(res.scripts || []);
      setSelectedScriptId(res.script.id);
      setDraft(cloneScript(res.script));
      setSavedFingerprint(draftFingerprint(res.script));
      setWorkspaceView('editor');
      setConfigurationFocus({ key: getTaskReadiness(res.script, selectedDeviceIds, devices).issue?.key || 'targets' });
      showToast?.(tr("脚本已导入"));
      return true;
    }
    showToast?.(tr("导入失败：{0}", { 0: res?.error || tr("未知错误") }));
    return false;
  };

  const importStressScript = file => replaceDraft(async () => {
    const dialog = typeof file === 'string' ? {filePaths:[file]} : await window.electronAPI?.showOpenDialog?.({
      title: tr("导入任务或外部脚本"),
      properties: ['openFile'],
      filters: [
        { name: tr("任务及外部脚本"), extensions: ['json', 'yaml', 'yml', 'py', 'sh'] },
        { name: tr("所有文件"), extensions: ['*'] }
      ]
    });
    const filePath = dialog?.filePaths?.[0];
    if (!filePath) return;
    const extension = filePath.match(/\.([^.\\/]+)$/)?.[1]?.toLowerCase() || '';
    if (extension === 'py' || extension === 'sh') {
      setExternalImportDialog({ filePath, args: '' });
      return;
    }
    await completeStressScriptImport(filePath);
  });

  const importedDrop = useRef(null);
  useEffect(()=>{
    if(!incomingFile?.requestId||loading||importedDrop.current===incomingFile.requestId)return;
    importedDrop.current=incomingFile.requestId;
    onFileHandled?.(incomingFile.requestId);
    if(incomingFile.recovery){
      const original=incomingFile.recovery;
      replaceDraft(()=>{
        const row=scripts.find(script=>script.id===original.id);
        setDraft({...cloneScript(original),id:row?.id||createEmptyScript().id});
        setSavedFingerprint(row?draftFingerprint(row):'');
        setSelectedScriptId(row?.id||'');
        setWorkspaceView('editor');setEditorMode('advanced');
      });
    }else importStressScript(incomingFile.path);
  });

  const confirmExternalScriptImport = async () => {
    if (!externalImportDialog || externalImportLoading) return;
    setExternalImportLoading(true);
    try {
      const imported = await completeStressScriptImport(externalImportDialog.filePath, externalImportDialog.args);
      if (imported) setExternalImportDialog(null);
    } finally {
      setExternalImportLoading(false);
    }
  };

  const exportStressScript = async () => {
    const dialog = await window.electronAPI?.showSaveDialog?.({
      title: tr("导出自动化压测脚本"),
      defaultPath: `${draft.name || 'stress-script'}.json`,
      filters: [
        { name: tr("JSON 压测脚本"), extensions: ['json'] },
        { name: tr("所有文件"), extensions: ['*'] }
      ]
    });
    const filePath = dialog?.filePath;
    if (!filePath) return;
    const res = await window.electronAPI?.taskStressExport?.({ script: draft, filePath });
    if (res?.ok) {
      showToast?.(tr("压测脚本已导出"));
    } else {
      showToast?.(tr("导出失败：{0}", { 0: res?.error || tr("未知错误") }));
    }
  };

  const executeRun = async (script, deviceIds, review = {}) => {
    if (runInFlightRef.current) return null;
    let request;
    try { request = prepareSavedTaskRun({ script, deviceIds, devices, outputBaseDir: taskCenterPath }); }
    catch (failure) { showToast?.(failure.message); return { ok: false, error: failure.message }; }
    if (review.fingerprint) request.preflightFingerprint = review.fingerprint;
    if (review.parallel && !review.stationId && !review.queueTaskId && request.deviceIds.length > 1) request.concurrency = 2;
    if (review.queueTaskId) request.queueTaskId = review.queueTaskId;
    if (review.serialSessionId) request.serialSessionId = review.serialSessionId;
    if (review.stationId) { request.stationId = review.stationId; request.stationSerialConfirmation = review.stationSerialConfirmation; }
    if (review.boardProof) request.boardProof = review.boardProof;
    if (review.rs232ReviewId) {
      request.rs232ReviewId = review.rs232ReviewId;
      request.confirmedRs232StepIds = review.confirmedRs232StepIds;
    }
    runInFlightRef.current = true;
    setStarting(true);
    try {
      const res = await window.electronAPI?.taskRun?.(request);
      if (res?.ok) {
        if (res.task) {
          setActiveTasks(prev => [res.task, ...prev.filter(item => item.id !== res.task.id)]);
          setSelectedTaskId(res.task.id);
        }
        if (res.task?.status === 'failed' && res.task.error) return { ok: false, error: res.task.error };
        showToast?.(request.script.mode === 'stress' ? tr("自动化压测已开始") : tr("任务已加入队列"));
        return { ok: true };
      } else {
        if (res?.code === 'TASK_PREFLIGHT_CHANGED') return { ok: false, changed: true, preflight: res.preflight, error: tr('目标、连接或文件已有变化，未开始运行。请重新检查。') };
        if (res?.code === 'TASK_RS232_CONFIRM_REQUIRED' || res?.code === 'TASK_RS232_SINGLE_CANCELLED') return { ok: false, changed: true, preflight: res.preflight, error: res.error };
        showToast?.(tr("启动失败：{0}", { 0: res?.error || tr("未知错误") }));
        return { ok: false, error: res?.error || tr('未知错误') };
      }
    } catch (error) {
      showToast?.(tr("启动失败：{0}", { 0: error.message || tr("未知错误") }));
      return { ok: false, error: error.message || tr('未知错误') };
    } finally {
      runInFlightRef.current = false;
      setStarting(false);
    }
  };
  const runScript = () => {
    const origin = editReviewOrigin.current?.id === draft.id ? editReviewOrigin.current : null;
    const readiness = getTaskReadiness(draft, selectedDeviceIds, devices);
    if (!readiness.ready) { setConfigurationFocus({ key: readiness.issue.key }); return; }
    editReviewOrigin.current = null;
    openReview({ script: cloneScript(draft), deviceIds: isSerialOnlyTask(draft) ? [] : [...selectedDeviceIds], kind: 'draft',
      ...(origin && { returnView: { stationId: origin.stationId } }), error: '' });
  };
  const confirmSavedRun = async review => {
    if (!savedRun || !review?.fingerprint || savedRun.preflightChanged || savedRun.targetKey !== targetKey) return;
    const request = savedRun;
    const result = request.kind === 'recording' ? await executeRecordingReplay(request, review)
      : await executeRun(request.script, request.deviceIds, {...review,queueTaskId:request.queueTaskId});
    if (result?.ok) setSavedRun(current => current === request ? null : current);
    else if (result) setSavedRun(current => current === request ? { ...current, error: result.error, preflightChanged: result.changed, latestPreflight: result.preflight } : current);
  };
  const fixTaskPreflight = (issue, returnView) => {
    if (runInFlightRef.current || recordingRunInFlightRef.current || !savedRun) return;
    if (['ip','serial','targets'].includes(issue.section)) {
      if (issue.section === 'targets' ? !onOpenDevices : !onOpenSerial) return;
      // Only the editor and the non-authorizing review inputs survive the detour. The dialog unmounts;
      // runtime checks, per-write approvals and the adapter confirmation must be acquired again.
      const { script, deviceIds, kind, tutorial, targetKey, queueTaskId } = savedRun;
      setSavedRun({ script, deviceIds, kind, tutorial, targetKey, queueTaskId, returnView: repairReturnView(returnView) });
      if (issue.section === 'targets') { onOpenDevices({ name:script.name }); return; }
      onOpenSerial(issue.section === 'ip' ? 'ip-control' : 'rs232', { name: script.name }); return;
    }
    const key = issue.section === 'stress' ? 'stress' : Number.isInteger(issue.stepIndex) ? `edit-step-${issue.stepIndex}` : 'steps';
    const enterEditor = () => {
      editReviewOrigin.current = { id: savedRun.script.id, stationId: returnView?.stationId || '' };
      if (!isSerialOnlyTask(savedRun.script)) { defaultTargetChosen.current = true; setSelectedDeviceIds(savedRun.deviceIds); }
      setEditorMode(key === 'stress' ? 'advanced' : 'simple'); setWorkspaceView('editor'); setConfigurationFocus({ key });
    };
    if (!savedRun.kind) {
      selectScript(savedRun.script, enterEditor);
    } else enterEditor();
    setSavedRun(null);
  };

  const refreshRecorderSnapshot = async ({ deviceId = recorder.deviceId, silent = false, background = false } = {}) => {
    const context = recorderContextRef.current;
    const isCurrent = () => recorderMountedRef.current && recorderContextRef.current === context && context.deviceId === deviceId;
    if (!isCurrent()) return false;
    if (!deviceId) {
      showToast?.(tr("请选择录制设备"));
      return false;
    }
    if (!onlineDevices.some(device => device.id === deviceId)) {
      if (!silent) showToast?.(tr("录制设备已离线，请重新连接或主动选择另一台设备"));
      return false;
    }
    if (!background) clearScheduledRecorderRefresh({ clearVisual: true });
    setRecorder(prev => prev.deviceId === deviceId ? {
      ...prev,
      ...(background ? { backgroundLoading: true } : { loading: true, error: '' })
    } : prev);
    try {
      const res = await window.electronAPI?.taskStressUiSnapshot?.({ deviceId });
      if (!isCurrent()) return false;
      if (res?.ok) {
        if(res.protectedInput) {
          setRecorder(prev=>prev.deviceId===deviceId?{...prev,nodes:[],selectedNodeIndex:'',snapshotId:'',inputText:'',
            screenshotDataUrl:'',screenshotWidth:0,screenshotHeight:0,protectedInput:true,
            error:res.screenshotError,loading:false,backgroundLoading:false}:prev);
          return false;
        }
        const screenshotDataUrl = res.screenshotDataUrl || recorder.screenshotDataUrl;
        const screenshotWidth = res.screenshotWidth || recorder.screenshotWidth;
        const screenshotHeight = res.screenshotHeight || recorder.screenshotHeight;
        const hasValidScreenshot = Boolean(screenshotDataUrl && screenshotWidth && screenshotHeight);
        setRecorder(prev => prev.deviceId === deviceId ? ({
          ...prev,
          nodes: res.nodes || [],
          protectedInput:false,
          captureBinding:onlineDevices.find(item=>item.id===deviceId),
          snapshotId: res.snapshotId || '',
          selectedNodeIndex: '',
          screenshotDataUrl: res.screenshotDataUrl || prev.screenshotDataUrl,
          screenshotWidth: res.screenshotWidth || prev.screenshotWidth,
          screenshotHeight: res.screenshotHeight || prev.screenshotHeight,
          ...(background ? { backgroundLoading: false } : { loading: false }),
          error: background ? prev.error : (res.error || res.screenshotError || (hasValidScreenshot ? '' : tr("未获取到有效设备画面")))
        }) : prev);
        if (!silent) showToast?.(tr("已读取 {0} 个界面控件", { 0: res.nodes?.length || 0 }));
        return hasValidScreenshot;
      } else {
        const message = res?.error || tr("未知错误");
        setRecorder(prev => prev.deviceId === deviceId ? {
          ...prev,
          ...(background ? { backgroundLoading: false } : { loading: false, error: message })
        } : prev);
        if (!silent) showToast?.(tr("读取界面失败：{0}", { 0: message }));
        return false;
      }
    } catch (error) {
      if (!isCurrent()) return false;
      const message = error.message || tr("未知错误");
      setRecorder(prev => prev.deviceId === deviceId ? {
        ...prev,
        ...(background ? { backgroundLoading: false } : { loading: false, error: message })
      } : prev);
      if (!silent) showToast?.(tr("读取界面失败：{0}", { 0: message }));
      return false;
    }
  };

  const scheduleRecorderSnapshotRefresh = (deviceId) => {
    const context = recorderContextRef.current;
    if (!deviceId || !recorderMountedRef.current || context.deviceId !== deviceId) return;
    clearScheduledRecorderRefresh();
    setRecorder(prev => prev.deviceId === deviceId ? { ...prev, backgroundLoading: true } : prev);
    recorderRefreshTimerRef.current = setTimeout(async () => {
      recorderRefreshTimerRef.current = null;
      if (!recorderMountedRef.current || recorderContextRef.current !== context) return;
      if (recorderActionInFlightRef.current || recorderBackgroundRefreshInFlightRef.current) {
        scheduleRecorderSnapshotRefresh(deviceId);
        return;
      }
      recorderBackgroundRefreshInFlightRef.current = true;
      let refreshed = false;
      try {
        refreshed = await refreshRecorderSnapshot({ deviceId, silent: true, background: true });
      } finally {
        recorderBackgroundRefreshInFlightRef.current = false;
      }
      if (refreshed && recorderMountedRef.current) showToast?.(tr("设备画面已刷新"));
    }, RECORDER_BACKGROUND_REFRESH_DELAY_MS);
  };

  const appendRecordedStep = (step, platform, draftId) => {
    setDraft(prev => prev.id === draftId ? ({
      ...prev,
      targetPlatform: prev.steps.length || supplementalRecording ? prev.targetPlatform : platform === 'harmony' ? 'harmony' : undefined,
      steps: [...(prev.steps || []), { ...step, id: `step-${Date.now()}-${Math.random().toString(16).slice(2)}` }]
    }) : prev);
  };

  const recordAction = async (action, extra = {}, options = {}) => {
    if (!recorder.deviceId) {
      showToast?.(tr("请选择录制设备"));
      return null;
    }
    if (!onlineDevices.some(device => device.id === recorder.deviceId)) {
      showToast?.(tr("录制设备已离线，请重新连接或主动选择另一台设备"));
      return null;
    }
    if ((draft.steps.length || supplementalRecording) && taskPlatformMismatch(draft, [recorder.deviceId])) {
      showToast?.(tr('任务平台与设备不一致，请为当前设备新建任务；旧脚本不会自动转换。'));
      return null;
    }
    if (draft.aiTargetDeviceId && draft.aiTargetDeviceId !== recorder.deviceId) {
      showToast?.(tr('此 AI 控件任务仅适用于来源设备 {0}；请选回原设备，或在新设备重新读取并选择控件。', { 0: draft.aiTargetDeviceId }));
      return null;
    }
    if (recorderActionInFlightRef.current || recorder.loading || recorder.recording || recorder.backgroundLoading) return null;
    clearScheduledRecorderRefresh({ clearVisual: true });
    const deviceId = recorder.deviceId;
    const context = recorderContextRef.current;
    const isCurrent = () => recorderMountedRef.current && recorderContextRef.current === context && context.deviceId === deviceId;
    const selectedNode = recorder.nodes.find(item => String(item.index) === String(recorder.selectedNodeIndex));
    const node = Object.prototype.hasOwnProperty.call(extra, 'node') ? extra.node : selectedNode;
    if(recorder.protectedInput || (node && privateNode(node)) || (action==='input' &&
      (!node?.resourceId||!node?.packageName||sensitiveText(extra.text)))){
      setRecorder(prev=>({...prev,inputText:'',error:tr('输入控件无法核验或内容敏感，未输入。请在设备上完成此操作。')}));
      return null;
    }
    const target=recorder.captureBinding?.id===deviceId?recorder.captureBinding:onlineDevices.find(item=>item.id===deviceId);
    let shouldRefreshSnapshot = false;
    let recordedStep = null;
    recorderActionInFlightRef.current = true;
    setRecorder(prev => ({ ...prev, recording: true, error: '', ...(action==='input'?{inputText:''}:{}) }));
    try {
      const res = await window.electronAPI?.taskStressRecordAction?.({
        deviceId,
        action,
        node,
        ...extra,
        binding:{id:deviceId,generation:target.generation,transportId:target.transportId,serverSession:target.serverSession},
        gestureSource:{width:recorder.screenshotWidth,height:recorder.screenshotHeight}
      });
      if (!isCurrent()) return null;
      if (res?.ok && res.step) {
        appendRecordedStep(res.step, taskPlatformForDevice(deviceId), draft.id);
        recordedStep = res.step;
        if (RECORD_ACTIONS_REFRESH_SNAPSHOT.has(action) && !options.skipRefresh) {
          shouldRefreshSnapshot = true;
          showToast?.(tr("已执行并记录步骤，设备画面将在空闲时刷新"));
        } else {
          showToast?.(tr("已执行并记录步骤"));
        }
      } else {
        showToast?.(tr("录制失败：{0}", { 0: res?.error || tr("未知错误") }));
      }
    } catch (error) {
      if (isCurrent()) showToast?.(tr("录制失败：{0}", { 0: error.message || tr("未知错误") }));
    } finally {
      recorderActionInFlightRef.current = false;
      if (isCurrent()) setRecorder(prev => ({ ...prev, recording: false }));
    }
    if (shouldRefreshSnapshot) scheduleRecorderSnapshotRefresh(deviceId);
    return recordedStep;
  };

  const changeRecordingDevice = (patch) => {
    updateRecorder(patch);
    if (!Object.prototype.hasOwnProperty.call(patch, 'deviceId')) return;
    setSelectedRecordingStepId('');
    if (!supplementalRecording) {
      if (patch.deviceId) setDraft(prev => prev.steps.length ? prev : { ...prev, targetPlatform: taskPlatformForDevice(patch.deviceId) === 'harmony' ? 'harmony' : undefined });
      setSelectedDeviceIds(patch.deviceId ? [patch.deviceId] : []);
    }
    setRecordingTaskId('');
    if (onboardingOpen && onboardingStage === ONBOARDING_STAGES.DEVICE_SELECT && patch.deviceId) {
      setOnboardingStage(current => advanceOnboardingStage(current, ONBOARDING_EVENTS.SELECT_DEVICE));
    }
  };

  const refreshRecordingSnapshot = async () => {
    const refreshed = await refreshRecorderSnapshot();
    if (refreshed && onboardingOpen && onboardingStage === ONBOARDING_STAGES.SNAPSHOT) {
      setOnboardingStage(current => advanceOnboardingStage(current, ONBOARDING_EVENTS.SNAPSHOT_READY));
    }
    return refreshed;
  };

  const recordingHarmony = taskPlatformForDevice(recorder.deviceId) === 'harmony';
  const recordingTapOnly = onboardingOpen && onboardingStage === ONBOARDING_STAGES.RECORD_TAP;
  const recordFromRecordingWorkspace = async (action, extra = {}) => {
    const step = await recordAction(action, extra, { skipRefresh: recordingTapOnly });
    if (step && action === 'tap' && onboardingOpen && onboardingStage === ONBOARDING_STAGES.RECORD_TAP) {
      setOnboardingStage(current => advanceOnboardingStage(current, ONBOARDING_EVENTS.TAP_RECORDED));
    }
    return step;
  };

  const runRecordingReplay = async ({ tutorial = false } = {}) => {
    if (recordingRunInFlightRef.current || recordingTaskView?.status === 'running' || recordingTaskView?.status === 'queued') return false;
    const deviceId = recorder.deviceId;
    if (!deviceId || !onlineDevices.some(device => device.id === deviceId)) {
      showToast?.(tr("请选择一台在线设备"));
      return false;
    }
    if (!draft.steps?.length) {
      showToast?.(tr("请先录制至少一个步骤"));
      return false;
    }
    const replayScript = createSingleReplayScript(draft);
    const readiness = getTaskReadiness(replayScript, [deviceId], devices);
    if (!readiness.ready) {
      setWorkspaceView('editor');
      setConfigurationFocus({ key: readiness.issue.key });
      return false;
    }
    openReview({ script: replayScript, deviceIds: [deviceId], kind: 'recording', tutorial, error: '' });
    return true;
  };

  const executeRecordingReplay = async (request, review) => {
    if (recordingRunInFlightRef.current) return null;
    const { tutorial } = request, [deviceId] = request.deviceIds;
    recordingRunInFlightRef.current = true;
    setStarting(true);
    if (!supplementalRecording) setSelectedDeviceIds([deviceId]);
    setRecordingTaskId('pending');
    try {
      const res = await window.electronAPI?.taskRun?.({
        script: request.script,
        deviceIds: [deviceId],
        outputBaseDir: taskCenterPath,
        continueOnError: false,
        concurrency: 1,
        preflightFingerprint: review.fingerprint,
        ...(review.serialSessionId ? { serialSessionId: review.serialSessionId } : {}),
        ...(review.stationId ? { stationId: review.stationId, stationSerialConfirmation: review.stationSerialConfirmation } : {}),
        ...(review.boardProof && {boardProof:review.boardProof}),
        ...(review.rs232ReviewId ? { rs232ReviewId: review.rs232ReviewId, confirmedRs232StepIds: review.confirmedRs232StepIds } : {})
      });
      if (!res?.ok || !res.task?.id) {
        setRecordingTaskId('');
        if (res?.code === 'TASK_PREFLIGHT_CHANGED') return { ok: false, changed: true, preflight: res.preflight, error: tr('目标、连接或文件已有变化，未开始运行。请重新检查。') };
        if (res?.code === 'TASK_RS232_CONFIRM_REQUIRED' || res?.code === 'TASK_RS232_SINGLE_CANCELLED') return { ok: false, changed: true, preflight: res.preflight, error: res.error };
        return { ok: false, error: res?.error || tr('未知错误') };
      }
      if (res.task.status === 'failed' && res.task.error) { setRecordingTaskId(''); return { ok: false, error: res.task.error }; }
      setRecordingTaskId(res.task.id);
      setActiveTasks(prev => prev.some(task => task.id === res.task.id)
        ? prev
        : [res.task, ...prev]);
      if (tutorial || (onboardingOpen && onboardingStage === ONBOARDING_STAGES.REPLAY)) {
        setOnboardingStage(current => advanceOnboardingStage(current, ONBOARDING_EVENTS.REPLAY_STARTED));
      }
      showToast?.(tr("回放任务已开始"));
      return { ok: true };
    } catch (error) {
      setRecordingTaskId('');
      return { ok: false, error: error.message || tr('未知错误') };
    } finally {
      recordingRunInFlightRef.current = false;
      setStarting(false);
    }
  };

  const cancelRecordingReplay = async () => {
    if (!recordingTaskId || recordingTaskId === 'pending') return;
    await cancelTask(recordingTaskId);
  };

  const restartOnboardingRecording = () => {
    clearScheduledRecorderRefresh();
    setRecordingTaskId('');
    setDraft(prev => ({ ...createSingleReplayScript(prev), steps: [] }));
    setRecorder(prev => ({
      ...prev,
      nodes: [],
      selectedNodeIndex: '',
      screenshotDataUrl: '',
      screenshotWidth: 0,
      screenshotHeight: 0,
      loading: false,
      recording: false,
      backgroundLoading: false,
      error: ''
    }));
    setOnboardingStage(ONBOARDING_STAGES.SNAPSHOT);
    setWorkspaceView('recording');
  };

  const replayOnboardingRecording = () => {
    setOnboardingStage(ONBOARDING_STAGES.REPLAY);
    runRecordingReplay({ tutorial: true });
  };

  const clearRecordedSteps = () => {
    const stepCount = draft.steps?.length || 0;
    if (stepCount === 0) return;
    openConfirmDialog({
      title: tr("清空脚本步骤"),
      message: tr("确定清空当前脚本步骤吗？"),
      detail: tr("当前 {0} 个步骤会从草稿中移除；已经保存的脚本不会被修改。", { 0: stepCount }),
      confirmLabel: tr("清空步骤"),
      rememberKey: 'taskCenter.clearSteps',
      icon: AlertCircle,
      onConfirm: () => {
        setDraft(prev => ({ ...prev, steps: [] }));
        showToast?.(tr("脚本步骤已清空"));
        return true;
      }
    });
  };

  const cancelTask = async (taskId) => {
    const res = await window.electronAPI?.taskCancel?.({ taskId });
    if (!res?.ok) showToast?.(tr("取消失败：{0}", { 0: res?.error || tr("未知错误") }));
  };

  const clearHistory = async () => {
    if (history.length === 0) return;
    const historyCount = history.length;
    openConfirmDialog({
      title: tr("清空运行历史"),
      message: tr("确定清空全部运行历史吗？"),
      detail: tr("{0} 条历史记录会从任务中心移除；已保存到磁盘的报告和证据目录不会被删除。", { 0: historyCount }),
      confirmLabel: tr("清空历史"),
      rememberKey: 'taskCenter.clearHistory',
      icon: AlertCircle,
      onConfirm: async () => {
        const res = await window.electronAPI?.taskHistoryClear?.();
        if (!res?.ok) {
          showToast?.(tr("清空失败：{0}", { 0: res?.error || tr("未知错误") }));
          return false;
        }
        setHistory([]);
        showToast?.(tr("任务历史已清空"));
        return true;
      }
    });
  };

  const toggleDevice = (deviceId) => {
    if (!selectedDeviceIds.includes(deviceId)) onActiveDeviceChange?.(deviceId);
    setSelectedDeviceIds(prev => prev.includes(deviceId) ? prev.filter(id => id !== deviceId) : [...prev, deviceId]);
  };

  const openTaskPath = async (targetPath) => {
    const res = await window.electronAPI?.artifactOpenPath?.(targetPath);
    if (!res?.ok) showToast?.(tr("打开失败：{0}", { 0: res?.error || tr("路径不可用") }));
  };

  const updateStep = (index, patch) => {
    setDraft(prev => ({
      ...prev,
      steps: prev.steps.map((step, i) => i === index ? mergeRecordedStepPatch(step, patch) : step)
    }));
  };

  const addStep = (type) => {
    setDraft(prev => ({
      ...prev,
      steps: [...prev.steps, createStep(type, prev.targetPlatform)]
    }));
  };

  const removeStep = (index) => {
    setDraft(prev => ({
      ...prev,
      steps: prev.steps.filter((_, i) => i !== index)
    }));
  };

  const moveStep = (index, delta) => {
    setDraft(prev => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.steps.length) return prev;
      const next = [...prev.steps];
      const [item] = next.splice(index, 1);
      next.splice(nextIndex, 0, item);
      return { ...prev, steps: next };
    });
  };

  const requiredFields = useMemo(() => { void locale; return getTaskRequiredFields(draft); }, [draft, locale]);
  const draftReadiness = useMemo(() => { void locale; return getTaskReadiness(draft, selectedDeviceIds, devices); }, [draft, selectedDeviceIds, devices, locale]);
  const readinessById = useMemo(() => {
    void locale;
    return workspaceView === 'home' ? new Map(scripts.map(script => [script.id, getTaskReadiness(script, selectedDeviceIds, devices)])) : null;
  }, [workspaceView, scripts, selectedDeviceIds, devices, locale]);
  const selectedRecordingStepIndex = draft.steps.findIndex(step => step.id === selectedRecordingStepId);
  const navigation = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="workbench-tabs" data-dark={isDark} role="group" aria-label={tr('任务中心')}>
        {[['home', tr('任务库'), ClipboardList], ['runs', tr('运行记录'), History]].map(([view, label, Icon]) => (
          <button key={view} type="button" aria-pressed={workspaceView === view} onClick={() => setWorkspaceView(view)}>
            {Icon && <Icon aria-hidden="true" />}<span>{label}{view === 'runs' && activeCount > 0 ? ` · ${activeCount}` : ''}</span>
          </button>
        ))}
      </div>
      <button type="button" onClick={openOnboarding} className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 py-2 text-sm hover:bg-slate-500/10 ${muted}`}>
        <HelpCircle size={15} />{tr('新手教程')}
      </button>
      {previousScript&&<button type="button" title={previousScript.name} className={`max-w-60 truncate rounded-lg px-3 py-2 text-xs ${t.button.secondary}`}
        onClick={()=>replaceDraft(()=>{
          const current=scripts.find(row=>row.id===previousScript.id);
          setSelectedScriptId(current?.id||'');
          setDraft({...cloneScript(previousScript),id:current?.id||createEmptyScript().id});
          setSavedFingerprint(current?draftFingerprint(current):'');
          setWorkspaceView('editor');rememberScript(null);
        })}>{tr('恢复上一版草稿')} · {previousScript.name}</button>}
    </div>
  );
  const targetPicker = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 data-task-config="targets" tabIndex={-1} className={`rounded-md font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500 ${text}`}>{tr('运行目标')}</h3>
        {selectedDeviceIds.length > 0 && <button type="button" onClick={() => { defaultTargetChosen.current = true; setSelectedDeviceIds([]); }} className={`text-xs underline-offset-2 hover:underline ${muted}`}>{tr('清空')}</button>}
      </div>
      {onlineDevices.length > 0 ? <div className="flex flex-wrap gap-2">
        {onlineDevices.map(device => (
          <button type="button" key={device.id} aria-pressed={selectedDeviceIds.includes(device.id)} onClick={() => { defaultTargetChosen.current = true; toggleDevice(device.id); }}
            className={`inline-flex min-h-9 max-w-full items-center gap-2 rounded-lg border px-3 py-2 text-sm ${selectedDeviceIds.includes(device.id) ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : t.button.secondary}`}>
            <Smartphone size={14} className="shrink-0" /><span className="truncate" title={device.id}>{device.model || device.name || device.id}</span>
          </button>
        ))}
        {onlineDevices.length > 1 && <button type="button" onClick={() => { defaultTargetChosen.current = true; setSelectedDeviceIds(onlineDevices.map(device => device.id)); }} className={`min-h-9 rounded-lg border px-3 py-2 text-sm ${t.button.secondary}`}>{tr('全选')}</button>}
      </div> : <p className={`text-sm ${muted}`}>{tr('暂无在线设备')}</p>}
      {offlineTargets.length > 0 && <div className="text-xs leading-5 text-amber-600 dark:text-amber-400" role="status">
        {tr('目标设备离线或未授权：{0}。不会自动切换设备。', { 0: offlineTargets.join('、') })}
        <button type="button" className="ml-2 underline" onClick={() => setSelectedDeviceIds(prev => prev.filter(id => !offlineTargets.includes(id)))}>{tr('取消勾选离线目标')}</button>
      </div>}
      {workspaceView === 'editor' && draft.aiTargetDeviceId && <p className={`text-xs ${muted}`}>{tr('此 AI 控件任务仅适用于来源设备 {0}；请选回原设备，或在新设备重新读取并选择控件。', { 0: draft.aiTargetDeviceId })}</p>}
      {workspaceView === 'editor' && platformMismatch && <p className="text-xs text-amber-600 dark:text-amber-400">{tr('任务平台与设备不一致，请为当前设备新建任务；旧脚本不会自动转换。')}</p>}
    </div>
  );

  if (loading) {
    return (
      <div className={`rounded-xl border p-8 text-center ${panelClass}`}>
        <Loader2 size={28} className="mx-auto mb-3 animate-spin text-emerald-500" />
        <div className={muted}>{tr("正在加载任务中心...")}</div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {progressGap && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 p-3 text-sm">
        <span>{tr("任务进度记录有缺口，当前显示上次读取的结果。重新读取不会重复执行任务。")}</span>
        <button type="button" onClick={() => refreshTaskState(window.electronAPI)} className={`rounded-lg border px-3 py-1.5 ${t.button.secondary}`}>{tr("重新读取进度")}</button>
      </div>}
      <div hidden={reviewOpen} className="space-y-4">
      {taskTarget&&workspaceView==='home'&&<p className={`text-xs break-all ${muted}`}>{tr('目标应用')} · {taskTarget.packageName}</p>}
      {workspaceView === 'home' && <TaskStationQueue focusQueue={queueRequested && !loading && !repairing} onQueueOpened={onQueueOpened}
        theme={t} scripts={scripts} onReview={(job,station,script)=>openReview({
        script:cloneScript(script),deviceIds:isSerialOnlyTask(script)?[]:[station.deviceId],queueTaskId:job.taskId,
        returnView:{stationId:station.id},error:'',
      })}/>}
      {workspaceView === 'home' ? (
        <TaskCenterQuickStart
          theme={t}
          navigation={navigation}
          targetPicker={(
            <details className={`relative text-sm ${text}`}>
              <summary className={`flex min-h-10 max-w-xs cursor-pointer list-none items-center gap-2 rounded-lg border px-3 py-2 [&::-webkit-details-marker]:hidden ${t.button.secondary}`}>
                <Smartphone size={15} className="shrink-0 text-emerald-500" /><span className="truncate">{targetNames(selectedDeviceIds, devices)}</span><ChevronDown size={14} className="shrink-0" />
              </summary>
              <div className={`absolute right-0 top-full z-10 mt-2 w-[min(24rem,80vw)] rounded-xl border p-4 shadow-xl ${panelClass}`}>
                {targetPicker}
              </div>
            </details>
          )}
          scripts={scripts}
          readiness={readinessById}
          devices={devices}
          targetIds={selectedDeviceIds}
          history={history}
          draft={draftDirty ? draft : null}
          templates={QUICK_TEMPLATES().filter(template => template.id !== 'record' && template.id !== 'external')}
          onRecord={startRecording}
          recordingGuide={onboardingInteractionActive && onboardingStage === ONBOARDING_STAGES.RECORDING_ENTRY}
          onImport={importStressScript}
          onPreparedDraft={openPreparedDraft}
          onCreate={createScript}
          onTemplate={applyQuickTemplate}
          onOpenScript={openScriptEditor}
          onRunScript={previewSavedRun}
          onResume={() => setWorkspaceView(lastDraftView.current || (draft.mode === 'replay' ? 'recording' : 'editor'))}
          running={starting}
        />
      ) : workspaceView === 'runs' ? (
        <>
          {navigation}
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(300px,0.7fr)_minmax(0,1.3fr)]">
            <TaskList title={tr("运行中")} tasks={activeTasks.filter(task => task.status === 'running' || task.status === 'queued')}
              empty={tr("当前没有运行中的任务")} theme={t} onCancel={cancelTask} onOpenTask={task => setSelectedTaskId(task.id)} />
            <TaskList title={tr("运行历史")} tasks={historyFilter === 'all' ? history : history.filter(task => task.status === historyFilter)}
              empty={history.length ? tr("没有符合条件的记录") : tr("暂无运行历史")} theme={t}
              onCompare={history.length > 1 ? () => { setComparisonSelection({}); setComparisonOpen(true); } : null}
              onClear={history.length ? clearHistory : null}
              filter={(
                <SelectMenu ariaLabel={tr('筛选运行结果')} value={historyFilter} onChange={setHistoryFilter} isDark={isDark} compact options={[
                  { value: 'all', label: tr('全部结果') }, { value: 'failed', label: tr('失败') },
                  { value: 'success', label: tr('成功') }, { value: 'cancelled', label: tr('已取消') }
                ]} />
              )}
              onOpenTask={task => setSelectedTaskId(task.id)} />
          </div>
        </>
      ) : workspaceView === 'recording' ? (
        <TaskCenterRecordingWorkspace
          theme={t}
          tapOnly={recordingTapOnly}
          guided={onboardingOpen}
          harmony={recordingHarmony}
          draft={draft}
          saving={saving}
          task={recordingTaskView}
          onBack={() => setWorkspaceView(supplementalRecording ? 'editor' : 'home')}
          onSave={saveScript}
          onReplay={runRecordingReplay}
          onCancel={cancelRecordingReplay}
          onClearSteps={clearRecordedSteps}
          onAddWaits={()=>{
            const updated=addUiConditions(draft.steps);
            if(!updated.changes){showToast?.(tr('未找到需要添加等待的控件。'));return;}
            setDraft(previous=>previous===draft?{...previous,steps:updated.steps}:previous);
            showToast?.(tr('已为 {0} 个操作添加控件等待。',{0:updated.changes}));
          }}
          onOpenAdvanced={openAdvancedEditor}
          selectedStepIndex={selectedRecordingStepIndex}
          onSelectStep={index => setSelectedRecordingStepId(draft.steps[index]?.id || '')}
          onUpdateStep={updateStep}
          onRemoveStep={removeStep}
          onMoveStep={moveStep}
          renderSelectedStep={(step, index) => renderStepFields(step, patch => updateStep(index, patch), isDark, draft.targetPlatform, draft.mode, t)}
          recorderPanel={(
            <StressRecorder
              recorder={recorder}
              onlineDevices={onlineDevices}
              isDark={isDark}
              softClass={softClass}
              focusedMode
              allowControlPicker={!onboardingInteractionActive}
              tapOnly={recordingTapOnly}
              selectedStep={draft.steps[selectedRecordingStepIndex]}
              onChange={changeRecordingDevice}
              onRefresh={refreshRecordingSnapshot}
              onRefreshDevices={onRefreshDevices}
              onRecord={recordFromRecordingWorkspace}
              onClearSteps={clearRecordedSteps}
            />
          )}
        />
      ) : (
        <div ref={editorRef} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={() => setWorkspaceView('home')} className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${t.button.secondary}`}><ArrowLeft size={15} />{tr('返回任务库')}</button>
            <div className="flex flex-wrap gap-2">
              {draft.mode === 'stress' && <button type="button" onClick={exportStressScript} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${t.button.secondary}`}><Download size={15} />{tr('导出')}</button>}
              {selectedScript && <button type="button" onClick={deleteScript} className="wb-btn wb-danger"><Trash2 size={15} />{tr('删除')}</button>}
            </div>
          </div>
          <section className={`rounded-xl border p-4 sm:p-5 ${panelClass}`}>
            <FieldLabel label={tr('任务名称')} isDark={isDark} />
            <input aria-label={tr('任务名称')} value={draft.name} onChange={event => setDraft(prev => ({ ...prev, name: event.target.value }))} className="max-w-xl font-semibold wb-field w-full" />
            <input aria-label={tr('任务描述')} value={draft.description} onChange={event => setDraft(prev => ({ ...prev, description: event.target.value }))} placeholder={tr('描述这个脚本的用途')} className="mt-2 block max-w-xl wb-field w-full" />
            {!isSerialOnlyTask(draft) && <p className={`mt-3 text-xs ${muted}`}>{draft.targetPlatform === 'harmony' ? tr('任务平台：Harmony/OpenHarmony') : tr('任务平台：Android（旧脚本默认）')}</p>}
          </section>
          <section className={`space-y-4 rounded-xl border p-4 sm:p-5 ${panelClass}`}>
            {isSerialOnlyTask(draft) ? <div>
              <h3 data-task-config="targets" tabIndex={-1} className={`font-semibold ${text}`}>{tr('运行目标')}</h3>
              <p className={`mt-1 text-xs ${muted}`}>{tr('此任务只使用串口，不需要选择 Android 或鸿蒙设备。')}</p>
            </div> : targetPicker}
            {!repairing && draft.steps.some(step => step.type === 'rs232Query') && <TaskSerialConnection theme={t} disabled={starting || Boolean(savedRun)} onOpenSerial={onOpenSerial} />}
            {draft.steps.some(step => step.type === 'ipControlQuery') && <button type="button" className={`rounded-lg px-3 py-2 text-sm ${t.button.secondary}`}
              onClick={() => onOpenSerial?.('ip-control')}>{tr('查看 IP Control 连接')}</button>}
          {requiredFields.length > 0 && <div className={`border-t border-current/10 pt-4 ${text}`}>
              <h3 className="text-sm font-semibold">{tr('必填参数')}</h3>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                {requiredFields.map(field => {
                  const step = draft.steps[field.index];
                  return <RequiredTaskField key={field.key} field={field} step={step} theme={t} harmony={draft.targetPlatform === 'harmony'} onChange={value => setDraft(current => {
                    if (current.id !== draft.id || current.steps[field.index]?.id !== step.id) return current;
                    return { ...current, steps: current.steps.map((item, index) => index === field.index ? { ...item, ...field.patch(value) } : item) };
                  })} />;
                })}
              </div>
            </div>}
          </section>
          <section className={`rounded-xl border p-4 sm:p-5 ${panelClass}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div data-task-config="steps" tabIndex={-1} className="rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500">
                <h3 className={`font-semibold ${text}`}>{tr('操作步骤')}</h3>
                <p className={`mt-1 text-xs ${muted}`}>{tr('{0} 个步骤，默认按顺序执行。', { 0: draft.steps.length })}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => { setSupplementalRecording(true); setSelectedRecordingStepId(''); setConfigurationFocus(null); setWorkspaceView('recording'); }} className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${t.button.secondary}`}><Smartphone size={15} />{tr('录制补充步骤')}</button>
                <SelectMenu ariaLabel={tr('添加步骤')} placeholder={tr('添加步骤')} value="" onChange={addStep} isDark={isDark} compact options={STEP_TYPES(draft.targetPlatform)} />
              </div>
            </div>
            <TaskCenterFlow key={draft.id} draft={draft} scripts={scripts} theme={t} summary={getStepSummary}
              update={steps => setDraft(current => current.steps === draft.steps ? { ...current, steps } : current)}
              edit={index => setConfigurationFocus({ key:'edit-step-'+index })}/>
            {draft.steps.length ? <div className="mt-4 space-y-2">{draft.steps.map((step, index) => {
              const summary = getStepSummary(step);
              const Icon = summary.icon;
              return <details key={step.id || index} className={`rounded-lg border ${softClass}`}>
                <summary data-task-config={`edit-step-${index}`} className="flex cursor-pointer list-none items-center gap-3 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-emerald-500/10 text-emerald-500"><Icon size={14} /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{index + 1}. {summary.title}</span><span className={`block truncate text-xs ${muted}`}>{summary.detail}</span></span>
                  {step.critical === true && <span className="shrink-0 rounded-md bg-emerald-500/10 px-2 py-1 text-xs text-emerald-500">{tr('验收点')}</span>}
                  <ChevronDown size={14} className="shrink-0" />
                </summary>
                <div className="px-2 pb-2">
                  <StepEditor step={step} index={index} theme={t} isDark={isDark} platform={draft.targetPlatform} mode={draft.mode}
                    onChange={patch => updateStep(index, patch)} onRemove={() => removeStep(index)} onMoveUp={() => moveStep(index, -1)} onMoveDown={() => moveStep(index, 1)} />
                </div>
              </details>;
            })}</div> : <p className={`py-7 text-center text-sm ${muted}`}>{tr('添加一个步骤开始编排复现流程')}</p>}
          </section>
          <details open={editorMode === 'advanced'} onToggle={event => setEditorMode(event.currentTarget.open ? 'advanced' : 'simple')} className={`rounded-xl border p-4 sm:p-5 ${panelClass}`}>
            <summary data-task-config="stress" className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden"><span className="flex items-center gap-2"><Settings2 size={16} />{tr('高级设置')}</span><ChevronDown size={15} /></summary>
            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap gap-3">
                <CheckOption label={tr("失败后继续执行")} checked={draft.continueOnError} onChange={checked => setDraft(prev => ({ ...prev, continueOnError: checked }))} isDark={isDark} />
                <CheckOption label={tr("自动化压测")} checked={draft.mode === 'stress'} onChange={checked => setDraft(prev => ({ ...prev, mode: checked ? 'stress' : 'replay' }))} isDark={isDark} />
              </div>
              {draft.mode === 'stress' && <StressConfig script={draft} isDark={isDark} softClass={softClass} onChange={patch => setDraft(prev => ({ ...prev, ...patch }))} />}
            </div>
          </details>
          <div className={`sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 shadow-sm ${panelClass}`}>
            <p className={`text-xs ${draftReadiness.ready ? muted : 'text-amber-600 dark:text-amber-400'}`}>
              {draftReadiness.ready ? (isSerialOnlyTask(draft) ? draft.steps.some(ip => ip.type === 'ipControlQuery') ? tr('运行前将核对协议连接与对端。') : tr('运行前将核对当前 RS232 串口。') : tr('已选择 {0} 台设备，默认串行运行。', { 0: selectedDeviceIds.length })) : (draftReadiness.issue.name ? tr('请填写：{0}', { 0: draftReadiness.issue.label }) : draftReadiness.issue.label)}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={saveScript} disabled={saving} className={`flex min-h-10 items-center gap-2 rounded-lg border px-3 py-2 text-sm disabled:opacity-50 ${t.button.secondary}`}><Save size={15} />{tr('保存')}</button>
              <button type="button" onClick={runScript} disabled={starting} className={`flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50 ${t.button.primary}`}>{draftReadiness.ready ? <Play size={15} /> : <Settings2 size={15} />}{draftReadiness.ready ? tr('检查并运行') : tr('定位缺项')}</button>
            </div>
          </div>
        </div>
      )}
      {draftStorageError && <div role="status" className="rounded-xl border border-red-500/20 p-3 text-sm text-red-500">
        {draftStorageError}
        <button type="button" className="ml-3 underline" onClick={() => {
          const error = writeTaskDraft({ draft, savedFingerprint, workspaceView: workspaceView === 'runs' || workspaceView === 'home' ? lastDraftView.current || 'home' : workspaceView, editorMode, selectedDeviceIds });
          setDraftStorageError(error);
          if (!error) setDraftStorageBlocked(false);
        }}>{draftStorageBlocked ? tr("以当前草稿重新保存（覆盖无法读取的草稿）") : tr("重试保存本地草稿")}</button>
      </div>}
      {onboardingLoaded && (
        <TaskCenterOnboarding
          open={onboardingOpen}
          stage={onboardingStage}
          taskId={recordingTaskId}
          task={recordingTaskView}
          theme={t}
          onStart={startOnboarding}
          onPersistStatus={persistOnboardingStatus}
          onRequestSkip={onboardingStatus ? () => setOnboardingOpen(false) : requestSkipOnboarding}
          onTemporaryClose={() => setOnboardingOpen(false)}
          onReplay={replayOnboardingRecording}
          onRestartRecording={restartOnboardingRecording}
          onCancelTask={cancelRecordingReplay}
          onRetryStateLoad={retryOnboardingStateLoad}
          dismissLabel={onboardingStatus ? tr("关闭") : tr("跳过")}
          dismissMode={onboardingStatus ? 'close' : 'skip'}
          initialError={onboardingLoadError}
        />
      )}
      {selectedTask && <TaskCenterResultDrawer key={selectedTask.id} task={selectedTask} history={history} onProtocolDraft={openProtocolDraft} savedRun={history.some(item => item.id === selectedTask.id)} theme={t} onClose={() => setSelectedTaskId('')} onCancel={cancelTask} onOpenPath={openTaskPath}
        onOpenAnalysis={onOpenAnalysis}
        onCompareParent={task => { setComparisonSelection({ beforeId: task.parentTaskId, afterId: task.id }); setSelectedTaskId(''); setComparisonOpen(true); }}
        onRerun={task => { if (task) { setActiveTasks(items => [task, ...items.filter(item => item.id !== task.id)]); setSelectedTaskId(task.id); } }} />}
      </div>
      {savedRun && !repairing && <TaskSavedRunDialog request={savedRun} devices={devices} busy={starting} error={savedRun.error} theme={t}
        targetKey={targetKey} targetChanged={savedRun.targetKey !== targetKey}
        stationRef={stationRef}
        onCancel={() => { if (!runInFlightRef.current && !recordingRunInFlightRef.current) setSavedRun(null); }} onConfirm={confirmSavedRun} onFix={fixTaskPreflight}
        onRecheck={() => setSavedRun(current => current ? { ...current, error: '', preflightChanged: false, latestPreflight: undefined } : current)}
        onTargetsChange={(deviceIds, options) => {
          if (runInFlightRef.current || recordingRunInFlightRef.current) return;
          if (!options?.fromStation && !options?.confirmConnection) setSelectedDeviceIds(deviceIds);
          setSavedRun(current => current ? { ...current, deviceIds, targetKey:reviewTargets(deviceIds, devices, activeDeviceId),
            ...(options?.confirmConnection && { returnView:{ stationId:options.stationId } }),
            error: '', preflightChanged:false, latestPreflight:undefined } : current);
        }} />}
      {comparisonOpen && <TaskRunComparisonDialog history={history} theme={t} initialAfterId={comparisonSelection.afterId} initialBeforeId={comparisonSelection.beforeId} onClose={() => setComparisonOpen(false)} onOpenPath={openTaskPath} />}
      {pendingDraftAction && (
        <TaskCenterDraftDialog
          name={draft.name}
          saving={saving}
          theme={t}
          onCancel={() => setPendingDraftAction(null)}
          onDiscard={() => { const action = pendingDraftAction; setPendingDraftAction(null); action(); }}
          onSave={async () => {
            const action = pendingDraftAction;
            const savedScript = await saveScript();
            if (savedScript) {
              setPendingDraftAction(null);
              action(savedScript);
            }
          }}
        />
      )}
      <ConfirmDialog
        dialog={confirmDialog}
        theme={t}
        loading={confirmLoading}
        onRememberChoiceChange={confirmDialog?.rememberKey ? (checked) => {
          setConfirmDialog(prev => prev ? { ...prev, rememberChoice: checked } : prev);
        } : undefined}
        onCancel={() => setConfirmDialog(null)}
        onConfirm={runConfirmDialog}
      />
      <ExternalScriptImportDialog
        dialog={externalImportDialog}
        theme={t}
        loading={externalImportLoading}
        onChange={(args) => {
          setExternalImportDialog(prev => prev ? { ...prev, args } : prev);
        }}
        onCancel={() => setExternalImportDialog(null)}
        onConfirm={confirmExternalScriptImport}
      />
    </div>
  );
}

function RequiredTaskField({ field, step, harmony, theme, onChange }) {
  const formats = field.name === 'baselinePath' ? ['png', 'jpg', 'jpeg'] : field.name === 'localPath' ? (harmony ? ['hap', 'hsp'] : ['apk']) : null;
  const chooseFile = formats && (async () => {
    const result = await window.electronAPI?.showOpenDialog?.({ title: field.label, properties: ['openFile'], filters: [{ name: field.label, extensions: formats }] });
    if (result?.filePaths?.[0]) onChange(result.filePaths[0]);
  });
  const muted = theme.textMuted;
  return (
    <div className="space-y-1.5">
      <label className="block">
        <span className="block text-sm font-medium">{field.label}{field.missing && <span className="ml-1 text-amber-500" aria-hidden="true">*</span>}</span>
        <span className={`mb-1.5 mt-0.5 block text-xs ${muted}`}>{field.index + 1}. {getStepSummary(step).title}</span>
        <input data-task-config={field.key} value={field.value} onChange={event => onChange(event.target.value)} aria-required="true"
          placeholder={field.name === 'packageName' ? 'com.example.app' : undefined} className={`w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500 ${theme.input}`} />
      </label>
      {chooseFile && <button type="button" onClick={chooseFile} className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${theme.button.secondary}`}><FolderOpen size={14} />{tr('选择文件')}</button>}
    </div>
  );
}

function ConfirmDialog({ dialog, theme, loading, onRememberChoiceChange, onCancel, onConfirm }) {
  useLocale();
  useEffect(() => {
    if (!dialog) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !loading) onCancel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dialog, loading, onCancel]);

  if (!dialog || typeof document === 'undefined') return null;

  const isDark = isDarkTheme(theme);
  const Icon = dialog.icon || AlertCircle;
  const panelClass = isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-white border-slate-200';
  const titleClass = isDark ? 'text-[#E8EAED]' : 'text-slate-900';
  const textClass = isDark ? 'text-[#BDC1C6]' : 'text-slate-600';
  const detailClass = isDark ? 'bg-[#2D2F33] border-[#3E4145] text-[#9AA0A6]' : 'bg-slate-50 border-slate-200 text-slate-500';

  return createPortal(
    <div
      className="fixed inset-0 z-[140] flex items-center justify-center bg-black/55 px-4 py-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !loading) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-confirm-title"
        className={`w-full max-w-md rounded-xl border p-5 shadow-2xl ${panelClass}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-red-500/10 text-red-400">
            <Icon size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 id="task-confirm-title" className={`text-base font-semibold ${titleClass}`}>{dialog.title}</h3>
            <p className={`mt-2 text-sm leading-6 ${textClass}`}>{dialog.message}</p>
            {dialog.detail && (
              <div className={`mt-3 rounded-lg border px-3 py-2 text-xs leading-5 ${detailClass}`}>
                {dialog.detail}
              </div>
            )}
          </div>
        </div>
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {onRememberChoiceChange ? (
            <label className={`inline-flex items-center gap-2 text-sm ${textClass}`}>
              <input
                type="checkbox"
                checked={!!dialog.rememberChoice}
                disabled={loading}
                onChange={(event) => onRememberChoiceChange(event.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-emerald-500 focus:ring-emerald-500 disabled:opacity-60"
              />
              <span>{dialog.rememberLabel || tr("下次不再提示")}</span>
            </label>
          ) : <span />}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            autoFocus
            disabled={loading}
            onClick={onCancel}
            className="wb-btn"
          >{tr("取消")}</button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className="wb-btn wb-danger"
          >
            {loading && <Loader2 size={14} className="animate-spin" />}
            {loading ? tr("处理中...") : dialog.confirmLabel || tr("确定")}
          </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

function ExternalScriptImportDialog({ dialog, theme, loading, onChange, onCancel, onConfirm }) {
  useLocale();
  useEffect(() => {
    if (!dialog) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !loading) onCancel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dialog, loading, onCancel]);

  if (!dialog || typeof document === 'undefined') return null;

  const isDark = isDarkTheme(theme);
  const fileName = String(dialog.filePath || '').split(/[\\/]/).pop() || tr("外部脚本");
  const panelClass = isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-white border-slate-200';
  const titleClass = isDark ? 'text-[#E8EAED]' : 'text-slate-900';
  const textClass = isDark ? 'text-[#BDC1C6]' : 'text-slate-600';
  const pathClass = isDark ? 'bg-[#2D2F33] border-[#3E4145] text-[#9AA0A6]' : 'bg-slate-50 border-slate-200 text-slate-500';

  return createPortal(
    <div
      className="fixed inset-0 z-[145] flex items-center justify-center bg-black/55 px-4 py-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !loading) onCancel();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="external-script-import-title"
        className={`w-full max-w-lg rounded-xl border p-5 shadow-2xl ${panelClass}`}
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (!loading) onConfirm();
        }}
      >
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-400">
            <Terminal size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 id="external-script-import-title" className={`text-base font-semibold ${titleClass}`}>{tr("导入外部脚本")}</h3>
            <p className={`mt-2 text-sm ${textClass}`}>{fileName}</p>
            <div className={`mt-3 break-all rounded-lg border px-3 py-2 text-xs leading-5 ${pathClass}`}>
              {dialog.filePath}
            </div>
          </div>
        </div>
        <label className="mt-5 block">
          <span className={`block text-xs font-medium ${textClass}`}>{tr("脚本参数（可选）")}</span>
          <input
            autoFocus
            value={dialog.args || ''}
            disabled={loading}
            onChange={(event) => onChange(event.target.value)}
            placeholder="-s {deviceId} -n 20"
            className="wb-field mt-2 w-full font-mono"
          />
          <span className={`mt-2 block text-xs leading-5 ${textClass}`}>{tr("可留空。如脚本需要指定设备，请按脚本规范填写参数，可使用 ")}{'{deviceId}'}{tr(" 等占位符。")}</span>
        </label>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="wb-btn"
          >{tr("取消")}</button>
          <button
            type="submit"
            disabled={loading}
            className="wb-btn wb-primary"
          >
            {loading && <Loader2 size={14} className="animate-spin" />}
            {loading ? tr("导入中...") : tr("导入脚本")}
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
}

function StressConfig({ script, isDark, softClass, onChange }) {
  useLocale();
  const loop = script.loop || {};
  const acceptance = script.acceptance || {};
  const thresholds = acceptance.thresholds || {};
  const report = script.report || {};
  const serialOnly = isSerialOnlyTask(script);
  const setLoop = (patch) => onChange({ loop: { ...loop, ...patch } });
  const setAcceptance = (patch) => onChange({ acceptance: { ...acceptance, ...patch } });
  const setThresholds = (patch) => setAcceptance({ thresholds: { ...thresholds, ...patch } });
  const setReport = (patch) => onChange({ report: { ...report, ...patch } });

  return (
    <div className={`rounded-xl border p-4 ${softClass}`}>
      <div className={`font-semibold ${isDark ? 'text-[#E8EAED]' : 'text-slate-800'}`}>{tr("自动化压测")}</div>
      <p className={`text-xs mt-1 ${isDark ? 'text-[#9AA0A6]' : 'text-slate-500'}`}>{tr('仅按时长运行时，循环次数填 0；不需要轮次等待时，间隔填 0。')}</p>

      <div className="mt-4 grid gap-3 lg:grid-cols-4">
        <NumberField label={tr("循环次数")} value={loop.count ?? 1} onChange={(value) => setLoop({ count: value })} isDark={isDark} />
        <NumberField label={tr("最长时长(ms)")} value={loop.durationMs ?? 0} onChange={(value) => setLoop({ durationMs: value })} isDark={isDark} />
        <NumberField label={tr("轮次间隔(ms)")} value={loop.intervalMs ?? 1000} onChange={(value) => setLoop({ intervalMs: value })} isDark={isDark} />
        <NumberField label={tr("最低成功率(%)")} value={acceptance.minSuccessRate ?? 100} onChange={(value) => setAcceptance({ minSuccessRate: value })} isDark={isDark} />
      </div>

      {!serialOnly && <div className="mt-3 grid gap-3 lg:grid-cols-4">
        <NumberField label={tr("CPU阈值(%)")} value={thresholds.cpu ?? ''} onChange={(value) => setThresholds({ cpu: value })} isDark={isDark} />
        <NumberField label={tr("内存阈值(%)")} value={thresholds.memory ?? ''} onChange={(value) => setThresholds({ memory: value })} isDark={isDark} />
        <NumberField label={tr("温度阈值(℃)")} value={thresholds.batteryTemp ?? ''} onChange={(value) => setThresholds({ batteryTemp: value })} isDark={isDark} />
        <NumberField label={tr("存储阈值(%)")} value={thresholds.dataUsed ?? ''} onChange={(value) => setThresholds({ dataUsed: value })} isDark={isDark} />
      </div>}

      <div className="mt-4 flex flex-wrap gap-3">
        <CheckOption label={tr('允许部分轮次失败，按最低成功率验收')} checked={acceptance.failurePolicy === 'min-rate'} onChange={checked => setAcceptance({ failurePolicy: checked ? 'min-rate' : 'strict' })} isDark={isDark} />
        <CheckOption label={tr("失败后继续下一轮")} checked={loop.continueOnError !== false} onChange={(checked) => setLoop({ continueOnError: checked })} isDark={isDark} />
        {!serialOnly && <><CheckOption label={tr("检测崩溃日志")} checked={acceptance.failOnCrash !== false} onChange={(checked) => setAcceptance({ failOnCrash: checked })} isDark={isDark} />
        <CheckOption label={tr("检测 ANR 日志")} checked={acceptance.failOnAnr !== false} onChange={(checked) => setAcceptance({ failOnAnr: checked })} isDark={isDark} />
        <CheckOption label={tr("轮次性能快照")} checked={report.includePerformance === true} onChange={(checked) => setReport({ includePerformance: checked })} isDark={isDark} />
        <CheckOption label={tr("报告 AI 分析")} checked={report.includeAiSummary === true} onChange={(checked) => setReport({ includeAiSummary: checked })} isDark={isDark} /></>}
      </div>
    </div>
  );
}

function CheckOption({ label, checked, onChange, isDark }) {
  useLocale();
  return (
    <label className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${isDark ? 'border-[#5F6368] bg-[#2D2F33] text-[#E8EAED]' : 'border-slate-200 bg-white text-slate-700'}`}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-emerald-500" />
      {label}
    </label>
  );
}

function StressRecorder({ recorder, onlineDevices, isDark, softClass, simpleMode = false, focusedMode = false, tapOnly = false, allowControlPicker = true, selectedStep, onChange, onRefresh, onRefreshDevices, onRecord, onClearSteps }) {
  const harmony = taskPlatformForDevice(recorder.deviceId) === 'harmony';
  const keyValue = harmony && /^\d+$/.test(String(recorder.keyCode || '')) ? '' : recorder.keyCode;
  useLocale();
  const selectedNode = recorder.nodes.find(node => String(node.index) === String(recorder.selectedNodeIndex));
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const previewRef = useRef(null);
  const detachedPreviewRef = useRef(null);
  const detachedViewportRef = useRef(null);
  const pointerRef = useRef(null);
  const [gesture, setGesture] = useState(null);
  const [detachedOpen, setDetachedOpen] = useState(false);
  const [detachedViewportSize, setDetachedViewportSize] = useState({ width: 0, height: 0 });
  const hasScreenshot = Boolean(recorder.screenshotDataUrl && recorder.screenshotWidth && recorder.screenshotHeight);
  const recorderBusy = recorder.loading || recorder.recording || recorder.backgroundLoading;
  const recorderRefreshBusy = recorder.loading || recorder.backgroundLoading;
  const recorderBusyLabel = recorder.recording ? tr("正在执行并记录操作...") : recorder.backgroundLoading ? tr("正在刷新设备画面...") : tr("正在读取设备画面...");

  useEffect(() => {
    if (!detachedOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      clearRecorderPointer(pointerRef);
      setGesture(null);
      setDetachedOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [detachedOpen]);

  useEffect(() => {
    if (!detachedOpen || !detachedViewportRef.current) return undefined;
    const element = detachedViewportRef.current;
    let frameId = 0;
    const updateViewportSize = () => {
      const rect = element.getBoundingClientRect();
      setDetachedViewportSize(prev => {
        const width = Math.floor(rect.width);
        const height = Math.floor(rect.height);
        if (prev.width === width && prev.height === height) return prev;
        return { width, height };
      });
    };
    const scheduleUpdate = () => {
      if (frameId) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(updateViewportSize);
    };
    const observer = new ResizeObserver(scheduleUpdate);
    observer.observe(element);
    scheduleUpdate();
    return () => {
      if (frameId) cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [detachedOpen]);

  useEffect(() => {
    if (!recorderBusy) return undefined;
    clearRecorderPointer(pointerRef);
    const frameId = requestAnimationFrame(() => setGesture(null));
    return () => cancelAnimationFrame(frameId);
  }, [recorderBusy]);

  const closeDetachedPreview = () => {
    clearRecorderPointer(pointerRef);
    setGesture(null);
    setDetachedOpen(false);
  };

  const handlePreviewPointerDown = (event, element) => {
    if (!hasScreenshot || recorderBusy || pointerRef.current || event.button !== 0 || event.isPrimary === false) return;
    const point = getPreviewDevicePoint(event, element, recorder);
    if (!point) return;
    pointerRef.current = { point, pointerId: event.pointerId, startedAt: performance.now(), points: [point],
      deviceId: recorder.deviceId, screenshot: recorder.screenshotDataUrl, captureTarget: event.currentTarget };
    setGesture({ start: point, current: point, points: [point] });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePreviewPointerMove = (event, element) => {
    const start = pointerRef.current;
    if (!start || start.pointerId !== event.pointerId || recorderBusy) return;
    const point = getPreviewDevicePoint(event, element, recorder, true);
    if (!point) return;
    start.points = appendRecorderGesturePoint(start.points, point);
    setGesture({ start: start.point, current: point, points: start.points });
  };

  const handlePreviewPointerCancel = event => {
    if (pointerRef.current?.pointerId !== event.pointerId) return;
    clearRecorderPointer(pointerRef);
    setGesture(null);
  };

  const handlePreviewPointerUp = (event, element) => {
    const start = pointerRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    handlePreviewPointerCancel(event);
    if (recorderBusy || start.deviceId !== recorder.deviceId || start.screenshot !== recorder.screenshotDataUrl) return;
    const end = getPreviewDevicePoint(event, element, recorder, true);
    if (!end) return;
    const recorded = classifyRecorderGesture({ points: appendRecorderGesturePoint(start.points, end, true),
      elapsedMs: performance.now() - start.startedAt, width: recorder.screenshotWidth, height: recorder.screenshotHeight, tapOnly, harmony });
    if (!recorded) return;
    if (recorded.unsupported === 'curve') {
      onChange({ error: tr('鸿蒙 UITest 不能保持曲线手势，请改用直线滑动步骤。') });
      return;
    }
    const { action, args } = recorded;
    if (action === 'swipe') {
      const { x, y, endX, endY, durationMs, points } = args;
      onChange({ swipe: { ...recorder.swipe, x, y, endX, endY, durationMs, points } });
    } else {
      const node = findNodeAtPoint(recorder.nodes, end);
      if (node) {
        onChange({ selectedNodeIndex: node.index });
        if(node.resourceId||node.text||node.contentDesc)args.node=node;
      }
      if (action === 'longPress') onChange({ longPress: { ...recorder.longPress, x: args.x, y: args.y,
        ...(args.durationMs !== null ? { durationMs: args.durationMs } : {}) } });
    }
    onRecord(action, args);
  };

  const detachedPreview = hasScreenshot && detachedOpen && typeof document !== 'undefined' ? createPortal(
    <div className="fixed inset-0 z-[150] bg-black/70 p-4">
      <div className={`flex h-full flex-col overflow-hidden rounded-xl border shadow-2xl ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-white'}`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 ${isDark ? 'border-[#3E4145]' : 'border-slate-200'}`}>
          <div>
            <div className={`font-semibold ${text}`}>{tr("设备画面")}</div>
            <div className={`mt-1 text-xs ${muted}`}>{tr("{0}x{1} · 点击记录点击，长按记录长按，拖拽记录滑动", { 0: recorder.screenshotWidth, 1: recorder.screenshotHeight })}</div>
          </div>
          <button
            type="button"
            onClick={closeDetachedPreview}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs ${isDark ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}
          >{tr("关闭")}</button>
        </div>
        <div ref={detachedViewportRef} className={`flex flex-1 items-center justify-center overflow-hidden p-4 ${isDark ? 'bg-black/30' : 'bg-slate-50'}`}>
          <RecorderPreviewSurface
            recorder={recorder}
            previewRef={detachedPreviewRef}
            gesture={gesture}
            selectedStep={selectedStep}
            busy={recorderBusy}
            busyLabel={recorderBusyLabel}
            isDark={isDark}
            tapOnly={tapOnly}
            className={`relative mx-auto overflow-hidden rounded-lg border touch-none select-none shadow-xl ${recorderBusy ? 'cursor-wait' : 'cursor-crosshair'} ${isDark ? 'border-[#3E4145] bg-black' : 'border-slate-200 bg-slate-100'}`}
            style={getDetachedPreviewStyle(recorder, detachedViewportSize)}
            onPointerDown={(event) => handlePreviewPointerDown(event, detachedPreviewRef.current)}
            onPointerMove={(event) => handlePreviewPointerMove(event, detachedPreviewRef.current)}
            onPointerUp={(event) => handlePreviewPointerUp(event, detachedPreviewRef.current)}
            onPointerCancel={handlePreviewPointerCancel}
          />
        </div>
      </div>
    </div>,
    document.body
  ) : null;

  return (
    <div className={`rounded-xl border p-4 ${softClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className={`font-semibold ${text}`}>{tr("录制回放")}</div>
          <div className={`text-xs mt-1 ${muted}`}>
            {tapOnly
              ? tr("选择设备并读取界面后，点击一个安全位置即可录制。")
              : focusedMode
                ? harmony ? tr("鸿蒙支持点击、原生长按和直线滑动，不录制曲线。")
                  : tr("在设备画面上点击、长按，或拖出直线和曲线路径；录制会执行一次该操作。")
                : simpleMode
                ? tr("读取界面后，直接点击、长按或拖拽设备画面生成步骤。")
                : tr("读取设备 UI 层级，执行一次操作并追加为可回放步骤。")}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div data-task-center-guide={focusedMode ? 'device-select' : undefined} className="flex flex-wrap items-center gap-2">
            {focusedMode && onlineDevices.length === 0 && (
              <>
                <span className={`text-xs ${muted}`}>{tr("暂无在线设备，请检查 USB 调试和授权。")}</span>
                <button type="button" onClick={onRefreshDevices} className={`rounded-lg border px-3 py-2 text-xs ${isDark ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-white'}`}>{tr("重新检测")}</button>
              </>
            )}
            {onlineDevices.map(device => {
              const selected = recorder.deviceId === device.id;
              return (
                <button
                  key={device.id}
                  disabled={recorderBusy}
                  onClick={() => {
                    closeDetachedPreview();
                    onChange({ deviceId: device.id, nodes: [], selectedNodeIndex: '', screenshotDataUrl: '', screenshotWidth: 0, screenshotHeight: 0, loading: false, recording: false, backgroundLoading: false, error: '', inputText:'',protectedInput:false,captureBinding:null });
                  }}
                  className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50 ${selected ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400' : isDark ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-white'}`}
                >
                  <Smartphone size={13} />
                  <span className="max-w-[180px] truncate">{device.model || device.name || device.id}</span>
                </button>
              );
            })}
          </div>
          <button data-task-center-guide={focusedMode ? 'snapshot' : undefined} onClick={onRefresh} disabled={!onlineDevices.some(device => device.id === recorder.deviceId) || recorderBusy || recorder.backgroundLoading} className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-1.5 disabled:opacity-50 ${isDark ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-white'}`}>
            <RefreshCw size={13} className={recorderRefreshBusy ? 'animate-spin' : ''} />{tr("读取界面")}</button>
          {!focusedMode && (
            <button onClick={onClearSteps} className="px-3 py-2 rounded-lg border border-red-500/30 text-xs text-red-400 hover:bg-red-500/10 inline-flex items-center gap-1.5">
              <Trash2 size={13} />{tr("清空步骤")}</button>
          )}
        </div>
      </div>

      {recorder.error && (
        <div className={`mt-3 rounded-lg border px-3 py-2 text-xs ${isDark ? 'border-red-500/30 bg-red-500/10 text-red-300' : 'border-red-200 bg-red-50 text-red-600'}`}>
          {tr(recorder.error)}
        </div>
      )}

      <div className={`mt-4 grid gap-4 ${focusedMode ? 'grid-cols-1' : '2xl:grid-cols-[minmax(300px,0.9fr)_minmax(380px,1.1fr)]'}`}>
        <div className={`rounded-lg border overflow-hidden min-w-0 ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-white'}`}>
          <div className={`px-3 py-2 border-b flex flex-wrap items-center justify-between gap-3 text-xs ${isDark ? 'border-[#3E4145] text-[#9AA0A6]' : 'border-slate-100 text-slate-500'}`}>
            <div className="flex items-center gap-2">
              <span>{tr("设备画面")}</span>
              <span>{hasScreenshot ? `${recorder.screenshotWidth}x${recorder.screenshotHeight}` : tr("未读取")}</span>
              {recorder.backgroundLoading && !recorder.loading && (
                <span className="inline-flex items-center gap-1 text-emerald-500">
                  <Loader2 size={12} className="animate-spin" />{tr("后台刷新中")}</span>
              )}
            </div>
            {hasScreenshot && allowControlPicker && (
              <button
                type="button"
                onClick={() => setDetachedOpen(true)}
                className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 ${isDark ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                title={tr("放大查看")}
              >
                <Maximize2 size={12} />{tr("放大查看")}</button>
            )}
          </div>
          <div className="p-3">
            {hasScreenshot ? (
              <RecorderPreviewSurface
                recorder={recorder}
                previewRef={previewRef}
                gesture={gesture}
                selectedStep={selectedStep}
                busy={recorderBusy}
                busyLabel={recorderBusyLabel}
                isDark={isDark}
                tapOnly={tapOnly}
                guideTarget={focusedMode ? 'preview' : undefined}
                showNodeOverlays={!focusedMode}
                className={`relative mx-auto w-full overflow-hidden rounded-lg border touch-none select-none ${recorderBusy ? 'cursor-wait' : 'cursor-crosshair'} ${isDark ? 'border-[#3E4145] bg-black' : 'border-slate-200 bg-slate-100'}`}
                style={{ aspectRatio: `${recorder.screenshotWidth} / ${recorder.screenshotHeight}`,
                  maxWidth: Math.floor(460 * recorder.screenshotWidth / recorder.screenshotHeight) }}
                onPointerDown={(event) => handlePreviewPointerDown(event, previewRef.current)}
                onPointerMove={(event) => handlePreviewPointerMove(event, previewRef.current)}
                onPointerUp={(event) => handlePreviewPointerUp(event, previewRef.current)}
                onPointerCancel={handlePreviewPointerCancel}
              />
            ) : (
              <div className={`py-16 text-center text-sm ${muted}`}>
                {recorder.loading ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 size={16} className="animate-spin" />{tr("正在读取设备画面...")}</span>
                ) : tapOnly ? tr("点击“读取界面”后，可在真实设备画面上录制一次点击。") : tr("点击“读取界面”后，可直接在设备画面上点击、长按或拖拽录制。")}
              </div>
            )}
          </div>

        </div>
      </div>
      {allowControlPicker && <details className="mt-4 rounded-lg border border-current/10">
        <summary className={`flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden ${text}`}>{tr('控件与更多录制方式')}<ChevronDown size={15} /></summary>
        <div className="space-y-3 p-3 pt-0">
          <div className="overflow-hidden rounded-lg border border-current/10">
              <div className={`border-t px-3 py-2 flex items-center justify-between gap-3 text-xs ${isDark ? 'border-[#3E4145] text-[#9AA0A6]' : 'border-slate-100 text-slate-500'}`}>
                <span>{tr("当前界面控件")}</span>
                <span>{recorder.nodes.length > 0 ? tr("{0} 个", { 0: recorder.nodes.length }) : tr("未读取")}</span>
              </div>
              <div className="max-h-[220px] overflow-y-auto p-2 space-y-1.5">
                {recorder.nodes.length === 0 ? (
                  <div className={`py-8 text-center text-sm ${muted}`}>{tr("控件列表为空")}</div>
                ) : recorder.nodes.map(node => (
                  <button
                    key={node.index}
                    onClick={() => onChange({ selectedNodeIndex: node.index })}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${String(recorder.selectedNodeIndex) === String(node.index) ? 'border-emerald-500/40 bg-emerald-500/10' : isDark ? 'border-transparent hover:bg-[#2D2F33]' : 'border-transparent hover:bg-slate-50'}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className={`text-sm font-semibold truncate ${text}`}>{node.label}</div>
                        <div className={`text-[11px] mt-1 truncate ${muted}`}>{node.resourceId || node.contentDesc || node.className || node.xpath || tr("无标识")}</div>
                      </div>
                      <div className={`text-[10px] shrink-0 ${muted}`}>#{node.index}</div>
                    </div>
                    <div className={`mt-1 text-[11px] truncate ${muted}`}>{node.bounds}</div>
                  </button>
                ))}
              </div>
          </div>
          <div className="space-y-3 min-w-0">
          <TaskAiTargets key={recorder.deviceId} recorder={recorder} busy={recorderBusy} isDark={isDark} />
          <div className={`rounded-lg border p-4 ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-white'}`}>
            <div className={`text-xs mb-2 ${muted}`}>{tr("选中控件")}</div>
            <div className={`text-base font-semibold break-words ${text}`}>{selectedNode?.label || tr("未选择控件")}</div>
            {simpleMode ? (
              <div className={`text-xs mt-1 ${muted}`}>{tr("设备画面点击按坐标保存；等待和断言会保存控件信息。")}</div>
            ) : (
              <>
                <div className={`text-xs mt-1 break-all ${muted}`}>{selectedNode?.resourceId || selectedNode?.contentDesc || selectedNode?.className || selectedNode?.xpath || '-'}</div>
                <div className={`text-[11px] mt-1 ${muted}`}>{selectedNode?.bounds || '-'}</div>
              </>
            )}
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button disabled={!selectedNode || recorderBusy} onClick={() => onRecord('tap')} className="wb-btn">
                <Smartphone size={13} />{tr("点击")}</button>
              <button disabled={!selectedNode || recorderBusy} onClick={() => onRecord('longPress', harmony ? { longPressMode: 'native', durationMs: null } : { durationMs: recorder.longPress.durationMs })} className="wb-btn">
                <Smartphone size={13} />{tr("长按")}</button>
              <button disabled={!selectedNode || recorderBusy} onClick={() => onRecord('waitText', { timeoutMs: recorder.timeoutMs })} className="wb-btn">
                <Clock3 size={13} />{tr("等待")}</button>
              <button disabled={!selectedNode || recorderBusy} onClick={() => onRecord('assertText', { timeoutMs: recorder.timeoutMs })} className="wb-btn">
                <CheckCircle2 size={13} />{tr("断言")}</button>
            </div>
          </div>

          <div className={`grid gap-3 ${simpleMode ? 'lg:grid-cols-1' : 'lg:grid-cols-2'}`}>
            <div className={`rounded-lg border p-3 space-y-2 ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-white'}`}>
              <TextField label={tr("输入文本")} value={recorder.inputText} onChange={(value) => onChange({ inputText: value })} placeholder={tr('仅限非敏感测试文字，先选中输入框')} isDark={isDark} />
              <button disabled={!recorder.inputText || recorderBusy || recorder.protectedInput || !selectedNode?.resourceId} onClick={() => onRecord('input', { text: recorder.inputText })} className="wb-btn w-full">
                <Terminal size={13} />{tr("输入并记录")}</button>
            </div>

            {!simpleMode && (
              <div className={`rounded-lg border p-3 space-y-2 ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-white'}`}>
                <TextField label="KeyCode" value={keyValue} onChange={(value) => onChange({ keyCode: value })} placeholder={harmony ? 'Home / Back / Power / native:2072' : tr("例如：66")} isDark={isDark} />
                <button disabled={!keyValue || recorderBusy} onClick={() => onRecord('keyevent', { keyCode: keyValue })} className="wb-btn w-full">
                  <Terminal size={13} />{tr("按键并记录")}</button>
              </div>
            )}
          </div>
          </div>
          <div className={`rounded-lg border p-4 ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-white'}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className={`text-sm font-semibold ${text}`}>{tr("手势与等待")}</div>
            <div className={`text-xs mt-1 ${muted}`}>{tr("在设备画面上点击会记录点击，拖拽会记录滑动；手动坐标只作为兜底。")}</div>
            {harmony && <p className="mt-1 text-xs text-amber-500">{tr('鸿蒙 UITest 不能保持曲线手势，请改用直线滑动步骤。')}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button disabled={recorderBusy} onClick={() => onRecord('delay', { durationMs: recorder.delayMs })} className="wb-btn">
              <Clock3 size={13} />{tr("追加等待步骤")}</button>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <NumberField label={tr("等待/断言超时(ms)")} value={recorder.timeoutMs} onChange={(value) => onChange({ timeoutMs: value })} isDark={isDark} />
          <NumberField label={tr("等待步骤(ms)")} value={recorder.delayMs} onChange={(value) => onChange({ delayMs: value })} isDark={isDark} />
        </div>
        {!simpleMode && (
          <details className={`mt-4 rounded-lg border ${isDark ? 'border-[#3E4145]' : 'border-slate-200'}`}>
            <summary className={`cursor-pointer px-3 py-2 text-xs ${muted}`}>{tr("高级手动坐标")}</summary>
            <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-5">
              <NumberField label={tr("起点X")} value={recorder.swipe.x} onChange={(value) => onChange({ swipe: { ...recorder.swipe, x: value, points: [] } })} isDark={isDark} />
              <NumberField label={tr("起点Y")} value={recorder.swipe.y} onChange={(value) => onChange({ swipe: { ...recorder.swipe, y: value, points: [] } })} isDark={isDark} />
              <NumberField label={tr("终点X")} value={recorder.swipe.endX} onChange={(value) => onChange({ swipe: { ...recorder.swipe, endX: value, points: [] } })} isDark={isDark} />
              <NumberField label={tr("终点Y")} value={recorder.swipe.endY} onChange={(value) => onChange({ swipe: { ...recorder.swipe, endY: value, points: [] } })} isDark={isDark} />
              <NumberField label={tr("滑动时长(ms)")} value={recorder.swipe.durationMs} onChange={(value) => onChange({ swipe: { ...recorder.swipe, durationMs: value, points: [] } })} isDark={isDark} />
              <button disabled={recorderBusy} onClick={() => onRecord('swipe', recorder.swipe)} className="wb-btn w-full lg:col-span-5">
                <Smartphone size={13} />{tr("按手动坐标滑动并记录")}</button>
              <NumberField label={tr("长按X")} value={recorder.longPress.x} onChange={(value) => onChange({ longPress: { ...recorder.longPress, x: value } })} isDark={isDark} />
              <NumberField label={tr("长按Y")} value={recorder.longPress.y} onChange={(value) => onChange({ longPress: { ...recorder.longPress, y: value } })} isDark={isDark} />
              {harmony ? <p className="text-xs text-amber-500">{tr('使用设备原生长按时长')}</p> : <NumberField label={tr("长按时长(ms)")} value={recorder.longPress.durationMs} onChange={(value) => onChange({ longPress: { ...recorder.longPress, durationMs: value } })} isDark={isDark} />}
              <button disabled={recorderBusy || recorder.longPress.x === '' || recorder.longPress.y === ''} onClick={() => onRecord('longPress', harmony ? { x: recorder.longPress.x, y: recorder.longPress.y, longPressMode: 'native', durationMs: null } : recorder.longPress)} className="wb-btn w-full lg:col-span-2">
                <Smartphone size={13} />{tr("按手动坐标长按并记录")}</button>
            </div>
          </details>
        )}
          </div>
        </div>
      </details>}
      {detachedPreview}
    </div>
  );
}

function RecorderPreviewSurface({ recorder, previewRef, gesture, selectedStep, busy = false, busyLabel = tr("正在读取设备画面..."), isDark = false, tapOnly = false, guideTarget, showNodeOverlays = true, className, style, onPointerDown, onPointerMove, onPointerUp, onPointerCancel }) {
  useLocale();
  const selectedPath = getSelectedRecorderPath(selectedStep, recorder);
  return (
    <div
      ref={previewRef}
      role="button"
      tabIndex={0}
      data-task-center-guide={guideTarget}
      aria-busy={busy}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      className={className}
      style={style}
      title={tapOnly ? tr("点击") : tr("点击记录点击动作，长按记录长按动作，拖拽记录滑动动作")}
    >
      <img
        src={recorder.screenshotDataUrl}
        alt={tr("设备画面")}
        draggable={false}
        className="h-full w-full object-contain"
      />
      <div className="pointer-events-none absolute inset-0">
        {showNodeOverlays && recorder.nodes.map(node => node.rect && (
          <div
            key={node.index}
            className={`absolute rounded-sm border ${String(recorder.selectedNodeIndex) === String(node.index) ? 'border-emerald-400 bg-emerald-400/15' : 'border-emerald-300/40 bg-emerald-300/5'}`}
            style={nodeOverlayStyle(node, recorder)}
          />
        ))}
        {!gesture && selectedPath.length > 0 && (
          <svg aria-hidden="true" className="absolute inset-0 h-full w-full" viewBox={`0 0 ${recorder.screenshotWidth} ${recorder.screenshotHeight}`}>
            {selectedPath.length > 1 && <polyline points={formatSvgPoints(selectedPath)} fill="none" stroke="#2dd4bf" strokeWidth="3" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />}
            {[selectedPath[0], ...(selectedPath.length > 1 ? [selectedPath.at(-1)] : [])].map(({ x, y }, index) => <circle key={index} cx={x} cy={y} r={Math.max(8, Math.min(recorder.screenshotWidth, recorder.screenshotHeight) / 100)} fill="#2dd4bf" stroke="#0f766e" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}
          </svg>
        )}
        {gesture && (
          <svg className="absolute inset-0 h-full w-full" viewBox={`0 0 ${recorder.screenshotWidth} ${recorder.screenshotHeight}`} preserveAspectRatio="none">
            <polyline points={formatSvgPoints(gesture.points || [gesture.start, gesture.current])} fill="none" stroke="#22c55e" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx={gesture.start.x} cy={gesture.start.y} r="10" fill="#22c55e" />
            <circle cx={gesture.current.x} cy={gesture.current.y} r="10" fill="#10b981" />
          </svg>
        )}
      </div>
      {busy && (
        <div className={`absolute inset-0 z-20 flex items-center justify-center ${isDark ? 'bg-black/55 text-[#E8EAED]' : 'bg-white/75 text-slate-700'} backdrop-blur-[1px]`}>
          <div className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm shadow-sm ${isDark ? 'border-[#3E4145] bg-[#202124]/95' : 'border-slate-200 bg-white/95'}`}>
            <Loader2 size={16} className="animate-spin text-emerald-500" />
            <span>{busyLabel}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function getDetachedPreviewStyle(recorder, viewportSize) {
  const width = Number(recorder.screenshotWidth) || 1;
  const height = Number(recorder.screenshotHeight) || 1;
  const viewportWidth = Math.max(1, Number(viewportSize?.width) || width);
  const viewportHeight = Math.max(1, Number(viewportSize?.height) || height);
  const fitScale = Math.min(viewportWidth / width, viewportHeight / height);
  const previewWidth = Math.max(1, Math.floor(width * fitScale));
  const previewHeight = Math.max(1, Math.floor(height * fitScale));
  return {
    width: `${previewWidth}px`,
    height: `${previewHeight}px`
  };
}

function clearRecorderPointer(pointerRef) {
  const active = pointerRef.current;
  pointerRef.current = null;
  if (active?.captureTarget?.hasPointerCapture?.(active.pointerId)) active.captureTarget.releasePointerCapture(active.pointerId);
}

function getPreviewDevicePoint(event, element, recorder, clamp = false) {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return recorderPreviewPoint(event, { left: rect.left + (element.clientLeft || 0), top: rect.top + (element.clientTop || 0),
    width: element.clientWidth || rect.width, height: element.clientHeight || rect.height },
  recorder.screenshotWidth, recorder.screenshotHeight, clamp);
}

function formatSvgPoints(points) {
  return (Array.isArray(points) ? points : [])
    .map(point => `${Math.round(point.x)},${Math.round(point.y)}`)
    .join(' ');
}

function getSelectedRecorderPath(step, { screenshotWidth, screenshotHeight }) {
  if(step?.gestureSource)step=mapGesture(step,{width:screenshotWidth,height:screenshotHeight});
  if (!step || !['tap', 'longPress', 'swipe'].includes(step.type)) return [];
  const stored = step.points || step.curvePoints || step.pathPoints;
  let points = step.type === 'swipe' ? decodeRecordedSwipePath(stored) : [];
  if (!points.length) {
    if (step.type === 'swipe' && stored?.length) return [];
    points = [{ x: step.x, y: step.y }];
    if (step.type === 'swipe') points.push({ x: step.endX, y: step.endY });
  }
  if (!points.every(p => p && p.x !== '' && p.x != null && p.y !== '' && p.y != null)) return [];
  const path = points.map(p => ({ x: Number(p.x), y: Number(p.y) }));
  return path.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 && p.x < screenshotWidth && p.y < screenshotHeight) ? path : [];
}

function formatGesturePointsInput(points) {
  if (Array.isArray(points)) return points.length > 0 ? JSON.stringify(points) : '';
  return String(points || '');
}

function findNodeAtPoint(nodes, point) {
  const candidates = (nodes || []).filter(node => {
    const rect = node.rect;
    return rect && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  });
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => rectArea(a.rect) - rectArea(b.rect))[0];
}

function rectArea(rect) {
  return Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
}

function nodeOverlayStyle(node, recorder) {
  const rect = node.rect || {};
  const width = recorder.screenshotWidth || 1;
  const height = recorder.screenshotHeight || 1;
  return {
    left: `${rect.left / width * 100}%`,
    top: `${rect.top / height * 100}%`,
    width: `${Math.max(0, rect.right - rect.left) / width * 100}%`,
    height: `${Math.max(0, rect.bottom - rect.top) / height * 100}%`
  };
}

function StepTypeDropdown({ value, isDark, onChange, platform = 'android' }) {
  useLocale();
  const rootRef = useRef(null);
  const menuRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState(null);
  const selectedIndex = Math.max(0, STEP_TYPES(platform).findIndex(type => type.value === value));
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const selected = STEP_TYPES(platform)[selectedIndex] || STEP_TYPES(platform)[0];
  const SelectedIcon = selected.icon;

  useEffect(() => {
    if (!open) return undefined;
    const updatePosition = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      const viewportWidth = window.innerWidth || 1024;
      const viewportHeight = window.innerHeight || 768;
      const gap = 8;
      const width = Math.min(320, Math.max(288, rect.width));
      const spaceBelow = viewportHeight - rect.bottom - gap;
      const spaceAbove = rect.top - gap;
      const openUp = spaceBelow < 240 && spaceAbove > spaceBelow;
      const availableHeight = openUp ? spaceAbove - gap : spaceBelow - gap;
      const maxHeight = Math.max(180, Math.min(320, availableHeight));
      const top = openUp
        ? Math.max(gap, rect.top - maxHeight - gap)
        : Math.min(viewportHeight - maxHeight - gap, rect.bottom + gap);
      const left = Math.min(viewportWidth - width - gap, Math.max(gap, rect.right - width));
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
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex(prev => (prev + 1) % STEP_TYPES(platform).length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex(prev => (prev - 1 + STEP_TYPES(platform).length) % STEP_TYPES(platform).length);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const next = STEP_TYPES(platform)[activeIndex] || STEP_TYPES(platform)[0];
        onChange(next.value);
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [activeIndex, onChange, open, platform]);

  useEffect(() => {
    setActiveIndex(selectedIndex);
  }, [selectedIndex]);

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
      {STEP_TYPES(platform).map((type, index) => {
        const Icon = type.icon;
        const selectedOption = type.value === value;
        const active = index === activeIndex;
        return (
          <button
            key={type.value}
            type="button"
            role="option"
            aria-selected={selectedOption}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => {
              onChange(type.value);
              setOpen(false);
            }}
            data-active={active}
          >
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[var(--control-tint)] text-[var(--control-accent)]">
              <Icon size={15} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{type.label}</span>
              <span className="mt-0.5 block text-xs text-[var(--control-muted)]">{type.description}</span>
            </span>
            {selectedOption && <Check size={15} className="shrink-0" />}
          </button>
        );
      })}
    </div>,
    document.body
  ) : null;

  return (
    <div ref={rootRef} className="relative w-44 max-w-full">
      <button
        type="button"
        onClick={() => setOpen(prev => !prev)}
        className="wb-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2 min-w-0">
          <SelectedIcon size={15} className="text-emerald-400 shrink-0" />
          <span className="truncate">{selected.label}</span>
        </span>
        <ChevronDown size={15} className="transition-transform" />
      </button>
      {menu}
    </div>
  );
}

function StepEditor({ step, index, theme, isDark, onChange, onRemove, onMoveUp, onMoveDown, platform = 'android', mode }) {
  useLocale();
  const t = theme;
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const selectedType = STEP_TYPES(platform).find(type => type.value === step.type) || STEP_TYPES(platform)[0];
  const Icon = selectedType.icon;
  const unlimitedScriptTimeout = hasUnlimitedExternalScriptTimeout(step);

  return (
    <div className={`rounded-lg border p-4 ${isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-white border-slate-200'}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
          <Icon size={16} />
        </div>
        <div className="min-w-0 flex-[1_1_15rem]">
          <input
            value={step.label}
            onChange={(e) => onChange({ label: e.target.value })}
            className="wb-field w-full font-medium"
            placeholder={tr("步骤名称")}
          />
          <div className={`text-xs mt-0.5 ${muted}`}>{tr("步骤 {0}", { 0: index + 1 })}</div>
        </div>
        <StepTypeDropdown
          platform={platform}
          value={step.type}
          isDark={isDark}
          onChange={(value) => onChange({ ...createStep(value, platform), id: step.id, label: getTypeLabel(value, platform) })}
        />
        <button type="button" onClick={() => onChange({ critical: step.critical !== true })} aria-pressed={step.critical === true} className="wb-btn">{tr('验收点')}</button>
        <button onClick={onMoveUp} className={`px-2 py-2 rounded-lg border text-xs ${t.button.secondary}`}>{tr("上移")}</button>
        <button onClick={onMoveDown} className={`px-2 py-2 rounded-lg border text-xs ${t.button.secondary}`}>{tr("下移")}</button>
        <button onClick={onRemove} className="wb-btn wb-icon-btn wb-danger" title={tr("删除步骤")}>
          <Trash2 size={14} />
        </button>
      </div>

      <div className="mt-4 grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))]">
        {renderStepFields(step, onChange, isDark, platform, mode, theme)}
        {unlimitedScriptTimeout ? (
          <div>
            <FieldLabel label={tr("执行超时")} isDark={isDark} />
            <div className={`w-full rounded-lg border px-3 py-2 text-sm ${isDark ? 'border-[#5F6368] bg-[#2D2F33] text-[#E8EAED]' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>{tr("不限制（可手动取消）")}</div>
          </div>
        ) : !['rs232Query','ipControlQuery'].includes(step.type) && <NumberField label={tr("超时(ms)")} value={step.timeoutMs} onChange={(value) => onChange({ timeoutMs: value })} isDark={isDark} />}
      </div>
    </div>
  );
}

function hasUnlimitedExternalScriptTimeout(step) {
  if (step?.type !== 'externalScript') return false;
  const extension = String(step.scriptPath || '').trim().match(/\.([^.\\/]+)$/)?.[1]?.toLowerCase() || '';
  return extension === 'py' || extension === 'sh';
}

function renderStepFields(step, onChange, isDark, platform = 'android', mode, theme) {
  if (step.type === 'rs232Query') return <TaskRs232QueryFields step={step} onChange={onChange} isDark={isDark} mode={mode} theme={theme} />;
  if (step.type === 'ipControlQuery') return <TaskIpQueryFields step={step} onChange={onChange} isDark={isDark} theme={theme} />;
  const harmony = platform === 'harmony';
  if (step.type === 'shell') {
    return (
      <label className="lg:col-span-2 block">
        <FieldLabel label={tr("Shell 命令")} isDark={isDark} />
        <textarea
          value={step.command}
          onChange={(e) => onChange({ command: e.target.value })}
          rows={3}
          placeholder={harmony ? 'param get const.product.model' : tr("例如：dumpsys window | grep mCurrentFocus")}
          className="wb-field w-full font-mono"
        />
      </label>
    );
  }
  if (step.type === 'installApk') {
    return <TextField label={harmony ? tr('HAP/HSP 路径') : tr("APK 路径")} value={step.localPath} onChange={(value) => onChange({ localPath: value })} placeholder={harmony ? 'C:\\path\\app.hap' : 'C:\\path\\app.apk'} isDark={isDark} />;
  }
  if (step.type === 'launchApp') return <TextField label={tr('Bundle 名称')} value={step.packageName || ''} onChange={value => onChange({ packageName: value })} placeholder="com.example.app" isDark={isDark} />;
  if (step.type === 'pushFile') {
    return (
      <>
        <TextField label={tr("本地文件")} value={step.localPath} onChange={(value) => onChange({ localPath: value })} placeholder="C:\\path\\file.txt" isDark={isDark} />
        <TextField label={tr("设备路径")} value={step.remotePath} onChange={(value) => onChange({ remotePath: value })} placeholder={harmony ? '/data/local/tmp/' : '/sdcard/'} isDark={isDark} />
      </>
    );
  }
  if (step.type === 'screenshot') {
    return <TextField label={tr("保存路径（可选）")} value={step.localPath} onChange={(value) => onChange({ localPath: value })} placeholder={tr("留空则保存到任务产物目录")} isDark={isDark} />;
  }
  if (step.type === 'imageCompare') {
    return (
      <>
        <TextField label={tr("基准图路径")} value={step.baselinePath} onChange={(value) => onChange({ baselinePath: value })} placeholder="C:\\path\\baseline.png" isDark={isDark} />
        <NumberField label={tr("相似度阈值(%)")} value={step.threshold} onChange={(value) => onChange({ threshold: value })} isDark={isDark} />
      </>
    );
  }
  if (step.type === 'tap' || step.type === 'longPress') {
    return (
      <>
        <TextField label={tr("文本选择器")} value={step.text} onChange={(value) => onChange({ text: value })} placeholder={tr("例如：登录")} isDark={isDark} />
        <TextField label="resource-id" value={step.resourceId} onChange={(value) => onChange({ resourceId: value })} placeholder="com.example:id/login" isDark={isDark} />
        <TextField label="content-desc" value={step.contentDesc} onChange={(value) => onChange({ contentDesc: value })} placeholder={tr("例如：登录按钮")} isDark={isDark} />
        <TextField label="className" value={step.className} onChange={(value) => onChange({ className: value })} placeholder="android.widget.TextView" isDark={isDark} />
        <TextField label={tr("XPath-like 路径")} value={step.xpath} onChange={(value) => onChange({ xpath: value })} placeholder={tr("录制后自动生成，可手动调整")} isDark={isDark} />
        <NumberField label={tr("X坐标（可选）")} value={step.x ?? ''} onChange={(value) => onChange({ x: value })} isDark={isDark} />
        <NumberField label={tr("Y坐标（可选）")} value={step.y ?? ''} onChange={(value) => onChange({ y: value })} isDark={isDark} />
        {step.type === 'longPress' && (harmony ? <div className="text-xs text-amber-500">{tr('UITest 使用设备原生长按时长，不支持自定义毫秒。')}{(step.longPressMode !== 'native' || step.durationMs != null) && <button type="button" onClick={() => onChange({ longPressMode: 'native', durationMs: null })} className="mt-2 block underline">{tr('改用设备原生长按')}</button>}</div> : <NumberField label={tr("长按时长(ms)")} value={step.durationMs} onChange={(value) => onChange({ durationMs: value })} isDark={isDark} />)}
      </>
    );
  }
  if (step.type === 'swipe') {
    return (
      <>
        <NumberField label={tr("起点X")} value={step.x ?? ''} onChange={(value) => onChange({ x: value })} isDark={isDark} />
        <NumberField label={tr("起点Y")} value={step.y ?? ''} onChange={(value) => onChange({ y: value })} isDark={isDark} />
        <NumberField label={tr("终点X")} value={step.endX ?? ''} onChange={(value) => onChange({ endX: value })} isDark={isDark} />
        <NumberField label={tr("终点Y")} value={step.endY ?? ''} onChange={(value) => onChange({ endY: value })} isDark={isDark} />
        <NumberField label={tr("滑动时长(ms)")} value={step.durationMs} onChange={(value) => onChange({ durationMs: value })} isDark={isDark} />
        {harmony && <p className="text-xs text-amber-500">{tr('鸿蒙直线滑动会按距离与时长换算速度；超出 UITest 范围或曲线路径将拒绝执行。')}</p>}
        <TextAreaField label={tr("曲线路径点(JSON，可选)")} value={formatGesturePointsInput(step.points)} onChange={(value) => onChange({ points: value })} placeholder={tr("例如：[{\"x\":100,\"y\":200},{\"x\":180,\"y\":260},{\"x\":260,\"y\":220}]")} isDark={isDark} />
      </>
    );
  }
  if (step.type === 'input') {
    if (harmony) return <><TextField label={tr('输入文本')} value={step.text} onChange={value => onChange({ text: value })} isDark={isDark} /><NumberField label={tr('X坐标（可选）')} value={step.x ?? ''} onChange={value => onChange({ x: value })} isDark={isDark} /><NumberField label={tr('Y坐标（可选）')} value={step.y ?? ''} onChange={value => onChange({ y: value })} isDark={isDark} /><p className="text-xs text-amber-500">{tr('未指定控件或坐标时，当前焦点输入需 API 18 及以上。')}</p></>;
    return <TextField label={tr("输入文本")} value={step.text} onChange={(value) => onChange({ text: value })} placeholder={tr("输入到当前焦点")} isDark={isDark} />;
  }
  if (step.type === 'keyevent') {
    return <TextField label="KeyCode" value={step.keyCode} onChange={(value) => onChange({ keyCode: value })} placeholder={harmony ? 'Home / Back / Power / native:2072' : tr("例如：66 表示 Enter")} isDark={isDark} />;
  }
  if (step.type === 'waitText' || step.type === 'assertText') {
    return (
      <>
        <fieldset className="col-span-full min-w-0 rounded-lg border border-current/15 px-3 pb-3">
          <legend className="px-1 text-xs font-medium">{tr('控件定位（至少填写一项）')}</legend>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <TextField label={tr("文本")} value={step.text} onChange={(value) => onChange({ text: value })} placeholder={tr("需要等待或断言的文本")} isDark={isDark} />
            <TextField label={tr("包含文本")} value={step.textContains} onChange={(value) => onChange({ textContains: value })} placeholder={tr("只要求控件文本包含该内容")} isDark={isDark} />
            <TextField label="resource-id" value={step.resourceId} onChange={(value) => onChange({ resourceId: value })} placeholder="com.example:id/login" isDark={isDark} />
            <TextField label="content-desc" value={step.contentDesc} onChange={(value) => onChange({ contentDesc: value })} placeholder={tr("例如：登录按钮")} isDark={isDark} />
            <TextField label="className" value={step.className} onChange={(value) => onChange({ className: value })} placeholder="android.widget.TextView" isDark={isDark} />
            <TextField label={tr("XPath-like 路径")} value={step.xpath} onChange={(value) => onChange({ xpath: value })} placeholder={tr("录制后自动生成，可手动调整")} isDark={isDark} />
          </div>
        </fieldset>
        {step.type === 'waitText' && <NumberField label={tr("轮询间隔(ms)")} value={step.intervalMs} onChange={(value) => onChange({ intervalMs: value })} isDark={isDark} />}
      </>
    );
  }
  if (step.type === 'externalScript') {
    return (
      <>
        <TextField label={tr("适配器")} value={step.adapter} onChange={(value) => onChange({ adapter: value })} placeholder="custom / maestro / appium / uiautomator2" isDark={isDark} />
        <TextField label={tr("脚本路径")} value={step.scriptPath} onChange={(value) => onChange({ scriptPath: value })} placeholder={tr("C:\\\\path\\\\script.py 或 .yaml")} isDark={isDark} />
        <TextField label={tr("命令（可选）")} value={step.command} onChange={(value) => onChange({ command: value })} placeholder={tr("留空时按脚本后缀或适配器推断")} isDark={isDark} />
        <TextField label={tr("参数")} value={step.args} onChange={(value) => onChange({ args: value })} placeholder={harmony ? '{hdc} {targetKey} {artifactDir} {scriptPath}' : '{deviceId} {artifactDir} {scriptPath} {adb}'} isDark={isDark} />
        <TextField label={tr("工作目录（可选）")} value={step.workingDir} onChange={(value) => onChange({ workingDir: value })} placeholder={tr("留空默认脚本所在目录")} isDark={isDark} />
      </>
    );
  }
  if (step.type === 'inspection') {
    return (
      <>
        <label className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm ${isDark ? 'border-[#5F6368] bg-[#2D2F33]' : 'border-slate-200 bg-white'}`}>
          <span className={isDark ? 'text-[#E8EAED]' : 'text-slate-700'}>{tr("包含 bugreport")}</span>
          <input
            type="checkbox"
            checked={step.includeBugreport === true}
            onChange={(e) => onChange({ includeBugreport: e.target.checked })}
            className="h-4 w-4 accent-emerald-500"
          />
        </label>
        <label className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm ${isDark ? 'border-[#5F6368] bg-[#2D2F33]' : 'border-slate-200 bg-white'}`}>
          <span className={isDark ? 'text-[#E8EAED]' : 'text-slate-700'}>{tr("包含 AI 总结")}</span>
          <input
            type="checkbox"
            checked={step.includeAiSummary !== false}
            onChange={(e) => onChange({ includeAiSummary: e.target.checked })}
            className="h-4 w-4 accent-emerald-500"
          />
        </label>
      </>
    );
  }
  if (step.type === 'waitLog') {
    return (
      <>
        <fieldset className="col-span-full min-w-0 rounded-lg border border-current/15 px-3 pb-3">
          <legend className="px-1 text-xs font-medium">{tr('匹配条件（至少填写一项）')}</legend>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <TextField label={tr("关键词")} value={step.keyword} onChange={(value) => onChange({ keyword: value })} placeholder={tr("等待出现的日志关键词")} isDark={isDark} />
            <TextField label={tr("正则")} value={step.regex} onChange={(value) => onChange({ regex: value })} placeholder={tr("优先使用正则匹配")} isDark={isDark} />
          </div>
        </fieldset>
        <NumberField label={tr("轮询间隔(ms)")} value={step.intervalMs} onChange={(value) => onChange({ intervalMs: value })} isDark={isDark} />
      </>
    );
  }
  if (step.type === 'delay') {
    return <NumberField label={tr("等待时长(ms)")} value={step.durationMs} onChange={(value) => onChange({ durationMs: value })} isDark={isDark} />;
  }
  return (
    <div className={`text-sm ${isDark ? 'text-[#9AA0A6]' : 'text-slate-500'}`}>{tr("该步骤无需额外参数。")}</div>
  );
}

function TaskList({ title, tasks, empty, theme, onCancel, onClear, onCompare, onOpenTask, filter }) {
  useLocale();
  const isDark = isDarkTheme(theme);
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  return (
    <div className={`rounded-xl border shadow-sm overflow-hidden ${isDark ? 'bg-slate-800/80 border-[#3E4145]' : 'bg-white border-slate-200'}`}>
      <div className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 ${isDark ? 'border-[#3E4145]' : 'border-slate-100'}`}>
        <div className={`font-semibold ${text}`}>{title}</div>
        <div className="flex flex-wrap items-center gap-3">
          {filter}
          {onCompare && <button type="button" onClick={onCompare} className="text-xs text-emerald-500 hover:underline">{tr("比较两次运行")}</button>}
          {onClear && <button onClick={onClear} className="text-xs text-red-400 hover:underline">{tr("清空")}</button>}
        </div>
      </div>
      <div className="max-h-[440px] overflow-y-auto p-3 space-y-3">
        {tasks.length === 0 ? (
          <div className={`py-10 text-center text-sm ${muted}`}>{empty}</div>
        ) : tasks.map(task => (
          <TaskCard key={task.id} task={task} theme={theme} onCancel={onCancel} onOpenTask={onOpenTask} />
        ))}
      </div>
    </div>
  );
}

function TaskCard({ task, theme, onCancel, onOpenTask }) {
  useLocale();
  const isDark = isDarkTheme(theme);
  const muted = isDark ? 'text-[#9AA0A6]' : 'text-slate-500';
  const text = isDark ? 'text-[#E8EAED]' : 'text-slate-800';
  const timed = task.mode === 'stress' && task.stressDurationMs > 0;
  const timeOnly = task.mode === 'stress' && !task.totalSteps;
  const progress = task.totalSteps ? Math.min(100, Math.round(((task.completedSteps + task.failedSteps + (task.unverifiedSteps || 0) + (task.cancelledSteps || 0)) / task.totalSteps) * 100)) : 0;
  const running = task.status === 'running' || task.status === 'queued';
  return (
    <div className={`rounded-lg border p-3 ${isDark ? 'bg-[#202124] border-[#3E4145]' : 'bg-slate-50 border-slate-200'}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <button type="button" onClick={() => onOpenTask(task)} className={`max-w-full truncate text-left font-medium hover:text-emerald-500 ${text}`}>{task.scriptName}</button>
          <div className={`text-xs mt-1 ${muted}`}>{formatTime(task.startedAt || task.createdAt)} · {task.deviceRuns?.length || 0}{tr(" 台设备")}</div>
        </div>
        <StatusPill status={task.interrupted ? 'interrupted' : outcomeStatus(task)} />
      </div>
      {timed && <TaskStressProgress task={task} />}
      {running && !timed && !timeOnly && <progress className="wb-meter mt-3" aria-label={task.scriptName}
        value={task.totalSteps ? progress : undefined} max={100}/>}
      <div className={`mt-2 text-xs ${muted}`}>{taskOutcomeLabel(task)}{running && !timeOnly && <>{tr("，总计 ")}{task.totalSteps || 0}</>}</div>
      {task.error && <p className="mt-2 text-xs text-red-500 break-words">{tr(task.error)}</p>}
      <button type="button" onClick={() => onOpenTask?.(task)} className="mt-2 text-xs text-emerald-500 hover:underline">{tr("查看设备、步骤与日志")}</button>
      {!timed && task.mode === 'stress' && task.stressSummary && (
        <div className={`mt-2 text-xs ${task.stressSummary.passed ? 'text-emerald-400' : 'text-red-400'}`}>{tr("压测轮次 ")}{task.stressSummary.successRounds || 0}/{task.stressSummary.totalRounds || 0}{tr("，成功率 ")}{task.stressSummary.successRate || 0}%
        </div>
      )}
      {running && onCancel && (
        <button onClick={() => onCancel(task.id)} className="mt-3 w-full px-3 py-2 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 flex items-center justify-center gap-2">
          <Square size={13} />{tr("取消任务")}</button>
      )}
    </div>
  );
}

function StatusPill({ status, compact }) {
  useLocale();
  const map = {
    queued: [tr("等待中"), 'bg-slate-500/10 text-slate-400 border-slate-500/20', Clock3],
    unverified: [tr('未验证'), 'bg-amber-500/10 text-amber-500 border-amber-500/20', Clock3],
    running: [tr("执行中"), 'bg-blue-500/10 text-blue-400 border-blue-500/20', Loader2],
    success: [tr("成功"), 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20', CheckCircle2],
    failed: [tr("失败"), 'bg-red-500/10 text-red-400 border-red-500/20', AlertCircle],
    interrupted: [tr('已中断'), 'bg-amber-500/10 text-amber-400 border-amber-500/20', AlertCircle],
    cancelled: [tr("已取消"), 'bg-amber-500/10 text-amber-400 border-amber-500/20', AlertCircle]
  };
  const [label, cls, Icon] = map[status] || map.queued;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border ${compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-xs'} ${cls}`}>
      <Icon size={compact ? 10 : 12} className={status === 'running' ? 'animate-spin' : ''} />
      {label}
    </span>
  );
}

function TextField({ label, value, onChange, placeholder, isDark }) {
  useLocale();
  return (
    <label className="block">
      <FieldLabel label={label} isDark={isDark} />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="wb-field w-full" />
    </label>
  );
}

function TextAreaField({ label, value, onChange, placeholder, isDark }) {
  useLocale();
  return (
    <label className="block lg:col-span-2">
      <FieldLabel label={label} isDark={isDark} />
      <textarea value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={3} className="wb-field w-full font-mono" />
    </label>
  );
}

function NumberField({ label, value, onChange, isDark }) {
  useLocale();
  return (
    <label className="block">
      <FieldLabel label={label} isDark={isDark} />
      <input type="number" value={value} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} className="wb-field w-full" />
    </label>
  );
}

function FieldLabel({ label, isDark }) {
  useLocale();
  return <span className={`block text-xs font-medium mb-1 ${isDark ? 'text-[#9AA0A6]' : 'text-slate-500'}`}>{label}</span>;
}

function createTemplateScript(templateId, platform = 'android') {
  if (templateId === 'rs232-stress') return {
    ...createEmptyScript(platform), name: tr('RS232 协议压测'), mode: 'stress', continueOnError: false,
    loop: { count: 10, durationMs: 0, intervalMs: 1000, continueOnError: false },
    steps: [createStep('rs232Query', platform)],
  };
  if (platform === 'harmony') return createHarmonyTaskTemplate(templateId, createEmptyScript(platform), type => createStep(type, platform));
  const script = {
    ...createEmptyScript(),
    id: `script-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    mode: 'stress',
    continueOnError: true,
    loop: { count: 10, durationMs: 0, intervalMs: 1000, continueOnError: true },
    acceptance: { minSuccessRate: 95, failOnCrash: true, failOnAnr: true, thresholds: { cpu: '', memory: '', batteryTemp: '', dataUsed: '' } },
    report: { includeAiSummary: false, includePerformance: true }
  };

  if (templateId === 'launch') {
    return {
      ...script,
      name: tr("启动应用稳定性压测"),
      description: tr("循环启动应用，采集截图和性能快照，用于验证启动稳定性。"),
      steps: [
        { ...createStep('shell'), label: tr("启动应用"), command: `monkey -p ${TASK_PACKAGE_PLACEHOLDER} 1`, timeoutMs: 15000, critical: true },
        { ...createStep('delay'), label: tr("等待应用稳定"), durationMs: 2000, timeoutMs: 5000 },
        { ...createStep('screenshot'), label: tr("保存启动截图"), timeoutMs: 30000 },
        { ...createStep('perfSnapshot'), label: tr("采集性能快照"), timeoutMs: 30000 }
      ]
    };
  }

  if (templateId === 'compare') {
    return {
      ...script,
      name: tr("截图比对验收"),
      description: tr("采集当前画面并和基准图比对，用于验证页面显示是否稳定。"),
      steps: [
        { ...createStep('screenshot'), label: tr("保存当前截图"), timeoutMs: 30000 },
        { ...createStep('imageCompare'), label: tr("截图比对验收"), baselinePath: '', threshold: 98, timeoutMs: 30000, critical: true }
      ]
    };
  }

  if (templateId === 'install-launch') {
    return {
      ...script,
      name: tr("安装后启动验证"),
      description: tr("安装 APK 后启动应用，自动采集首屏截图和性能快照。"),
      loop: { ...script.loop, count: 1, intervalMs: 1000 },
      acceptance: { ...script.acceptance, minSuccessRate: 100 },
      steps: [
        { ...createStep('installApk'), label: tr("安装 APK"), localPath: '', timeoutMs: 120000, critical: true },
        { ...createStep('shell'), label: tr("启动应用"), command: `monkey -p ${TASK_PACKAGE_PLACEHOLDER} 1`, timeoutMs: 15000, critical: true },
        { ...createStep('delay'), label: tr("等待首屏稳定"), durationMs: 2500, timeoutMs: 5000 },
        { ...createStep('screenshot'), label: tr("保存首屏截图"), timeoutMs: 30000 },
        { ...createStep('perfSnapshot'), label: tr("采集启动后性能"), timeoutMs: 30000 }
      ]
    };
  }

  if (templateId === 'crash-capture') {
    return {
      ...script,
      name: tr("崩溃复现采集"),
      description: tr("启动应用，等待本轮崩溃或 ANR 日志，并生成基础巡检摘要。"),
      loop: { ...script.loop, count: 1, intervalMs: 1000 },
      acceptance: { ...script.acceptance, minSuccessRate: 100, failOnCrash: true, failOnAnr: true },
      steps: [
        { ...createStep('shell'), label: tr("启动应用"), command: `monkey -p ${TASK_PACKAGE_PLACEHOLDER} 1`, timeoutMs: 15000, critical: true },
        { ...createStep('delay'), label: tr("等待复现场景"), durationMs: 3000, timeoutMs: 5000 },
        { ...createStep('waitLog'), label: tr("等待崩溃或 ANR 日志"), regex: 'FATAL EXCEPTION|ANR in|Application Not Responding', intervalMs: 2000, timeoutMs: 60000, critical: true },
        { ...createStep('screenshot'), label: tr("保存现场截图"), timeoutMs: 30000 },
        { ...createStep('inspection'), label: tr("生成基础巡检摘要"), includeBugreport: false, includeAiSummary: false, timeoutMs: 120000 }
      ]
    };
  }

  if (templateId === 'smoke') {
    return {
      ...script,
      name: tr("基础冒烟检查"),
      description: tr("快速读取设备基础状态，返回桌面后采集截图、性能快照和巡检摘要。"),
      loop: { ...script.loop, count: 1, intervalMs: 1000 },
      acceptance: { ...script.acceptance, minSuccessRate: 100 },
      steps: [
        { ...createStep('shell'), label: tr("读取设备型号"), command: 'getprop ro.product.model', timeoutMs: 10000, critical: true },
        { ...createStep('shell'), label: tr("读取系统版本"), command: 'getprop ro.build.version.release', timeoutMs: 10000 },
        { ...createStep('shell'), label: tr("返回桌面"), command: 'input keyevent HOME', timeoutMs: 10000 },
        { ...createStep('delay'), label: tr("等待桌面稳定"), durationMs: 1500, timeoutMs: 5000 },
        { ...createStep('screenshot'), label: tr("保存桌面截图"), timeoutMs: 30000 },
        { ...createStep('perfSnapshot'), label: tr("采集基础性能"), timeoutMs: 30000 },
        { ...createStep('inspection'), label: tr("生成基础巡检摘要"), includeBugreport: false, includeAiSummary: false, timeoutMs: 120000 }
      ]
    };
  }

  if (templateId === 'performance-watch') {
    return {
      ...script,
      name: tr("性能观察模板"),
      description: tr("循环启动目标应用并采集性能快照和截图，用于观察长时间使用后的资源变化。"),
      loop: { ...script.loop, count: 20, intervalMs: 3000, continueOnError: true },
      acceptance: {
        ...script.acceptance,
        minSuccessRate: 95,
        thresholds: { cpu: 85, memory: '', batteryTemp: 50, dataUsed: '' }
      },
      steps: [
        { ...createStep('shell'), label: tr("启动应用"), command: `monkey -p ${TASK_PACKAGE_PLACEHOLDER} 1`, timeoutMs: 15000, critical: true },
        { ...createStep('delay'), label: tr("等待应用稳定"), durationMs: 3000, timeoutMs: 5000 },
        { ...createStep('perfSnapshot'), label: tr("采集性能快照"), timeoutMs: 30000 },
        { ...createStep('screenshot'), label: tr("保存观察截图"), timeoutMs: 30000 }
      ]
    };
  }

  return {
    ...script,
    name: tr("录制操作流程"),
    description: tr("读取设备界面后点击或拖拽录制，自动生成可回放步骤。"),
    mode: 'replay',
    continueOnError: false,
    loop: { count: 1, durationMs: 0, intervalMs: 0, continueOnError: false },
    acceptance: { minSuccessRate: 0, failOnCrash: false, failOnAnr: false, thresholds: {} },
    report: { includeAiSummary: false, includePerformance: false },
    steps: []
  };
}

function getStepSummary(step) {
  const target = getStepTargetText(step);
  if (step.type === 'ipControlQuery') return {title:step.label || tr('IP Control 只读查询'), detail:step.ipCommandId || tr('请选择内置的 IP Control 只读查询。'), icon:Terminal};
  if (step.type === 'shell') return { title: step.label || tr("执行命令"), detail: step.command || tr("未填写命令"), icon: Terminal };
  if (step.type === 'installApk') return { title: step.label || tr("安装 APK"), detail: step.localPath || tr("未选择 APK"), icon: Package };
  if (step.type === 'pushFile') return { title: step.label || tr("推送文件"), detail: `${step.localPath || tr("本地文件")} -> ${step.remotePath || '/sdcard/'}`, icon: Upload };
  if (step.type === 'screenshot') return { title: step.label || tr("保存截图"), detail: step.localPath || tr("保存到任务产物目录"), icon: Camera };
  if (step.type === 'imageCompare') return { title: step.label || tr("截图比对"), detail: tr("{0}，阈值 {1}%", { 0: step.baselinePath || tr("未设置基准图"), 1: step.threshold || 98 }), icon: Camera };
  if (step.type === 'perfSnapshot') return { title: step.label || tr("采集性能快照"), detail: tr("记录 CPU、内存、温度和存储空间"), icon: Gauge };
  if (step.type === 'tap') return { title: step.label || tr("点击 {0}", { 0: target }), detail: target, icon: Smartphone };
  if (step.type === 'longPress') return { title: step.label || tr("长按 {0}", { 0: target }), detail: step.longPressMode === 'native' ? tr('使用设备原生长按时长') : `${target}，${step.durationMs || 800}ms`, icon: Smartphone };
  if (step.type === 'launchApp') return { title: step.label || tr('启动鸿蒙应用'), detail: step.packageName || tr('请填写 Bundle 名称'), icon: Package };
  if (step.type === 'swipe') return { title: step.label || tr("滑动屏幕"), detail: getSwipeSummary(step), icon: Smartphone };
  if (step.type === 'input') return { title: step.label || tr("输入文本"), detail: step.text || tr("未填写输入文本"), icon: Terminal };
  if (step.type === 'keyevent') return { title: step.label || tr("发送按键"), detail: `KeyCode ${step.keyCode || '-'}`, icon: Terminal };
  if (step.type === 'waitText') return { title: step.label || tr("等待 {0}", { 0: target }), detail: tr("最长等待 {0}ms", { 0: step.timeoutMs || 30000 }), icon: Clock3 };
  if (step.type === 'assertText') return { title: step.label || tr("断言 {0}", { 0: target }), detail: tr("校验界面存在 {0}", { 0: target }), icon: CheckCircle2 };
  if (step.type === 'inspection') return { title: step.label || tr("生成巡检摘要"), detail: step.includeBugreport ? tr("包含 bugreport") : tr("基础巡检报告"), icon: ClipboardList };
  if (step.type === 'waitLog') return { title: step.label || tr("等待日志命中"), detail: step.regex || step.keyword || tr("未填写关键词"), icon: Search };
  if (step.type === 'externalScript') return { title: step.label || tr("执行外部脚本"), detail: step.scriptPath || step.command || tr("未选择脚本"), icon: Terminal };
  if (step.type === 'delay') return { title: step.label || tr("等待"), detail: `${step.durationMs || 1000}ms`, icon: Clock3 };
  return { title: step.label || tr("高级步骤"), detail: getTypeLabel(step.type), icon: Terminal };
}

function getStepTargetText(step) {
  if (step.text) return step.text;
  if (step.textContains) return step.textContains;
  if (step.contentDesc) return step.contentDesc;
  if (step.resourceId) return step.resourceId;
  if (step.className) return step.className;
  if (step.xpath) return step.xpath;
  if (step.x !== '' && step.y !== '' && step.x != null && step.y != null) return tr("坐标 {0}, {1}", { 0: step.x, 1: step.y });
  return tr("目标控件");
}

function getSwipeSummary(step) {
  const hasStart = step.x !== '' && step.y !== '' && step.x != null && step.y != null;
  const hasEnd = step.endX !== '' && step.endY !== '' && step.endX != null && step.endY != null;
  if (!hasStart || !hasEnd) return tr("未设置滑动坐标");
  const curve = Array.isArray(step.points) && step.points.length > 2;
  return `${curve ? tr("曲线") : tr("直线")} ${step.x},${step.y} -> ${step.endX},${step.endY}`;
}

function createEmptyScript(platform = 'android') {
  return {
    id: `script-${Date.now()}`,
    name: tr("新复现脚本"),
    description: '',
    ...(platform === 'harmony' ? { targetPlatform: 'harmony' } : {}),
    mode: 'replay',
    continueOnError: true,
    loop: { count: 1, durationMs: 0, intervalMs: 1000, continueOnError: true },
    acceptance: { minSuccessRate: 100, failOnCrash: true, failOnAnr: true, thresholds: { cpu: '', memory: '', batteryTemp: '', dataUsed: '' } },
    report: { includeAiSummary: false, includePerformance: false },
    steps: [createStep('shell', platform)]
  };
}

function createRecorderState() {
  return {
    deviceId: '',
    nodes: [],
    selectedNodeIndex: '',
    loading: false,
    recording: false,
    backgroundLoading: false,
    error: '',
    screenshotDataUrl: '',
    screenshotWidth: 0,
    screenshotHeight: 0,
    inputText: '',
    keyCode: '66',
    timeoutMs: 10000,
    delayMs: 1000,
    swipe: {
      x: '',
      y: '',
      endX: '',
      endY: '',
      durationMs: 300,
      points: []
    },
    longPress: {
      x: '',
      y: '',
      durationMs: 800
    }
  };
}

function createStep(type, platform = 'android') {
  return {
    id: `step-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    type,
    label: getTypeLabel(type, platform),
    ...(type === 'rs232Query' ? { rs232CommandId: '' } : {}),
    ...(type === 'ipControlQuery' ? { ipCommandId: '' } : {}),
    command: type === 'shell' ? (platform === 'harmony' ? 'param get const.product.model' : 'getprop ro.product.model') : '',
    localPath: '',
    remotePath: type === 'pushFile' ? (platform === 'harmony' ? '/data/local/tmp/' : '/sdcard/') : '',
    keyword: '',
    regex: '',
    text: '',
    textContains: '',
    resourceId: '',
    contentDesc: '',
    className: '',
    xpath: '',
    selector: {},
    x: '',
    y: '',
    endX: '',
    endY: '',
    points: [],
    keyCode: '',
    baselinePath: '',
    threshold: 98,
    adapter: type === 'externalScript' ? 'custom' : '',
    scriptPath: '',
    args: '',
    workingDir: '',
    critical: false,
    outputBaseDir: '',
    includeBugreport: false,
    includeAiSummary: true,
    timeoutMs: type === 'waitLog' ? 60000 : 30000,
    intervalMs: 2000,
    ...(type === 'longPress' && platform === 'harmony' ? { longPressMode: 'native' } : {}),
    durationMs: type === 'longPress' ? (platform === 'harmony' ? null : 800) : 1000,
    continueOnError: false
  };
}

function getTypeLabel(type, platform = 'android') {
  return STEP_TYPES(platform).find(item => item.value === type)?.label || tr("执行步骤");
}

function cloneScript(script) {
  return JSON.parse(JSON.stringify(script || createEmptyScript()));
}

function formatTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString(getLocale());
}

export default TaskCenter;
