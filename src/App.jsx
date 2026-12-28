import ProgressCard from './components/ProgressCard.jsx';
import { useCallback, useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { RefreshCw, Smartphone, Settings, Camera, RotateCcw, Wifi, Loader2, FolderOpen, Download, Folder, Package, X, Palette, History, Video, DownloadCloud, CheckCircle2, AlertCircle, ClipboardCheck, Gauge, ClipboardList, ShieldCheck, ArrowLeft, Search, Star, MessageSquare } from 'lucide-react';
import './index.css';
import './styles/workbenchLayout.css';
import './styles/mainWindowDivider.css';
import './styles/preferences.css';
import brandIcon from '../assets/brand/icon-128.png';
import themes from './data/themes';
import { getChangelog } from './data/changelogs';
import DeviceCard from './components/DeviceCardSlot';
import ConnectionHistoryPage from './components/ConnectionHistoryPage';
import { MemberCenter, PerformanceDashboard, PerfettoPage, TaskCenter, TroubleshootingWizard, ArtifactCenter, QualityCenter, SerialPanel, warmWorkbenchPage } from './components/deferredWorkbenchPages.jsx';
import MembershipDialog from './components/MembershipDialog';
import { canUseMembershipFeature, membershipReadState } from './shared/membershipEntitlements';
import MembershipLimitNotice from './components/MembershipLimitNotice.jsx';
import useMembershipStatus from './shared/useMembershipStatus';
import membershipLimits from '../electron/lib/membership-limits.json' with { type: 'json' };
import AiOutboundPreviewHost from './components/AiOutboundPreviewHost';
import WorkbenchActivity from './components/WorkbenchActivity';
import WorkbenchSidebar, { WorkbenchSidebarButton } from './components/WorkbenchSidebar';
import MainWindowTitleBar from './components/MainWindowTitleBar.jsx';
import WorkbenchCenterTabs from './components/WorkbenchCenterTabs';
import { centerPage, getWorkbenchCenter, readWorkbenchCenterPages, rememberWorkbenchCenterPage } from './shared/workbenchCenters';
import ReproductionDialog from './components/ReproductionDialog';
import EnvironmentCheckWizard from './components/EnvironmentCheckWizard';
import GlobalCommandPalette, { GlobalCommandSettings } from './components/GlobalCommandPalette';
import useWorkbenchSearch from './components/useWorkbenchSearch';
import WorkbenchWorksets from './components/WorkbenchWorksets';
import WorkbenchContextBar from './components/WorkbenchContextBar';
import useWorkbenchUiWorkspace from './shared/useWorkbenchUiWorkspace';
import { recentWirelessEntries } from './shared/workbenchUiState';
import DangerConfirmModal from './components/DangerConfirmModal';
import AppMessageDialogHost from './components/AppMessageDialogHost';
import SelectMenu from './components/SelectMenu';
import ScreenshotResult from './components/ScreenshotResult';
import SettingsCategoryTabs from './components/SettingsCategoryTabs';
import SettingsSoftwareDirectory from './components/SettingsSoftwareDirectory';
import CursorPreferences from './components/CursorPreferences';
import { saveCursor } from '../electron/ui-cursor.js';
import StartupPreferences from './components/StartupPreferences';
import LanguagePreferences from './components/LanguagePreferences';
import InitialLanguageDialog from './components/InitialLanguageDialog';
import { tr, useLocale, useLanguageSelectionPending } from './shared/i18n.js';
import FeedbackSection, { FeedbackDialog } from './components/FeedbackSection';
import ApplicationLogSection from './components/ApplicationLogSection';
import DiagnosticCaptureButton from './components/DiagnosticCaptureButton.jsx';
import LanguageLoadNotice from './components/LanguageLoadNotice.jsx';
import useMirrorSessions from './shared/useMirrorSessions.js';
import useDeviceOperationErrors from './shared/useDeviceOperationErrors.js';
import { createPathPreferences, emptyPaths } from './shared/pathPreferences.js';
import { createDirectoryLoader, directoryListing } from './shared/deviceDirectoryRequests.js';
import PathPreferenceInput from './components/PathPreferenceInput.jsx';
import { preferredScrollBehavior } from './shared/uiMotionPreferences';
import { observeUpdaterState, updaterInstallLabel } from './shared/updaterState.js';
import { readMigratedPreference } from './shared/workbenchStartupPreferences.js';
import { isCommandShortcutMatch, normalizeCommandSettings } from './data/globalCommands';
import { searchDestinations } from './shared/workbenchSearch';
import { noteRoute, observeDesktop } from './shared/desktopVitals.js';
import DeskInspector from './components/DeskInspector.jsx';
import WorkbenchDock from './components/WorkbenchDock.jsx';
import DockPage from './components/DockPage.jsx';
import useDeskRecovery from './components/useDeskRecovery.js';
import {pageSlots} from './shared/deskLayout.js';
import { Appearance } from './shared/appearance.js';
import { readApplicationRecents } from './shared/applicationPicker.js';
import { Columns2, BrainCircuit } from 'lucide-react';
import { settingsCategoryForSection } from './shared/settingsNavigation.js';
import { clearConfirmSuppressionMemory, isConfirmSuppressed, rememberConfirmSuppressed } from './shared/confirmMemory';
import { isDarkTheme, resolveThemeKey } from './shared/theme';
import useThemeScope from './shared/useThemeScope.js';
import { resolveActiveDeviceId } from './shared/deviceWorkflow';
import { isHarmonyDevice, platformLabel, deviceRemoteRoot, applicationPackageExtensions } from './shared/devicePlatform';
import { addRecentApk, readRecentApks, RECENT_APKS_KEY, saveShortcutList } from './shared/deviceShortcuts';
import { connectWirelessDevice, historyConnectionAddress } from './shared/wirelessConnection';
import { gradientOptions, CARD_BACKGROUNDS, TERMINAL_BACKGROUNDS } from './data/deviceControlOptions';
import { connectionTarget, filterDeviceCards, readPinnedDevices, togglePinnedDevice } from './shared/deviceDiscovery';
import { deviceChannelCards, initialDeviceRows, refreshDeviceGroups, readUnlinked, UNLINKED_CHANNELS_KEY } from './shared/deviceChannels';
import { connectionIsCurrent } from './shared/channelBindings';
import { readInitialNavigation } from './shared/workbenchUiState';
import { applicationForDevice, emptyApplicationContext, nextApplicationContext, readApplicationContext, saveApplicationContext } from './shared/applicationContext';
const SshWorkspace = lazy(() => import('./components/ssh/SshWorkspace'));
const AiToolsWorkspace = lazy(() => import('./components/ai-tools/AiToolsWorkspace'));
const AiQuickModel = lazy(() => import('./components/ai-tools/AiQuickModel'));
const AiWorkspace = lazy(() => import('./components/AiWorkspace'));
const WorkbenchHome = lazy(() => import('./components/WorkbenchHome'));
const DeskIde = lazy(() => import('./components/DeskIde.jsx'));
import IdeBuildNotice from './components/IdeBuildNotice.jsx';
const DeskArchive = lazy(() => import('./components/DeskArchive.jsx'));
const DeviceStudio = lazy(() => import('./components/DeviceStudio'));
const AiCopilot = lazy(() => import('./components/AiCopilot'));
const FirmwareWorkspace = lazy(() => import('./components/FirmwareWorkspace'));
const SettingsLegal = lazy(() => import('./components/SettingsLegal'));
const DataMigrationSettings = lazy(() => import('./components/DataMigrationSettings'));
const McpSettings = lazy(() => import('./components/McpSettings.jsx'));

// Keep local drafts and in-flight migrations once visited, but do not mount
// their listeners or fetch migration state just to open Preferences.
function VisitedSettingsSection({ hidden, ...props }) {
  const [visited, setVisited] = useState(!hidden);
  if (!hidden && !visited) setVisited(true);
  return hidden && !visited ? null : <section hidden={hidden} {...props} />;
}

async function requestAiTools(command, args = {}) {
  const response = await window.electronAPI.aiToolsRequest({ command, args });
  if (!response?.success) throw Object.assign(new Error(response?.error?.message || tr("AI 工具操作未完成")), { code: response?.error?.code, backupId: response?.error?.backupId });
  return response.result;
}

const getOperationErrorMessage = (error) => {
  const lines = String(error || tr("未知错误"))
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  return lines[lines.length - 1] || tr("未知错误");
};

function App() {
  const locale = useLocale();
  const languageSelectionPending = useLanguageSelectionPending();
  useEffect(() => { document.title = tr('卓控台'); }, [locale]);
  const [inventory, setInventory] = useState({ devices: [], groups: [] });
  const { devices } = inventory;
  const setDevices = useCallback((update, pending = false) => setInventory(previous => {
    const rows = update(previous.devices);
    if (rows === previous.devices && (pending || !previous.groups.some(group=>group.changed))) return previous;
    return { devices: rows, groups: refreshDeviceGroups(previous.groups, rows, pending) };
  }), []);
  const devicesRef = useRef([]);
  const [pinnedDeviceIds, setPinnedDeviceIds] = useState(() => readPinnedDevices());
  const [showEndpoints, setShowEndpoints] = useState(false);
  const [tracePanel,setTracePanel] = useState({scene:'launch',seconds:10});
  const [unlinked, setUnlinked] = useState(() => readUnlinked());
  const [preferredChannels, setPreferredChannels] = useState({});
  const [activeDeviceId, setActiveDeviceId] = useState(() => localStorage.getItem('activeDeviceId') || '');
  const previousActiveDeviceIdRef = useRef(activeDeviceId);
  const [navigationContext, setNavigationContext] = useState(null);
  const [applicationBoot] = useState(() => { try { return { value: readApplicationContext(), error: '' }; } catch (failure) { return { value: emptyApplicationContext(), error: failure.message }; } });
  const [applicationMemory, setApplicationMemory] = useState(applicationBoot.value);
  const applicationMemoryRef = useRef(applicationBoot.value);
  const [applicationSaveError, setApplicationSaveError] = useState(applicationBoot.error);
  const selectedApplication = navigationContext?.deviceId === activeDeviceId ? navigationContext.packageName || '' : applicationForDevice(applicationMemory, activeDeviceId);
  const applicationContext = useMemo(() => ({ deviceId: activeDeviceId, packageName: selectedApplication }), [activeDeviceId, selectedApplication]);
  const [loading, setLoading] = useState(false);
  const [discoveryNotice, setDiscoveryNotice] = useState({ channels: [], failure: '', initial: true });
  const { errors: deviceOperationErrors, showError: showDeviceOperationError, dismissError: dismissDeviceOperationError } = useDeviceOperationErrors();
  const [navigation, setNavigation] = useState(readInitialNavigation);
  const { activeTab, sshVisited, aiToolsVisited, aiVisited } = navigation;
  const routeStart = useRef(0);
  useEffect(observeDesktop, []);
  useEffect(()=>{noteRoute(activeTab,routeStart.current);},[activeTab]);
  const activeCenter = getWorkbenchCenter(activeTab);
  const [aiWorkspaceMode, setAiWorkspaceMode] = useState('analysis');
  const [toolsEnabled, setToolsEnabled] = useState(() => localStorage.getItem('ai.optional-tools') !== 'off');
  const [quickModel, setQuickModel] = useState(false);
  const [aiWorkspaceModeRequest, setAiWorkspaceModeRequest] = useState(null);
  const aiCenterActive = activeCenter?.id === 'ai-center';
  const centerTabs = aiCenterActive ? { ...activeCenter, pages: [
    { id: 'ai-analysis', label: tr('分析问题') },
    { id: 'ai-task', label: tr('生成测试') },
    { id: 'ai-tools', label: tr('工具管理') },
  ] } : activeCenter;
  const currentCenterTab = aiCenterActive && activeTab === 'ai-workspace' ? (aiWorkspaceMode === 'task' ? 'ai-task' : 'ai-analysis') : activeTab;
  const rememberedCenterPages = useRef(null);
  useEffect(() => {
    const previous = rememberedCenterPages.current ?? readWorkbenchCenterPages();
    rememberedCenterPages.current = rememberWorkbenchCenterPage(previous, activeTab);
  }, [activeTab]);
  const [firmwareVisited, setFirmwareVisited] = useState(activeTab === 'firmware');
  const [aiUsageTarget, setAiUsageTarget] = useState(null);
  const [membershipOrigin, setMembershipOrigin] = useState(null);
  const membershipOriginRef = useRef(null);
  const rememberMembershipOrigin = useCallback(origin => {
    membershipOriginRef.current = origin;
    setMembershipOrigin(origin);
  }, []);
  const { deviceQuery, setDeviceQuery, density: deviceCardDensity, setDensity: setDeviceCardDensity,
    expandedDeviceIds, setExpandedDeviceIds, mainRef, saveError: workspaceSaveError, retrySave: retryWorkspaceSave } = useWorkbenchUiWorkspace(activeTab);
  const [worksetRequest, setWorksetRequest] = useState(null);
  const [serialNavigation, setSerialNavigation] = useState(null);
  const [taskRepair, setTaskRepair] = useState(null);
  const [taskReviewOpen, setTaskReviewOpen] = useState(false);
  useEffect(() => {
    if (activeTab === 'tasks' && taskRepair) setTaskRepair(null);
  }, [activeTab, taskRepair]);
  const [worksetNotice, setWorksetNotice] = useState('');
  const worksetTargetRef = useRef('');
  const [aiTaskId, setAiTaskId] = useState('');
  const [activityTaskId, setActivityTaskId] = useState('');
  const [activityTaskRequest, setActivityTaskRequest] = useState(0);
  const activityTaskRequestRef = useRef(0);
  const [incomingHandoffId, setIncomingHandoffId] = useState('');
  const [incomingReportRef, setIncomingReportRef] = useState(null);
  const [incomingArtifactRequest, setIncomingArtifactRequest] = useState(null);
  const [queueRequested, setQueueRequested] = useState(false);
  const [searchDestination, setSearchDestination] = useState(null);
  const [deskRequest, setDeskRequest] = useState(null);
  const [ideRequest, setIdeRequest] = useState(null);
  const [split,setSplit]=useState(null);
  const sideFor=id=>split?.page===id&&id!==activeTab?split.host:null;
  const [fileDrop,setFileDrop] = useState(null);
  const [firmwareDrop,setFirmwareDrop] = useState(null);
  const dropPending=useRef(false);
  const [taskDevices, setTaskDevices] = useState(null);
  const [incomingGuardId, setIncomingGuardId] = useState('');
  const [reproductionTarget, setReproductionTarget] = useState(null);
  const setActiveTab = useCallback(next => {
    if (membershipOriginRef.current?.open) return;
    routeStart.current = performance.now();
    if (membershipOriginRef.current) rememberMembershipOrigin(null);
    setNavigation(previous => {
      const tab = typeof next === 'function' ? next(previous.activeTab) : next;
      return { activeTab: tab, sshVisited: previous.sshVisited || tab === 'ssh', aiToolsVisited: previous.aiToolsVisited || tab === 'ai-tools', aiVisited: previous.aiVisited || tab === 'ai-workspace' };
    });
  }, [rememberMembershipOrigin]);
  useEffect(()=>{
    const focus=({detail})=>{
      if(!detail?.id)return;
      setTracePanel(p=>({...p,openTrace:detail.id,focus:detail,dropToken:null}));
      setActiveTab('perfetto');
    };
    const replay=({detail})=>{if(detail?.sessionId)setReproductionTarget(detail);};
    const activate=()=>setActiveTab('perfetto');
    const offIncidentTrace=window.electronAPI?.onLogIncidentTrace?.(detail=>focus({detail}));
    const offLogTrace=window.electronAPI?.onLogSourceTrace?.(({dropToken,offsetMs})=>{
      setTracePanel(previous=>({...previous,openTrace:null,focus:null,dropToken,logOffsetMs:offsetMs}));
      setActiveTab('perfetto');
    });
    window.addEventListener('workbench:trace-started',activate);
    window.addEventListener('workbench:trace-focus',focus);
    window.addEventListener('workbench:trace-replay',replay);
    return ()=>{
      offLogTrace?.();
      offIncidentTrace?.();
      window.removeEventListener('workbench:trace-started',activate);
      window.removeEventListener('workbench:trace-focus',focus);
      window.removeEventListener('workbench:trace-replay',replay);
    };
  },[setActiveTab]);
  useEffect(()=>window.electronAPI?.onLogBridge?.(({action,scope,text})=>{
    if(action==='issue'){
      setDeskRequest({id:'new',requestId:crypto.randomUUID(),log:scope});
      setActiveTab('home');
    }else if(action==='retest'){
      setFileDrop({requestId:crypto.randomUUID(),logRetest:scope});
      setActiveTab('tasks');
    }else if(action==='case'){
      setIncomingReportRef({requestId:crypto.randomUUID(),casebookId:scope.casebookId});
      setActiveTab('ai-workspace');
    }else if(action==='source'){
      setIdeRequest({text,logFrame:true,key:crypto.randomUUID()});
      setActiveTab('ide');
    }
  }),[setActiveTab]);
  useEffect(() => window.electronAPI?.onAiReviewAvailable?.(() => {
    setAiWorkspaceModeRequest({ mode:'analysis' });
    setActiveTab('ai-workspace');
  }), [setActiveTab]);
  useEffect(()=>{
    const enter=data=>{
      setIdeRequest({...data,key:crypto.randomUUID()});
      setActiveTab('ide');
    };
    const fromPage=event=>enter(event.detail||{});
    const off=window.electronAPI?.onLogIde?.(enter);
    window.addEventListener('workbench:ide',fromPage);
    return ()=>{window.removeEventListener('workbench:ide',fromPage);off?.();};
  },[setActiveTab]);
  const openFirmware = () => {
    setFirmwareVisited(true);
    setActiveTab('firmware');
  };
  useEffect(() => {
    const prepare = ({detail}) => {
      const deviceIds = detail?.deviceIds;
      if (!Array.isArray(deviceIds) || !deviceIds.length || !deviceIds.every(id => devicesRef.current.some(device => device.id === id))) return;
      setTaskDevices({deviceIds:[...new Set(deviceIds)],packageName:detail?.packageName||'', requestId:crypto.randomUUID()});
      setActiveTab('tasks');
    };
    window.addEventListener('workbench:studio-task',prepare);
    return () => window.removeEventListener('workbench:studio-task',prepare);
  },[setActiveTab]);
  const [activeSettingsSection, setActiveSettingsSection] = useState('settings-commands');
  const [activeSettingsCategory, setActiveSettingsCategory] = useState('software');
  const shownSetting = activeSettingsCategory === 'software' ? activeSettingsSection : '';
  const openMcpSettings = useCallback(() => {
    setActiveSettingsCategory('software');
    setActiveSettingsSection('settings-agent');
    setSearchDestination({kind:'settings',id:'settings-agent',requestId:crypto.randomUUID()});
    setActiveTab('settings');
  }, [setActiveTab]);
  useEffect(() => {
    const off = window.electronAPI?.onMcpSettingsRequested?.(openMcpSettings);
    const fromHelp = () => { if (['#mcp','#mcp-help','#settings-agent'].includes(window.location.hash)) openMcpSettings(); };
    fromHelp();
    window.addEventListener('hashchange',fromHelp);
    return () => { off?.(); window.removeEventListener('hashchange',fromHelp); };
  },[openMcpSettings]);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [wifiIp, setWifiIp] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectionFormOpen, setConnectionFormOpen] = useState(false);
  const [connectionResults, setConnectionResults] = useState({});
  const { sessions: mirrorSessions, error: mirrorStateError, latest: latestMirrors } = useMirrorSessions();
  const mirrorStarts = useRef(new Map());
  const [dismissedMirrorSessions, setDismissedMirrorSessions] = useState({});
  const connectingAddressesRef = useRef(new Set());
  const [scrcpySettings, setScrcpySettings] = useState(() => readMigratedPreference('scrcpySettings', {
    screenOff: false,
    stayAwake: true,
    bitrate: '8 Mbps',
    maxSize: '0'
  }));
  // Toast 提示状态
  const [toast, setToast] = useState(null);
  // 避免连续提示时旧定时器清掉新的 Toast。
  const toastTimerRef = useRef(null);
  const showToast = useCallback((message, duration = 5000) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(message);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, duration);
  }, []);
  const toggleTools = useCallback(() => {
    try {
      localStorage.setItem('ai.optional-tools', toolsEnabled ? 'off' : 'on');
      setToolsEnabled(!toolsEnabled);
    } catch { showToast(tr('工具开关未保存，请检查本机存储。')); }
  }, [toolsEnabled, showToast]);
  const showDeviceFailure = (deviceId, message) => {
    showDeviceOperationError(deviceId, message);
    showToast(message);
  };
  useEffect(() => {
    let alive = true;
    const off = window.electronAPI?.onAiHandoffAvailable?.(async event => {
      try {
        const response = await window.electronAPI.aiHandoffGet({ handoffId: event?.handoffId });
        if (!alive || membershipOriginRef.current?.open) return;
        if (!response?.ok) throw new Error(response?.error || tr('分析上下文已失效，请重新选择。'));
        setIncomingHandoffId(event.handoffId); setActiveTab('ai-workspace');
      } catch (failure) { if (alive) showToast(failure.message); }
    });
    return () => { alive = false; off?.(); };
  }, [setActiveTab, showToast]);
  // Confirm 确认框状态
  const [confirmModal, setConfirmModal] = useState(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  // 更新安装确认框状态（带加载条）
  const [updateInstallModal, setUpdateInstallModal] = useState(false);
  const [environmentCheckModalOpen, setEnvironmentCheckModalOpen] = useState(false);
  const showConfirm = useCallback((options, onConfirm) => {
    const next = typeof options === 'string'
      ? { title: tr("确认操作"), message: options, onConfirm }
      : { ...options, onConfirm: options?.onConfirm || onConfirm };
    if (next.rememberKey && isConfirmSuppressed(next.rememberKey)) {
      Promise.resolve()
        .then(() => next.onConfirm?.())
        .catch((err) => showToast(tr("操作失败: {0}", { 0: err?.message || tr("未知错误") })));
      return;
    }
    next.rememberChoice = false;
    next.rememberLabel = next.rememberLabel || tr("下次不再提示");
    setConfirmModal(next);
  }, [showToast]);
  const confirmForDevice = (deviceId, options) => {
    const row = devices.find(device => device.id === deviceId);
    if (!row) return;
    const binding = connectionTarget(row);
    showConfirm({ ...options, binding, onConfirm: () =>
      connectionIsCurrent(binding, devicesRef.current) ? options.onConfirm(binding) : false });
  };
  useEffect(() => {
    if (confirmModal?.binding && !connectionIsCurrent(confirmModal.binding, devices)) setConfirmModal(null);
  }, [confirmModal, devices]);
  const runConfirmModal = async () => {
    if (!confirmModal?.onConfirm) return;
    setConfirmLoading(true);
    try {
      const result = await confirmModal.onConfirm();
      if (result !== false) {
        if (confirmModal.rememberKey && confirmModal.rememberChoice) {
          rememberConfirmSuppressed(confirmModal.rememberKey);
        }
        setConfirmModal(null);
      }
    } finally {
      setConfirmLoading(false);
    }
  };
  const [latestScreenshot, setLatestScreenshot] = useState(null);
  const [paths, setPaths] = useState(emptyPaths);
  const { screenshotPath, performancePath, taskCenterPath } = paths;
  const pathPreferences = useMemo(() => createPathPreferences({
    save: patch => window.electronAPI?.saveSettingsPatch?.(patch),
    saveOnClose: window.electronAPI?.flushPathPreferences,
    onChange: setPaths, onError: () => showToast(tr("本地偏好保存失败，请检查可用存储空间"))
  }), [showToast]);
  useEffect(() => {
    const beforeClose = event => {
      if (!pathPreferences.flushOnClose()) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeClose);
    return () => { window.removeEventListener('beforeunload', beforeClose); void pathPreferences.flush(); };
  }, [pathPreferences]);
  useEffect(() => () => { void pathPreferences.flush(); }, [pathPreferences, activeTab, activeSettingsSection, activeSettingsCategory]);
  const [backgroundTasks, setBackgroundTasks] = useState({ inspection: null, performanceReport: null });
  const backgroundTaskHideTimersRef = useRef({});
  const [deviceNames, setDeviceNames] = useState(() => readMigratedPreference('deviceNames', {}));
  const [apkInstallPaths, setApkInstallPaths] = useState({});
  const [recentApks, setRecentApks] = useState(readRecentApks);
  const [apkPushPaths, setApkPushPaths] = useState({});
  const [apkInstallResults, setApkInstallResults] = useState({});
  const [apkPushResults, setApkPushResults] = useState({});
  const [apkPushRemotePaths, setApkPushRemotePaths] = useState({});
  const [apkDirectories, setApkDirectories] = useState({});
  const [handleBrowseApk] = useState(() => createDirectoryLoader(async (id, path) => {
    if (!window.electronAPI?.adbShellLs) throw new Error(tr('浏览功能需要 Electron 环境'));
    const result = await window.electronAPI.adbShellLs(id, path);
    if (!result?.success) throw new Error(getOperationErrorMessage(result?.error));
    return result;
  }, (device, patch) => setApkDirectories(entries => ({
    ...entries, [device.id]: { ...directoryListing(entries, device), generation: device.generation ?? 0, ...patch }
  }))));
  const [operationLoading, setOperationLoading] = useState({});
  // 记住上次文件选择对话框打开的文件夹路径
  const [lastSelectFolder, setLastSelectFolder] = useState('');
  // 推送远程路径历史记录
  const [pushRemotePathHistory, setPushRemotePathHistory] = useState([]);
  const [currentTheme, setCurrentTheme] = useState(() => readMigratedPreference('currentTheme', 'default'));
  const [customThemes, setCustomThemes] = useState([]);
  const [customThemesLoaded, setCustomThemesLoaded] = useState(false);
  const [showThemeEditor, setShowThemeEditor] = useState(false);
  const [editingTheme, setEditingTheme] = useState(null);
  const [newThemeName, setNewThemeName] = useState('');
  // 自动更新状态
  const [appVersion, setAppVersion] = useState('');
  const [updaterState, setUpdaterState] = useState({
    checking: false,
    refreshing: false,
    available: false,
    downloading: false,
    downloaded: false,
    installing: false,
    installPhase: '',
    progress: null,
    error: null,
    info: null,
    notAvailable: false
  });
  const [manualUpdateChecking, setManualUpdateChecking] = useState(false);
  const manualUpdateCheckRef = useRef(false);
  const updateInstalling = updaterState.installing === true;
  const updateActionBusy = manualUpdateChecking || updateInstalling || updaterState.checking || updaterState.refreshing || updaterState.downloading;
  const handleManualUpdateCheck = useCallback(async () => {
    if (manualUpdateCheckRef.current || updateActionBusy) return;
    manualUpdateCheckRef.current = true;
    setManualUpdateChecking(true);
    setUpdaterState(prev => ({ ...prev, error: null, checking: true, notAvailable: false, available: false }));
    try {
      const result = await window.electronAPI?.checkForUpdates?.();
      setUpdaterState(prev => result?.success ? {
        ...prev, checking: false, available: !!result.available, notAvailable: !!result.notAvailable, info: result.info || prev.info
      } : { ...prev, checking: false, error: result?.error || tr('检查失败') });
    } catch {
      setUpdaterState(prev => ({ ...prev, checking: false, error: tr('检查失败') }));
    } finally {
      manualUpdateCheckRef.current = false;
      setManualUpdateChecking(false);
    }
  }, [updateActionBusy]);
  const handleInstallUpdate = useCallback(() => {
    if (manualUpdateCheckRef.current || updateActionBusy || !updaterState.downloaded) return;
    return window.electronAPI?.installUpdate?.();
  }, [updateActionBusy, updaterState.downloaded]);
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState(() => {
    return localStorage.getItem('autoUpdateEnabled') !== 'false';
  });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const indexedSearch = useWorkbenchSearch(commandPaletteOpen);
  useEffect(() => {
    try {
      localStorage.setItem('deviceNames', JSON.stringify(deviceNames));
      localStorage.setItem('currentTheme', currentTheme);
      localStorage.setItem('scrcpySettings', JSON.stringify(scrcpySettings));
    } catch {
      showToast(tr("本地偏好保存失败，请检查可用存储空间"));
    }
  }, [deviceNames, currentTheme, scrcpySettings, showToast]);
  const [globalCommandSettings, setGlobalCommandSettings] = useState(() => {
    try {
      return normalizeCommandSettings(JSON.parse(localStorage.getItem('globalCommandSettings') || '{}'));
    } catch {
      return normalizeCommandSettings({});
    }
  });
  // 更新说明弹窗（版本升级后首次打开时显示）
  const [showChangelog, setShowChangelog] = useState(false);
  const [changelogContent, setChangelogContent] = useState(null);
  // appVersion 的 ref，供事件回调中读取最新值（避免闭包捕获旧值）
  const appVersionRef = useRef('');
  useEffect(() => { appVersionRef.current = appVersion; }, [appVersion]);
  useEffect(() => {
    localStorage.setItem('globalCommandSettings', JSON.stringify(globalCommandSettings));
  }, [globalCommandSettings]);
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!globalCommandSettings.enabled || membershipOriginRef.current?.open) return;
      if (event.defaultPrevented || event.target?.closest?.('[data-ssh-terminal-input]')) return;
      if (isCommandShortcutMatch(event, globalCommandSettings.shortcut)) {
        event.preventDefault();
        setCommandPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [globalCommandSettings.enabled, globalCommandSettings.shortcut]);
  const [themeColors, setThemeColors] = useState({
    primary: 'emerald',
    primaryFrom: 'from-emerald-500',
    primaryTo: 'to-emerald-600',
    useGradient: true,
    secondary: 'bg-slate-100',
    secondaryText: 'text-slate-700',
    secondaryBorder: 'border-slate-200',
    bg: 'bg-slate-50',
    card: 'bg-white',
    cardBorder: 'border-slate-200',
    input: 'border-slate-200',
    terminalBg: 'bg-[#202124]',
    terminalOutput: 'bg-[#0D0E10]',
    terminalText: 'text-[#E8EAED]',
    terminalAccent: 'text-emerald-400'
  });
  // 连接历史记录
  const [connectionHistory, setConnectionHistory] = useState([]);
  const historyVersion = useRef(0), historyMutation = useRef(false);
  const [historyChanging, setHistoryChanging] = useState(false);
  const refreshConnectionHistory = useCallback(async () => {
    const version = ++historyVersion.current;
    try {
      const result = await window.electronAPI?.loadConnectionHistory();
      if (version === historyVersion.current && result?.success && Array.isArray(result.data)) setConnectionHistory(result.data);
    } catch { /* Keep the displayed history if the optional refresh fails. */ }
  }, []);
  const changeConnectionHistory = async entry => {
    if (historyMutation.current) return;
    historyMutation.current = true; setHistoryChanging(true); const version = ++historyVersion.current;
    try {
      const result = entry ? await window.electronAPI?.removeConnectionHistory({ id: entry.id, deviceId: entry.deviceId })
        : await window.electronAPI?.clearConnectionHistory();
      if (!result?.success || entry && !Array.isArray(result.data)) throw Error('HISTORY_UNAVAILABLE');
      if (version === historyVersion.current) setConnectionHistory(entry ? result.data : []);
      else await refreshConnectionHistory();
      showToast(entry ? tr('连接记录已删除，设备连接不受影响。') : tr('历史记录已清除'));
    } catch { showToast(entry ? tr('未能删除连接记录，原历史已保留。') : tr('未能更新连接历史，原记录已保留。')); }
    finally { historyMutation.current = false; setHistoryChanging(false); }
  };
  // 终端命令历史记录（全局共享）
  const [terminalCommandHistory, setTerminalCommandHistory] = useState([]);
  const [harmonyTerminalCommandHistory, setHarmonyTerminalCommandHistory] = useState([]);
  // VIP 会员状态
  const { status: vipStatus, refresh: refreshVipStatus, acceptVerifiedStatus } = useMembershipStatus();
  const allowChannelGroups = canUseMembershipFeature(vipStatus, 'devices');
  useEffect(() => {
    devicesRef.channelPolicy = allowChannelGroups && !showEndpoints ? { unlinked } : null;
  }, [allowChannelGroups,showEndpoints,unlinked]);

  const openMembership = useCallback(({ deviceId = activeDeviceId, feature, capability } = {}) => {
    if (membershipOriginRef.current?.open) return;
    const selectedId = activeTab === 'troubleshoot' ? deviceId : activeDeviceId;
    rememberMembershipOrigin({
      open: true, feature, capability, deviceId, activeDeviceId: selectedId,
      devices: devicesRef.current.filter(device => device.id === deviceId || device.id === selectedId)
    });
    if (selectedId !== activeDeviceId) setActiveDeviceId(selectedId);
    void refreshVipStatus();
  }, [activeDeviceId, activeTab, rememberMembershipOrigin, refreshVipStatus]);
  const openToolsMembership = useCallback(() => openMembership({ deviceId: '', feature: tr('AI 工具管理'), capability: 'ai-tools' }), [openMembership]);
  const returnFromMembership = () => {
    const origin = membershipOriginRef.current;
    if (!origin?.open) return;
    rememberMembershipOrigin(origin.deviceId ? { ...origin, open: false } : null);
    if (origin.deviceId && !devicesRef.current.some(device => device.id === origin.deviceId && device.status === 'device')) {
      showToast(tr('所选设备已断开，不会自动改用其他设备。已有证据仍属于原设备。'));
    }
  };
  const activateMembership = status => {
    if (!acceptVerifiedStatus(status)) return;
    const origin = membershipOriginRef.current;
    if (!origin?.capability || canUseMembershipFeature(status, origin.capability)) returnFromMembership();
  };

  const allThemes = { ...themes, ...Object.fromEntries(customThemes.map(t => [t.key, t])) };
  const effectiveThemeKey = resolveThemeKey(currentTheme, customThemes);
  const theme = allThemes[effectiveThemeKey] || themes.default;
  useThemeScope(theme);

  // 组件卸载时清理 Toast 定时器，避免窗口关闭后仍触发状态更新。
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const saveCustomTheme = () => {
    const themeName = newThemeName.trim() || tr("自定义{0}", { 0: customThemes.length + 1 });
    const isDarkCard = themeColors.card.includes('slate-800') || themeColors.card.includes('gradient');
    const autoText = isDarkCard ? 'text-[#E8EAED]' : 'text-slate-700';
    const autoTextMuted = isDarkCard ? 'text-slate-400' : 'text-slate-400';
    const customTheme = {
      name: themeName,
      preview: themeColors.card,
      primary: themeColors.primary,
      card: themeColors.card,
      header: `${themeColors.card} ${themeColors.cardBorder} border-b`,
      button: {
        primary: themeColors.useGradient
          ? `bg-gradient-to-r ${themeColors.primaryFrom} ${themeColors.primaryTo} text-white`
          : `bg-${themeColors.primary}-500 text-white`,
        secondary: `${themeColors.secondary} ${themeColors.secondaryText} ${themeColors.secondaryBorder} border`,
        outline: `${themeColors.secondaryBorder} border ${themeColors.secondaryText}`
      },
      text: autoText,
      textMuted: autoTextMuted,
      input: `${themeColors.input} ${themeColors.bg}`,
      terminal: {
        bg: themeColors.terminalBg,
        output: themeColors.terminalOutput,
        text: themeColors.terminalText,
        accent: themeColors.terminalAccent
      },
      isCustom: true
    };

    const customKey = `custom_${Date.now()}`;
    if (editingTheme) {
      setCustomThemes(prev => prev.map(t => t.key === editingTheme.key ? { ...customTheme, key: editingTheme.key } : t));
    } else {
      setCustomThemes(prev => [...prev, { ...customTheme, key: customKey }]);
    }
    setCurrentTheme(editingTheme?.key || customKey);
    setShowThemeEditor(false);
    setEditingTheme(null);
    setNewThemeName('');
  };

  const deleteCustomTheme = (themeKey) => {
    setCustomThemes(prev => prev.filter(t => t.key !== themeKey));
    if (currentTheme === themeKey) {
      setCurrentTheme('default');
    }
  };

  const editCustomTheme = (customTheme) => {
    setEditingTheme(customTheme);
    setNewThemeName(customTheme.name);
    const isGradient = customTheme.button.primary.includes('gradient');
    setThemeColors({
      primary: customTheme.primary,
      primaryFrom: isGradient ? customTheme.button.primary.split(' ')[1] : `from-${customTheme.primary}-500`,
      primaryTo: isGradient ? customTheme.button.primary.split(' ')[2] : `to-${customTheme.primary}-600`,
      useGradient: isGradient,
      secondary: customTheme.button.secondary.split(' ')[0] || 'bg-slate-100',
      secondaryText: customTheme.button.secondary.split(' ')[1] || 'text-slate-700',
      secondaryBorder: customTheme.button.secondary.split(' ')[3] || 'border-slate-200',
      bg: customTheme.header.includes('slate-50') ? 'bg-slate-50' : customTheme.header.includes('pink-50') ? 'bg-pink-50' : customTheme.header.includes('blue-50') ? 'bg-blue-50' : 'bg-slate-50',
      card: customTheme.card,
      cardBorder: customTheme.card.includes('border-') ? customTheme.card.split('border-')[1].split(' ')[0] : 'border-slate-200',
      input: customTheme.input,
      terminalBg: customTheme.terminal.bg,
      terminalOutput: customTheme.terminal.output,
      terminalText: customTheme.terminal.text,
      terminalAccent: customTheme.terminal.accent
    });
    setShowThemeEditor(true);
  };

  const fetchDevices = useMemo(() => {
    let activeRequest = null;
    const applyDiscovery = (request, snapshot, progressive = false) => {
      if (activeRequest !== request) return;
      const { devices: reported, channels, adbIssue } = Array.isArray(snapshot) ? { devices: snapshot } : snapshot;
      // HDC can report while the user is replacing a failed ADB read. A pending
      // channel is not a fresh device observation and must not repaint prior rows.
      const nextDevices = channels?.adb === 'pending'
        ? [...devicesRef.current.filter(device => device.transport === 'adb'), ...reported.filter(device => device.transport !== 'adb')]
        : reported;
      const prior = devicesRef.channelPolicy && devicesRef.current;
      devicesRef.current = nextDevices;
      setDevices(previous => JSON.stringify(previous) === JSON.stringify(nextDevices) ? previous : nextDevices,
        progressive && !snapshot.identitySettled);
      setActiveDeviceId(previous => {
        const origin = membershipOriginRef.current;
        if (origin) return origin.activeDeviceId;
        const target = worksetTargetRef.current;
        if (!target) return resolveActiveDeviceId(previous, nextDevices, channels, prior || [], devicesRef.channelPolicy?.unlinked);
        const row = nextDevices.find(device => device.id === target);
        if (row) return ['device', 'unconfirmed'].includes(row.status) ? target : '';
        return previous === target && resolveActiveDeviceId(target, nextDevices, channels) === target ? target : '';
      });
      // Progress and completion can carry the same failed probe; stamp it only once.
      if (adbIssue) request.checkedAt ||= Date.now();
      setDiscoveryNotice(previous => {
        const remaining = channels ? previous.channels.filter(channel => channels[channel] !== 'ready') : [];
        if (channels?.adb === 'pending') {
          return remaining.length === previous.channels.length ? previous : { ...previous, channels:remaining };
        }
        if (adbIssue) return { channels:remaining, failure:'', adbIssue, checkedAt:request.checkedAt };
        const initial = previous.initial && (progressive && nextDevices.length > 0 && !snapshot.identitySettled ||
          channels?.hdc === 'pending' && !nextDevices.length);
        if (initial) return previous;
        return remaining.length === previous.channels.length && !previous.failure && !previous.initial && !previous.adbIssue
          ? previous : { channels:remaining, failure:'' };
      });
      return channels;
    };
    const run = async request => {
      try {
        const snapshot = window.electronAPI ? await window.electronAPI.getDevices(
          value => applyDiscovery(request, value, true), { manual: request.manual, retry: true }
        ) : [];
        if (activeRequest !== request) return;
        const channels = applyDiscovery(request, snapshot);
        if (request.manual) {
          const unavailable = Object.keys(channels || {}).filter(channel => channels[channel] === 'unconfirmed' && !(channel === 'adb' && snapshot.adbIssue));
          setDiscoveryNotice(previous => ({ ...previous, channels:unavailable, failure:'' }));
        }
        return devicesRef.current;
      } catch (err) {
        if (activeRequest !== request) return;
        devicesRef.current = devicesRef.current.map(device => ({ ...device, status: 'unconfirmed' }));
        setDevices(previous => previous.map(device => ({ ...device, status: 'unconfirmed' })));
        if (request.manual) setDiscoveryNotice({ channels: [], failure: err?.message || tr("请检查 ADB 环境") });
        else {
          const checkedAt = Date.now();
          setDiscoveryNotice(previous => previous.initial || previous.adbIssue
            ? { channels:[], failure:'', adbIssue:'UNAVAILABLE', checkedAt } : previous);
        }
      } finally {
        if (activeRequest === request) {
          activeRequest = null;
          if (request.manual) setLoading(false);
        }
      }
    };
    return ({ manual = false } = {}) => {
      if (!activeRequest || (manual && !activeRequest.manual && Date.now() - activeRequest.startedAt >= 500)) {
        const request = { manual: false, promise: null, startedAt: Date.now() };
        activeRequest = request;
        request.promise = Promise.resolve().then(() => run(request));
      }
      // Coalesce rapid clicks, but let a user replace a stalled background read.
      if (manual && !activeRequest.manual) {
        activeRequest.manual = true;
        setLoading(true);
      }
      return activeRequest.promise;
    };
  }, [setDevices]);
  const refreshDevicesManually = () => fetchDevices({ manual: true });
  useEffect(() => window.electronAPI?.onAdbConnectionsRestored?.(() => { void fetchDevices(); }), [fetchDevices]);

  const previousDevicePageRef = useRef(activeTab);
  useEffect(() => {
    const previous = previousDevicePageRef.current;
    previousDevicePageRef.current = activeTab;
    if (activeTab === 'devices' && previous !== activeTab) void fetchDevices();
  }, [activeTab, fetchDevices]);

  useEffect(() => {
    if (activeDeviceId) localStorage.setItem('activeDeviceId', activeDeviceId);
    else localStorage.removeItem('activeDeviceId');
  }, [activeDeviceId]);

  useEffect(() => {
    const previousId = previousActiveDeviceIdRef.current;
    previousActiveDeviceIdRef.current = activeDeviceId;
    if (!previousId || previousId === activeDeviceId) return;
    const nextDevice = devices.find(device => device.id === activeDeviceId && device.status === 'device');
    if (nextDevice && !devices.some(device => device.id === previousId && device.status === 'device')) {
      const label = deviceNames[nextDevice.proof?.assetKey] || deviceNames[activeDeviceId] || nextDevice.model || activeDeviceId;
      const route = nextDevice.connectionType==='tcp' ? 'Wi-Fi · ' + activeDeviceId : nextDevice.proof?.usb ? 'USB' : '';
      showToast(tr("已切换到在线设备：{0}。设备状态已更新，进行中的操作仍绑定原设备。", { 0: [label,route].filter(Boolean).join(' · ') }));
    }
  }, [activeDeviceId, devices, deviceNames, showToast]);

  useEffect(() => {
    let stopped = false;
    let timer;
    let generation = 0;
    const poll = async (currentGeneration = generation, force = false) => {
      if (stopped || currentGeneration !== generation) return;
      clearTimeout(timer);
      try {
        if (force || document.visibilityState !== 'hidden') await fetchDevices();
      } catch { /* fetchDevices owns error reporting; unexpected rejection must not stop polling. */ }
      finally {
        if (!stopped && currentGeneration === generation) timer = setTimeout(() => poll(currentGeneration), 5000);
      }
    };
    const onVisibilityChange = () => {
      generation += 1;
      void poll();
    };
    const onFocus = () => {
      generation += 1;
      void poll(generation, true);
    };
    timer = setTimeout(poll, 5000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchDevices]);

  const rememberWorksetContext = useCallback(async value => {
    if (!window.electronAPI?.worksetRemember) return;
    try {
      const result = await window.electronAPI.worksetRemember(value);
      if (!result?.ok) throw new Error(result?.error || tr('工作集上下文未能保存，已有配置保持不变。'));
    } catch (failure) { setWorksetNotice(failure.message); }
  }, []);
  const rememberApplicationChoice = useCallback((deviceId, packageName) => {
    if (!deviceId) return;
    let next;
    try { next = nextApplicationContext(applicationMemoryRef.current, deviceId, packageName || ''); }
    catch (failure) { setApplicationSaveError(failure.message); return; }
    if (JSON.stringify(next) === JSON.stringify(applicationMemoryRef.current)) return;
    applicationMemoryRef.current = next; setApplicationMemory(next);
    try { saveApplicationContext(next); setApplicationSaveError(''); }
    catch (failure) { setApplicationSaveError(failure.message); }
  }, []);
  useEffect(() => {
    if (navigationContext?.deviceId) rememberApplicationChoice(navigationContext.deviceId, navigationContext.packageName || '');
  }, [navigationContext?.deviceId, navigationContext?.packageName, rememberApplicationChoice]);
  const chooseDevice = deviceId => {
    rememberMembershipOrigin(null);
    worksetTargetRef.current = '';
    setActiveDeviceId(deviceId);
  };
  const chooseApplication = packageName => {
    if (!activeDeviceId) return;
    rememberApplicationChoice(activeDeviceId, packageName);
    setNavigationContext({ deviceId: activeDeviceId, packageName, requestId: crypto.randomUUID() });
    void rememberWorksetContext({ part: 'application', value: { deviceId: activeDeviceId, packageName } });
  };
  const retryApplicationSave = () => {
    try { saveApplicationContext(applicationMemoryRef.current); setApplicationSaveError(''); }
    catch (failure) { setApplicationSaveError(failure.message); }
  };
  const restoreWorkset = async item => {
    if (item.stationRef) {
      const {id,revision}=item.stationRef;
      const stations=await window.electronAPI.testStationsList();
      if (!stations.ok || !stations.items.some(s=>s.id===id && s.revision===revision)) {
        throw new Error(tr('测试工位已变更，请刷新后重试。'));
      }
    }
    if ((item.deviceId || item.logs) && window.electronAPI?.logAnalyzerApplyContext) {
      const result = await window.electronAPI.logAnalyzerApplyContext({ deviceId: item.deviceId, packageName: item.packageName, ...(item.logs ? { worksetLogs: item.logs } : {}) });
      if (!result?.ok) throw new Error(result?.error || tr('日志过滤配置恢复失败，请重试。'));
    }
    const online = !item.deviceId || devicesRef.current.some(device => device.id === item.deviceId && device.status === 'device');
    worksetTargetRef.current = item.deviceId || '';
    if (item.deviceId) setDeviceQuery('');
    setActiveDeviceId(online ? item.deviceId : '');
    setNavigationContext({ deviceId: item.deviceId, packageName: item.packageName, requestId: crypto.randomUUID() });
    setWorksetRequest({ ...item, requestId: crypto.randomUUID() });
    const needsDevice = ['troubleshoot', 'quality', 'tasks', 'performance', 'ai-workspace'].includes(item.page);
    setActiveTab(!online && needsDevice ? 'devices' : item.page);
    setWorksetNotice(online ? tr('已带入工作集配置，请核对目标；未连接、未执行或调用 AI。')
      : tr('工作集原设备 {0} 尚未连接，不会自动改用其他设备；其他配置可继续恢复。', { 0: item.deviceId }));
    void rememberWorksetContext({ part: 'application', value: { deviceId: item.deviceId, packageName: item.packageName } });
  };
  const inspectApplication = ({ deviceId, packageName }) => {
    worksetTargetRef.current = '';
    void rememberWorksetContext({ part: 'application', value: { deviceId, packageName } });
    setActiveDeviceId(deviceId);
    setNavigationContext({ deviceId, packageName, requestId: crypto.randomUUID() });
    setActiveTab('troubleshoot');
  };

  const viewApplicationLogs = async ({ deviceId, packageName } = {}) => {
    if (deviceId) chooseDevice(deviceId);
    const rememberedPackage = navigationContext?.deviceId === (deviceId || activeDeviceId) ? navigationContext.packageName : applicationForDevice(applicationMemoryRef.current, deviceId || activeDeviceId);
    const selectedPackage = packageName ?? rememberedPackage;
    if (deviceId || activeDeviceId) void rememberWorksetContext({ part: 'application', value: { deviceId: deviceId || activeDeviceId, packageName: selectedPackage || '' } });
    try {
      const selectedId = deviceId || activeDeviceId;
      const savedLogs = worksetRequest?.logs?.deviceId === selectedId ? worksetRequest.logs : null;
      const result = await window.electronAPI?.logAnalyzerOpen?.({ deviceId: selectedId, packageName: selectedPackage, ...(savedLogs ? { worksetLogs: savedLogs } : {}) });
      if (result?.success === false || result?.ok === false) throw new Error(result.error || tr("日志窗口打开失败"));
    } catch (err) {
      showToast(tr("日志窗口打开失败：{0}", { 0: err.message }));
    }
  };

  const selectCenterLeaf = leaf => {
    if (leaf === 'quality') setIncomingGuardId('');
    setActiveTab(leaf);
  };
  const navigateSidebar = destination => {
    if (destination === 'logs') { void viewApplicationLogs(); return; }
    if (destination === 'firmware') { openFirmware(); return; }
    const leaf = centerPage(destination, rememberedCenterPages.current ?? readWorkbenchCenterPages()) || destination;
    if(leaf==='ide')setIdeRequest(prev=>prev||{key:'workspace'});
    selectCenterLeaf(leaf);
    if (leaf === 'member') refreshVipStatus();
  };

  const globalCommands = useMemo(() => {
    void locale;
    const builtIns = [
      { id: 'cmd-home', title: tr('工作台'), action: 'tab:home', group: tr('导航') },
      { id: 'cmd-new-issue', title: tr('新建问题'), destination: { kind: 'issue', id: 'new' }, group: tr('工作台') },
      { id: 'cmd-firmware', title: tr('固件刷机'), action: 'tab:firmware', group: tr('导航') },
      { id: 'cmd-devices', title: tr("设备列表"), description: tr("查看已连接设备"), action: 'tab:devices', group: tr("导航") },
      { id: 'cmd-serial', title: tr("串口 / RS232"), description: tr("连接电脑串口并查看、发送数据"), action: 'tab:serial', group: tr("导航") },
      { id: 'cmd-ssh', title: tr("SSH 工作区"), description: tr("多主机终端、SFTP 文件传输与远端编辑"), action: 'tab:ssh', group: tr("导航") },
      { id: 'cmd-ai-workspace', title: tr('AI 工作区'), description: tr('AI 排障助手'), action: 'tab:ai-workspace', group: tr('导航') },
      { id: 'cmd-ai-tools', title: tr("AI 工具管理"), description: tr("供应商、额度、资源和本机路由"), action: 'tab:ai-tools', group: tr("导航") },
      { id: 'cmd-environment', title: tr("环境自检"), description: tr("检查 ADB、scrcpy 和设备授权"), action: 'environmentCheck', group: tr("工具") },
      { id: 'cmd-troubleshoot', title: tr("问题排查"), description: tr("按问题场景自动采集证据"), action: 'tab:troubleshoot', group: tr("导航") },
      { id: 'cmd-artifacts', title: tr("产物中心"), description: tr("查看报告、数据和证据目录"), action: 'tab:artifacts', group: tr("导航") },
      { id: 'cmd-quality', title: tr("质量中心"), description: tr("生成回归差异报告和验收证据"), action: 'tab:quality', group: tr("导航") },
      { id: 'cmd-history', title: tr("连接历史"), description: tr("查看无线连接历史"), action: 'tab:history', group: tr("导航") },
      { id: 'cmd-tasks', title: tr("任务中心"), description: tr("运行复现脚本和自动化压测"), action: 'tab:tasks', group: tr("导航") },
      { id: 'cmd-performance', title: tr("性能监控"), description: tr("查看设备资源与进程状态"), action: 'tab:performance', group: tr("导航") },
      { id: 'cmd-perfetto', title: tr('Android 深度追踪 · Perfetto'), description: tr('设备采集') + ' · ' + tr('离线导入'), action: 'tab:perfetto', group: tr("导航") },
      { id: 'cmd-settings', title: tr("偏好设置"), description: tr("配置应用偏好"), action: 'tab:settings', group: tr("导航") },
      { id: 'cmd-log', title: tr("打开日志分析"), description: tr("打开独立日志分析窗口"), action: 'logAnalyzer', group: tr("工具") },
      { id: 'cmd-refresh', title: tr("刷新设备"), description: tr("重新获取设备列表"), action: 'refreshDevices', group: tr("工具") }
    ];
    const targets = commandPaletteOpen ? devices.map(device => ({
      id: 'device:' + device.id, title: deviceNames[device.proof?.assetKey] || deviceNames[device.id] || device.model || device.id,
      description: [device.model,device.id,device.status].filter(Boolean).join(' · '), group: tr('设备列表'),
      destination: {kind:'device',id:device.id},
    })) : [];
    const recent=[];
    if(commandPaletteOpen){
      try{
        for(const {deviceId,packages} of readApplicationRecents().items){
          if(!devices.some(row=>row.id===deviceId&&row.status==='device'))continue;
          for(const name of packages)recent.push({id:'package:'+deviceId+':'+name,title:name,description:deviceId,
            group:tr('最近应用'),destination:{kind:'application',id:deviceId,name}});
        }
      }catch{/* A malformed recent file must not prevent the palette from opening. */}
      const commands=isHarmonyDevice(activeDeviceId)?harmonyTerminalCommandHistory:terminalCommandHistory;
      for(const [index,line] of commands.entries()){
        if(typeof line!=='string'||line.length>512||/[\r\n]|password|passwd|secret|token|auth|cookie|api[-_]?key|bearer|private[_-]?key/i.test(line))continue;
        recent.push({id:'terminal:'+index,title:line,group:tr('命令历史'),description:tr('复制命令'),queryOnly:true,
          destination:{kind:'copy-command',line}});
      }
    }
    return [...builtIns, ...searchDestinations(), ...(globalCommandSettings.customCommands || []), ...targets, ...indexedSearch.records,...recent];
  }, [globalCommandSettings.customCommands, indexedSearch.records, locale, commandPaletteOpen, devices, deviceNames,
    activeDeviceId,harmonyTerminalCommandHistory,terminalCommandHistory]);

  const openTaskRun = useCallback((id) => {
    const requestId = ++activityTaskRequestRef.current;
    setActivityTaskId(id); setActivityTaskRequest(requestId); setActiveTab('tasks');
  }, [setActiveTab]);
  const openAiTask = useCallback(id => { setActivityTaskId(''); setAiTaskId(id); setActiveTab('tasks'); }, [setActiveTab]);
  const openRelatedTask = useCallback(({ runId, scriptId }) => {
    if (runId) openTaskRun(runId);
    else if (scriptId) openAiTask(scriptId);
  }, [openTaskRun, openAiTask]);
  const taskRequestHandled = ({ id, requestId }) => {
    if (activityTaskRequestRef.current === requestId) setActivityTaskId(previous => previous === id ? '' : previous);
  };
  const openAnalysis = (origin) => {
    const ref = origin?.casebookId ? { casebookId: origin.casebookId } : origin?.historyId ? { historyId: origin.historyId }
      : origin?.caseId && origin?.turnId ? { caseId: origin.caseId, turnId: origin.turnId } : null;
    if (!ref) return;
    setIncomingReportRef({ ...ref, requestId: crypto.randomUUID() }); setActiveTab('ai-workspace');
  };

  const runGlobalCommand = (command) => {
    const destination = command?.destination;
    if (destination) {
      const requestId = crypto.randomUUID();
      if (destination.kind === 'diagnostics') setDiagnosticOpen(true);
      else if (destination.kind === 'activity') {
        const target=destination.target;
        if (target.page==='ide') {
          window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{buildId:target.id}}));
          return;
        }
        if (target.page==='logs') {void viewApplicationLogs({deviceId:target.deviceId});return;}
        if(target.page==='ssh'){setActiveTab('ssh');return;}
        if(target.deviceId&&['devices','performance'].includes(target.page))chooseDevice(target.deviceId);
        if (target.page==='tasks' && target.id) {openTaskRun(target.id);return;}
        if (target.page==='ai-workspace' && target.id) setAiWorkspaceModeRequest({ caseId:target.id });
        if (target.page==='reproduction') {setReproductionTarget({deviceId:target.deviceId||'',sessionId:target.id||''});return;}
        if (['devices','performance','quality','artifacts','tasks','ai-workspace'].includes(target.page)) setActiveTab(target.page);
      }
      else if (destination.kind === 'issue') {
        setDeskRequest({ id:destination.id, requestId });
        setActiveTab('home');
      } else if(destination.kind==='build'){
        setFirmwareDrop({requestId,platformHint:destination.platform,buildDigest:destination.id});
        openFirmware();
      } else if(destination.kind==='saved-log'){
        window.dispatchEvent(new CustomEvent('workbench:link',{detail:command}));
      } else if (destination.kind === 'copy-command') {
        navigator.clipboard.writeText(destination.line).then(()=>showToast(tr('已复制'))).catch(()=>showToast(tr('复制失败')));
      } else if (destination.kind === 'device'||destination.kind==='application') {
        if (!devicesRef.current.some(device => device.id === destination.id)) {
          showToast(tr('原设备已离线，未切换目标。'));
          return;
        }
        chooseDevice(destination.id);
        if(destination.kind==='application'){
          rememberApplicationChoice(destination.id,destination.name);
          setNavigationContext({deviceId:destination.id,packageName:destination.name,requestId});
          setActiveTab('performance');
          return;
        }
        setDeviceQuery(destination.id);
        setActiveTab('devices');
      } else if (destination.kind === 'trace') {
        setTracePanel(previous=>({...previous,openTrace:destination.id}));
        setActiveTab('perfetto');
      } else if (destination.kind === 'reproduction') {
        setReproductionTarget({deviceId:destination.deviceId||'',sessionId:destination.id||'',issueId:destination.issueId,
          packageName:destination.packageName,projectName:destination.projectName});
      } else if (destination.kind === 'ssh') {
        setWorksetRequest({ requestId, ssh:{profileId:destination.id} });
        setActiveTab('ssh');
      } else if (destination.kind === 'workset') {
        void window.electronAPI.worksetList().then(result=>{
          const workset = result?.items?.find(item=>item.id===destination.id);
          if (!workset) throw Error(tr('工作集不存在。'));
          return restoreWorkset(workset);
        }).catch(error=>showToast(error.message));
      }
      else if (destination.kind === 'settings') {
        const category = settingsCategoryForSection(destination.id);
        if (!category) return;
        setActiveSettingsCategory(category);
        if (category === 'software') setActiveSettingsSection(destination.id);
        setSearchDestination({ ...destination, requestId });
        setActiveTab('settings');
      }
      else if (destination.kind === 'ai-tool' && destination.tab === 'mcp') openMcpSettings();
      else if (destination.kind === 'ai-tool') { setSearchDestination({ ...destination, requestId }); setActiveTab('ai-tools'); }
      else if (destination.kind === 'artifact') { setIncomingArtifactRequest({ id: destination.id, requestId }); setActiveTab('artifacts'); }
      else if (destination.kind === 'history' || destination.kind === 'casebook') {
        setIncomingReportRef({ requestId, [destination.kind === 'history' ? 'historyId' : 'casebookId']: destination.id,
          ...(destination.focusTurn&&{focusTurn:destination.focusTurn}) }); setActiveTab('ai-workspace');
      } else if (destination.kind === 'task') openTaskRun(destination.id);
      return;
    }
    const action = String(command?.action || '');
    if (action === 'tab:firmware') { openFirmware(); return; }
    if (action === 'environmentCheck' || action === 'tab:environment') {
      setEnvironmentCheckModalOpen(true);
      return;
    }
    if (action.startsWith('tab:')) {
      setActiveTab(action.slice(4));
      return;
    }
    if (action === 'logAnalyzer') {
      void viewApplicationLogs();
      return;
    }
    if (action === 'refreshDevices') {
      refreshDevicesManually();
      return;
    }
  };

  useDeskRecovery({currentTheme,scrcpySettings,density:deviceCardDensity,activeTab,deviceQuery,commands:globalCommands,showToast});
  async function restoreEntry(kind,item){
    if(kind==='page'&&pageSlots.includes(item.activeTab)){
      if(item.activeTab==='devices')setDeviceQuery(item.deviceQuery);
      setActiveTab(item.activeTab);
    }else if(kind==='appearance'){
      setCurrentTheme(item.currentTheme);
      setScrcpySettings(item.scrcpySettings);
      setDeviceCardDensity(item.density);
    }else if(kind==='script'){
      setFileDrop({requestId:crypto.randomUUID(),recovery:item});setActiveTab('tasks');
    }else if(kind==='ssh')setActiveTab('ssh');
    else if(kind==='workset'){
      const result=await window.electronAPI.worksetRecover(item);
      if(!result.ok)throw Error(result.error);
    }else if(kind==='layout')window.dispatchEvent(new CustomEvent('desk:recover-layout',{detail:item}));
    showToast(tr('已恢复'));
  }

  async function dropFiles(event) {
    if(event.defaultPrevented||!event.dataTransfer.files.length)return;
    event.preventDefault();
    if(dropPending.current||document.querySelector('dialog[open]'))return;
    const files=Array.from(event.dataTransfer.files);
    const target=event.target.closest('[data-drop-device]')?.dataset.dropDevice||activeDeviceId;
    const selected=devices.find(d=>d.id===target&&d.status==='device');
    dropPending.current=true;
    try{
      const rows=await window.electronAPI.deskDropped(files);
      if(!rows?.length)throw Error(tr('请选择本机可读取的文件。'));
      const {kind,token,file}=rows[0];
      if(rows.some(row=>row.kind!==kind)||rows.length>1&&!['apk','vision'].includes(kind)){
        throw Error(tr('仅安装包或图片支持同时拖入多个同类文件。'));
      }
      const requestId=crypto.randomUUID();
      if(kind==='trace'){
        setTracePanel(previous=>({...previous,openTrace:null,dropToken:token}));
        setActiveTab('perfetto');
      }else if(kind==='rk'||kind==='mtk'){
        setFirmwareDrop({platformHint:kind,requestId,dropToken:token,reject:()=>showToast(tr('设备正在刷机，请保持连接。'))});
        openFirmware();
      }else if(kind==='log'){
        const result=await window.electronAPI.deskDropLog(token);
        if(!result.ok)throw Error(result.error||tr('导入失败'));
        await window.electronAPI.logAnalyzerOpen({});
      }else if(kind==='script'){
        if(/\.json$/i.test(file)&&rows[0].size<1048576){
          const {importIssue,writeIssue}=await import('./shared/deskBook.js');
          const source=await files[0].text();
          if(/"type"\s*:\s*"veylo\.problem\.v1"/.test(source)){
            const added=await writeIssue(importIssue(source));
            runGlobalCommand({destination:{kind:'issue',id:added.id}});return;
          }
        }
        setFileDrop({requestId,path:file});setActiveTab('tasks');
      }else if(kind==='archive'){
        window.dispatchEvent(new CustomEvent('workbench:archive',{detail:{file:files[0],deviceId:target}}));
      }else if(kind==='apk'||kind==='vision'){
        window.dispatchEvent(new CustomEvent('workbench:device-studio',{detail:{
          section:kind,deviceId:target,file:files[0],files,
        }}));
      }else{
        if(!selected||!connectionIsCurrent(connectionTarget(selected),devicesRef.current))throw Error(tr('请选择在线设备'));
        const remote=deviceRemoteRoot(target)+'/';
        confirmForDevice(target,{title:tr('推送文件'),message:rows[0].name+' → '+target,detail:remote,
          confirmLabel:tr('推送'),onConfirm:binding=>runPushFile(target,file,remote,binding)});
      }
    }catch(error){showToast(error.message||tr('导入失败'));}
    finally{dropPending.current=false;}
  }

  useEffect(() => {
    fetchDevices();
    const applySettings = (settings = {}) => {
      pathPreferences.hydrate(settings);
      if (Array.isArray(settings.pushRemotePathHistory)) setPushRemotePathHistory(settings.pushRemotePathHistory);
    };
    const loadSettingsFallback = async () => {
      if (!window.electronAPI) return;
      const [
        themesResult,
        screenshotResult,
        screenRecordResult,
        inspectionResult,
        performanceResult,
        taskCenterResult,
        qualityCenterResult,
        pushHistoryResult
      ] = await Promise.all([
        window.electronAPI.loadCustomThemes?.(),
        window.electronAPI.loadScreenshotPath?.(),
        window.electronAPI.loadScreenRecordPath?.(),
        window.electronAPI.loadInspectionPath?.(),
        window.electronAPI.loadPerformancePath?.(),
        window.electronAPI.loadTaskCenterPath?.(),
        window.electronAPI.loadQualityCenterPath?.(),
        window.electronAPI.loadPushRemotePathHistory?.()
      ]);
      if (themesResult?.success) {
        setCustomThemes(themesResult.data || []);
        setCustomThemesLoaded(true);
      }
      applySettings({
        screenshotPath: screenshotResult?.data,
        screenRecordPath: screenRecordResult?.data,
        inspectionPath: inspectionResult?.data,
        performancePath: performanceResult?.data,
        taskCenterPath: taskCenterResult?.data,
        qualityCenterPath: qualityCenterResult?.data,
        pushRemotePathHistory: pushHistoryResult?.data
      });
    };
    const loadInitialSettings = async () => {
      if (!window.electronAPI) return;
      if (window.electronAPI.loadAllSettings) {
        const result = await window.electronAPI.loadAllSettings();
        if (result?.success) {
          setCustomThemes(result.data?.customThemes || []);
          setCustomThemesLoaded(true);
          applySettings(result.data?.settings || {});
          return;
        }
      }
      await loadSettingsFallback();
    };
    loadInitialSettings();
    // 加载连接历史记录
    void refreshConnectionHistory();
    // 加载终端命令历史记录
    const loadTerminalCmdHistory = async () => {
      if (window.electronAPI) {
        const result = await window.electronAPI.loadTerminalHistory();
        if (result.success && result.data) {
          setTerminalCommandHistory(result.data);
        }
        const harmony = await window.electronAPI.loadTerminalHistory({ deviceId: 'hdc:history' });
        if (harmony.success && harmony.data) setHarmonyTerminalCommandHistory(harmony.data);
      }
    };
    loadTerminalCmdHistory();
  }, [fetchDevices, refreshConnectionHistory, pathPreferences]);

  useEffect(() => {
    const saveThemes = async () => {
      if (window.electronAPI && customThemesLoaded) {
        await window.electronAPI.saveCustomThemes(customThemes);
      }
    };
    saveThemes();
  }, [customThemes, customThemesLoaded]);


  useEffect(() => {
    const hideLater = (key, task) => {
      if (backgroundTaskHideTimersRef.current[key]) {
        clearTimeout(backgroundTaskHideTimersRef.current[key]);
      }
      backgroundTaskHideTimersRef.current[key] = setTimeout(() => {
        setBackgroundTasks(prev => {
          if (prev[key]?.id !== task?.id) return prev;
          return { ...prev, [key]: null };
        });
        backgroundTaskHideTimersRef.current[key] = null;
      }, 6000);
    };
    const setTask = (key, task, autoHide = false) => {
      setBackgroundTasks(prev => ({ ...prev, [key]: task || null }));
      if (autoHide && task?.status === 'success') hideLater(key, task);
    };
    window.electronAPI?.inspectionState?.({}).then(res => {
      const task = res?.task;
      if (task && (isBackgroundTaskActive(task) || task.status === 'failed')) setTask('inspection', task);
    });
    window.electronAPI?.perfReportState?.({}).then(res => {
      const task = res?.task;
      if (task && (isBackgroundTaskActive(task) || task.status === 'failed')) setTask('performanceReport', task);
    });
    const offInspectionProgress = window.electronAPI?.onInspectionProgress?.((progress) => {
      setTask('inspection', {
        id: progress.taskId,
        taskId: progress.taskId,
        deviceId: progress.deviceId,
        startedAt: progress.startedAt,
        status: 'running',
        progress
      });
    });
    const offInspectionDone = window.electronAPI?.onInspectionDone?.((result) => {
      const task = {
        id: result.taskId,
        taskId: result.taskId,
        deviceId: result.deviceId,
        startedAt: result.startedAt,
        status: result.cancelled ? 'cancelled' : result.ok ? 'success' : 'failed',
        progress: { percent: 100, message: result.cancelled ? tr("巡检已取消") : result.ok ? tr("巡检已完成") : tr("巡检失败") },
        result
      };
      setTask('inspection', task, true);
      if (!result.ok && !result.cancelled && result.deviceId) {
        showDeviceOperationError(result.deviceId, tr("设备巡检失败：{0}", { 0: result.error || tr("请打开巡检查看结果") }));
      }
    });
    const offReportProgress = window.electronAPI?.onPerfReportProgress?.((task) => {
      setTask('performanceReport', task);
    });
    const offReportDone = window.electronAPI?.onPerfReportDone?.((task) => {
      setTask('performanceReport', task, true);
      if (task?.result?.ok) showToast(tr("性能报告已生成：{0}", { 0: task.result.path }));
      else if (task?.result?.error) showToast(tr("性能报告生成失败：{0}", { 0: task.result.error }));
    });
    return () => {
      offInspectionProgress?.();
      offInspectionDone?.();
      offReportProgress?.();
      offReportDone?.();
      Object.values(backgroundTaskHideTimersRef.current).forEach(timer => {
        if (timer) clearTimeout(timer);
      });
      backgroundTaskHideTimersRef.current = {};
    };
  }, [showToast, showDeviceOperationError]);

  // 保存推送远程路径历史变化时自动持久化
  useEffect(() => {
    const savePushHistory = async () => {
      if (window.electronAPI && pushRemotePathHistory.length > 0) {
        await window.electronAPI.savePushRemotePathHistory(pushRemotePathHistory);
      }
    };
    savePushHistory();
  }, [pushRemotePathHistory]);

  // 获取应用版本号 + 主动查询是否需要显示更新说明
  // 使用拉取模式：渲染进程加载完成后主动调用 IPC 查询，避免事件推送丢失。
  // 同时保留 localStorage fallback：即使 main 进程时序或 IPC 异常，也能通过
  // localStorage.lastAppVersion 与当前版本的差异判断是否需要显示弹窗。
  useEffect(() => {
    if (languageSelectionPending) return undefined;
    let active = true;
    const fetchVersionAndChangelog = async () => {
      let currentVersion = '';
      if (window.electronAPI?.getVersion) {
        currentVersion = await window.electronAPI.getVersion();
        if (!active) return;
        setAppVersion(currentVersion);
      }

      let needsShow = false;
      let targetVersion = null;

      // 1. 优先使用 main 进程的 pendingChangelog 标志
      if (window.electronAPI?.checkChangelog) {
        try {
          const result = await window.electronAPI.checkChangelog();
          if (!active) return;
          if (result?.needsShow && result?.version) {
            needsShow = true;
            targetVersion = result.version;
          }
        } catch (e) {
          console.warn('[Changelog] checkChangelog 查询失败:', e);
        }
      }

      if (!active) return;

      // 2. fallback：localStorage 中记录的版本与当前版本不同
      const lastVersion = localStorage.getItem('lastAppVersion');
      if (!needsShow && currentVersion && lastVersion !== currentVersion) {
        needsShow = true;
        targetVersion = currentVersion;
      }

      if (needsShow && targetVersion) {
        const changelog = getChangelog(targetVersion);
        if (changelog) {
          setChangelogContent({ version: targetVersion, ...changelog });
          setShowChangelog(true);
        }
      }

      // 3. 更新 localStorage 中记录的版本
      if (currentVersion) {
        localStorage.setItem('lastAppVersion', currentVersion);
      }
    };
    void fetchVersionAndChangelog().catch(error => console.warn('[Changelog] Unable to read version information:', error));
    return () => { active = false; };
  }, [languageSelectionPending]);

  // Main-process state is authoritative, including checks while this page is hidden.
  useEffect(() => observeUpdaterState(window.electronAPI, setUpdaterState), []);

  // 自动更新开关变化时持久化 + 启动时自动检查
  useEffect(() => {
    localStorage.setItem('autoUpdateEnabled', autoUpdateEnabled ? 'true' : 'false');
  }, [autoUpdateEnabled]);

  // The main process owns the startup delay and two-hour timer across page changes.
  useEffect(() => {
    if (!window.electronAPI?.configureAutoUpdates) return;
    let active = true;
    Promise.resolve().then(() => { if (active) return window.electronAPI.configureAutoUpdates(autoUpdateEnabled); }).then(result => {
      if (active && !result?.success) setUpdaterState(previous => ({ ...previous, error: result?.error || tr('自动检查设置未能应用，请重试') }));
    }).catch(() => {
      if (active) setUpdaterState(previous => ({ ...previous, error: tr('自动检查设置未能应用，请重试') }));
    });
    return () => { active = false; };
  }, [autoUpdateEnabled]);

  const handleScreenRecordStart = async (deviceId, options = {}) => {
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.adbScreenRecordStart(deviceId, options);
        return res;
      }
      return { success: false, error: tr("录屏功能需要 Electron 环境") };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  const handleScreenRecordStop = async (deviceId) => {
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.adbScreenRecordStop(deviceId);
        return res;
      }
      return { success: false, error: tr("录屏功能需要 Electron 环境") };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  const handleStartScrcpy = async (deviceId, options) => {
    const loadingKey = `scrcpy_${deviceId}_${options?.binding?.generation}`;
    const request = { previousId: latestMirrors.current[deviceId]?.id };
    mirrorStarts.current.set(loadingKey, request);
    setOperationLoading(prev => ({ ...prev, [loadingKey]: request }));
    const stillCurrent = () => {
      if (mirrorStarts.current.get(loadingKey) !== request ||
          (options?.binding && !connectionIsCurrent(options.binding, devicesRef.current))) return false;
      const session = latestMirrors.current[deviceId];
      return !(session?.id !== request.previousId && session?.phase === 'exited' &&
        ['CLEAN_EXIT','WINDOW_CLOSED','USER_STOP'].includes(session.reason));
    };
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.startScrcpy(deviceId, scrcpySettings, options);
        if (!stillCurrent() || res?.closed) return;
        if (res?.success === false || res?.ok === false) throw new Error(res.error || tr('原生投屏未能启动。'));
      }
    } catch (err) {
      const session = latestMirrors.current[deviceId];
      const shownOnCard = session && session.id !== request.previousId &&
        (!options?.binding || session.generation === options.binding.generation) &&
        (session.phase === 'failed' || session.phase === 'exited');
      if (!shownOnCard && stillCurrent()) {
        showToast(tr("投屏启动失败: {0}", { 0: err.message }));
      }
    } finally {
      if (mirrorStarts.current.get(loadingKey) === request) mirrorStarts.current.delete(loadingKey);
      setOperationLoading(prev => {
        if (prev[loadingKey] !== request) return prev;
        const next = { ...prev };
        delete next[loadingKey];
        return next;
      });
    }
  };

  const handleExecuteCommand = async (deviceId, command, binding) => {
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.adbShell(deviceId, command, binding);
        return { success: res.success === true, output: res.output || '', error: res.error || '',
          cancelled: res.cancelled === true, timedOut: res.timedOut === true };
      } else {
        return { success: false, output: '', error: tr("终端功能需要 Electron 环境") };
      }
    } catch (err) {
      return { success: false, output: '', error: err.message || tr('未知错误') };
    }
  };

  // 保存终端命令到全局共享历史记录
  const handleSaveTerminalCommand = async (command, deviceId) => {
    const trimmedCmd = (command || '').trim();
    if (!trimmedCmd) return;
    const saveHistory = isHarmonyDevice(deviceId) ? setHarmonyTerminalCommandHistory : setTerminalCommandHistory;
    saveHistory(prev => {
      const filtered = prev.filter(c => c !== trimmedCmd);
      return [trimmedCmd, ...filtered].slice(0, 100);
    });
    if (window.electronAPI) {
      await window.electronAPI.saveTerminalCommand(isHarmonyDevice(deviceId) ? { command: trimmedCmd, deviceId } : trimmedCmd);
    }
  };

  // 清空终端命令历史记录
  const handleClearTerminalHistory = async (deviceId) => {
    showConfirm({
      title: tr("清空终端命令历史"),
      message: tr("确定清空所有已保存的终端命令吗？"),
      detail: tr("该操作只清除本机命令历史，不影响当前终端输出和设备数据。"),
      confirmLabel: tr("清空历史"),
      rememberKey: 'app.clearTerminalHistory',
      onConfirm: async () => {
        (isHarmonyDevice(deviceId) ? setHarmonyTerminalCommandHistory : setTerminalCommandHistory)([]);
        if (window.electronAPI) {
          await window.electronAPI.clearTerminalHistory({ deviceId });
        }
        showToast(tr("终端命令历史已清除"));
      }
    });
  };

  const handleScreenshot = async (deviceId) => {
    setOperationLoading(prev => ({ ...prev, [`screenshot_${deviceId}`]: true }));
    try {
      if (window.electronAPI) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        let saveDir = screenshotPath;
        if (!saveDir) {
          const userDataResult = await window.electronAPI.getUserDataPath();
          const baseDir = userDataResult.success ? userDataResult.path : '.';
          saveDir = `${baseDir}/screenshot`;
        }
        await window.electronAPI.ensureFolder(saveDir);
        const localPath = `${saveDir}/screenshot-${timestamp}-${crypto.randomUUID().slice(0, 8)}.png`;
        const pullRes = await window.electronAPI.adbScreenshot(deviceId, localPath);
        if (pullRes.success) {
          setLatestScreenshot({ path: pullRes.path || localPath, preview: pullRes.preview || '', deviceName: deviceNames[deviceId] || deviceId });
          if (pullRes.historyWarning) showToast(pullRes.historyWarning);
        } else {
          showDeviceFailure(deviceId, tr("截图保存失败: {0}", { 0: pullRes.error }));
        }
      } else {
        showToast(tr("截图功能需要 Electron 环境"));
      }
    } catch (err) {
      showDeviceFailure(deviceId, tr("截图错误: {0}", { 0: err.message }));
    } finally {
      setOperationLoading(prev => ({ ...prev, [`screenshot_${deviceId}`]: false }));
    }
  };

  const handleReboot = async (deviceId) => {
    confirmForDevice(deviceId, {
      title: tr("重启设备"),
      message: tr("确定重启设备 {0} 吗？", { 0: deviceId }),
      detail: tr("重启会中断当前投屏、日志抓取和未完成的设备操作。设备重新上线后可刷新列表继续使用。"),
      confirmLabel: tr("重启设备"),
      rememberKey: 'device.reboot',
      onConfirm: async binding => {
        setOperationLoading(prev => ({ ...prev, [`reboot_${deviceId}`]: true }));
        try {
          if (window.electronAPI) {
            const res = await window.electronAPI.adbReboot(deviceId, binding);
            if (res.success) {
              showToast(tr("设备正在重启..."));
              // 延迟多次刷新，确保设备重新上线后列表更新
              [3000, 6000, 10000, 15000, 20000].forEach(delay => setTimeout(() => fetchDevices(), delay));
            } else {
              showDeviceFailure(deviceId, tr("重启失败: {0}", { 0: res.error }));
            }
          } else {
            showToast(tr("重启功能需要 Electron 环境"));
          }
        } catch (err) {
          showDeviceFailure(deviceId, tr("重启失败: {0}", { 0: err.message }));
        } finally {
          setOperationLoading(prev => ({ ...prev, [`reboot_${deviceId}`]: false }));
        }
      }
    });
  };

  const handleRebootLoader = async (deviceId) => {
    confirmForDevice(deviceId, {
      title: tr("进入 Loader 模式"),
      message: tr("确定让设备 {0} 进入 loader 模式吗？", { 0: deviceId }),
      detail: tr("设备会断开当前 ADB 会话并进入刷机/引导模式；通常需要手动重启或刷机工具才能回到系统。"),
      confirmLabel: tr("进入 Loader"),
      rememberKey: 'device.rebootLoader',
      onConfirm: async binding => {
        setOperationLoading(prev => ({ ...prev, [`loader_${deviceId}`]: true }));
        try {
          if (window.electronAPI) {
            const res = await window.electronAPI.adbRebootLoader(deviceId, binding);
            if (res.success) {
              showToast(tr("设备正在进入loader模式..."));
              // 延迟多次刷新，确保设备状态变更后列表更新
              [3000, 6000, 10000, 15000, 20000].forEach(delay => setTimeout(() => fetchDevices(), delay));
            } else {
              showDeviceFailure(deviceId, tr("进入loader模式失败: {0}", { 0: res.error }));
            }
          } else {
            showToast(tr("Loader模式需要 Electron 环境"));
          }
        } catch (err) {
          showDeviceFailure(deviceId, tr("进入loader模式失败: {0}", { 0: err.message }));
        } finally {
          setOperationLoading(prev => ({ ...prev, [`loader_${deviceId}`]: false }));
        }
      }
    });
  };

  const handleUnlock = async (deviceId) => {
    confirmForDevice(deviceId, {
      title: tr("设备解锁 Unlock"),
      message: tr("即将对设备 {0} 执行 Unlock 解锁流程。", { 0: deviceId }),
      detail: tr("执行前必须先在开发者模式中打开 OEM 解锁。设备端可能需要手动确认解锁，解锁过程可能会清除设备数据。"),
      confirmLabel: tr("开始 Unlock"),
      rememberKey: 'device.unlock',
      onConfirm: async binding => {
        setOperationLoading(prev => ({ ...prev, [`unlock_${deviceId}`]: true }));
        try {
          if (window.electronAPI) {
            const res = await window.electronAPI.adbUnlock(deviceId, binding);
            if (res.success) {
              showToast(res.message || tr("Unlock 命令已执行，设备正在重启..."));
              // 延迟多次刷新，确保设备重启完成后列表更新
              [8000, 12000, 16000, 20000].forEach(delay => setTimeout(() => fetchDevices(), delay));
            } else {
              showDeviceFailure(deviceId, tr("Unlock 失败: {0}", { 0: res.error }));
            }
          } else {
            showToast(tr("Unlock 功能需要 Electron 环境"));
          }
        } catch (err) {
          showDeviceFailure(deviceId, tr("Unlock 执行失败: {0}", { 0: err.message }));
        } finally {
          setOperationLoading(prev => ({ ...prev, [`unlock_${deviceId}`]: false }));
        }
      }
    });
  };

  const handleRoot = async (deviceId) => {
    setOperationLoading(prev => ({ ...prev, [`root_${deviceId}`]: true }));
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.adbRoot(deviceId);
        if (res.success) {
          showToast(isHarmonyDevice(deviceId) ? res.message : tr("Root 成功！{0}", { 0: res.message }));
        } else {
          showDeviceFailure(deviceId, tr("Root 失败: {0}", { 0: res.error }));
        }
      } else {
        showToast(tr("Root 功能需要 Electron 环境"));
      }
    } catch (err) {
      showDeviceFailure(deviceId, tr("Root 执行失败: {0}", { 0: err.message }));
    } finally {
      setOperationLoading(prev => ({ ...prev, [`root_${deviceId}`]: false }));
    }
  };

  const handleRemount = async (deviceId) => {
    setOperationLoading(prev => ({ ...prev, [`remount_${deviceId}`]: true }));
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.adbRemount(deviceId);
        if (res.success) {
          showToast(isHarmonyDevice(deviceId) || res.rebootRequired ? res.message : tr("Remount 成功！{0}", { 0: res.message }));
        } else {
          showDeviceFailure(deviceId, tr("Remount 失败: {0}", { 0: res.error }));
        }
      } else {
        showToast(tr("Remount 功能需要 Electron 环境"));
      }
    } catch (err) {
      showDeviceFailure(deviceId, tr("Remount 执行失败: {0}", { 0: err.message }));
    } finally {
      setOperationLoading(prev => ({ ...prev, [`remount_${deviceId}`]: false }));
    }
  };

  const selectInstallApk = (deviceId, selectedPath) => {
    setApkInstallPaths(prev => ({ ...prev, [deviceId]: selectedPath }));
    setApkInstallResults(prev => ({ ...prev, [deviceId]: null }));
    const next = addRecentApk(recentApks, selectedPath);
    setRecentApks(next);
    if (!saveShortcutList(RECENT_APKS_KEY, next)) showToast(isHarmonyDevice(deviceId) ? tr('路径已选择，但最近应用包记录未能保存') : tr("路径已选择，但最近 APK 记录未能保存"));
  };

  const handleSelectApkFile = async (deviceId, forWhat) => {
    try {
      if (window.electronAPI) {
        const dialogOptions = {
          properties: ['openFile']
        };
        // 安装仅限 APK，推送支持所有文件
        if (forWhat === 'install') {
          dialogOptions.filters = [{ name: isHarmonyDevice(deviceId) ? 'HAP / HSP' : 'APK', extensions: applicationPackageExtensions(deviceId) }];
        } else {
          dialogOptions.filters = [{ name: tr("所有文件"), extensions: ['*'] }];
        }
        // 记住上次打开的文件夹路径
        if (lastSelectFolder) {
          dialogOptions.defaultPath = lastSelectFolder;
        }
        const result = await window.electronAPI.showOpenDialog(dialogOptions);
        if (!result.canceled && result.filePaths.length > 0) {
          // 记录选择的文件所在文件夹
          const selectedPath = result.filePaths[0];
          const folder = selectedPath.substring(0, selectedPath.lastIndexOf('\\') !== -1 ? selectedPath.lastIndexOf('\\') : selectedPath.lastIndexOf('/'));
          setLastSelectFolder(folder);
          if (forWhat === 'install') {
            selectInstallApk(deviceId, selectedPath);
          } else {
            setApkPushPaths(prev => ({ ...prev, [deviceId]: selectedPath }));
          }
        }
      } else {
        showToast(tr("选择文件功能需要 Electron 环境"));
      }
    } catch (err) {
      showToast(tr("选择文件失败: {0}", { 0: err.message }));
    }
  };

  const handleInstallApk = async (deviceId) => {
    const apkPath = apkInstallPaths[deviceId];
    if (!apkPath) {
      const message = isHarmonyDevice(deviceId) ? tr('请先选择一个 HAP/HSP 文件') : tr("请先选择一个 APK 文件");
      showToast(message);
      setApkInstallResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: isHarmonyDevice(deviceId) ? message : tr("安装失败：请先选择一个 APK 文件") } }));
      return;
    }
    setApkInstallResults(prev => ({ ...prev, [deviceId]: null }));
    setOperationLoading(prev => ({ ...prev, [`install_${deviceId}`]: true }));
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.adbInstall(deviceId, apkPath);
        if (res.success) {
          showToast(tr("安装成功！文件: {0}", { 0: apkPath }));
          setApkInstallResults(prev => ({ ...prev, [deviceId]: { status: 'success', message: tr("安装成功") } }));
        } else {
          showToast(tr("安装失败: {0}", { 0: res.error }));
          setApkInstallResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("安装失败：{0}", { 0: getOperationErrorMessage(res.error) }) } }));
        }
      } else {
        showToast(tr("安装功能需要 Electron 环境"));
        setApkInstallResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("安装失败：当前环境不支持安装功能") } }));
      }
    } catch (err) {
      showToast(tr("安装失败: {0}", { 0: err.message }));
      setApkInstallResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("安装失败：{0}", { 0: getOperationErrorMessage(err.message) }) } }));
    } finally {
      setOperationLoading(prev => ({ ...prev, [`install_${deviceId}`]: false }));
    }
  };

  const handlePushApk = async (deviceId, binding) => {
    const localPath = apkPushPaths[deviceId];
    const remotePath = apkPushRemotePaths[deviceId] !== undefined ? apkPushRemotePaths[deviceId] : deviceRemoteRoot(deviceId) + '/';
    if (!localPath) {
      showToast(tr("请先选择一个文件"));
      setApkPushResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("推送失败：请先选择一个文件") } }));
      return;
    }
    if (!remotePath) {
      showToast(tr("请输入远程路径"));
      setApkPushResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("推送失败：请输入远程路径") } }));
      return;
    }
    await runPushFile(deviceId, localPath, remotePath, binding);
  };

  const runPushFile = async (deviceId, localPath, remotePath, binding) => {
    setApkPushResults(prev => ({ ...prev, [deviceId]: null }));
    setOperationLoading(prev => ({ ...prev, [`push_${deviceId}`]: true }));
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.adbPush(deviceId, localPath, remotePath, binding);
        if (binding && !devicesRef.current.some(device => device.id === deviceId && device.generation === binding.generation)) return;
        if (res.success) {
          showToast(tr("推送成功！文件: {0} 目标: {1}", { 0: localPath, 1: remotePath }));
          setApkPushResults(prev => ({ ...prev, [deviceId]: { status: 'success', message: tr("推送成功") } }));
          // 推送成功后将远程路径加入历史记录
          setPushRemotePathHistory(prev => {
            const filtered = prev.filter(p => p !== remotePath);
            return [remotePath, ...filtered].slice(0, 10);
          });
        } else {
          showToast(tr("推送失败: {0}", { 0: res.error }));
          setApkPushResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("推送失败：{0}", { 0: getOperationErrorMessage(res.error) }) } }));
        }
      } else {
        showToast(tr("推送功能需要 Electron 环境"));
        setApkPushResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("推送失败：当前环境不支持推送功能") } }));
      }
    } catch (err) {
      showToast(tr("推送失败: {0}", { 0: err.message }));
      setApkPushResults(prev => ({ ...prev, [deviceId]: { status: 'error', message: tr("推送失败：{0}", { 0: getOperationErrorMessage(err.message) }) } }));
    } finally {
      setOperationLoading(prev => ({ ...prev, [`push_${deviceId}`]: false }));
    }
  };

  const handlePullFile = async (deviceId, remotePath) => {
    try {
      if (window.electronAPI) {
        setOperationLoading(prev => ({ ...prev, [`pull_${deviceId}_${remotePath}`]: true }));
        const fileName = remotePath.split('/').pop() || 'downloaded_file';
        const saveResult = await window.electronAPI.showSaveDialog({
          defaultPath: fileName,
          filters: [{ name: 'All Files', extensions: ['*'] }]
        });

        if (saveResult.canceled || !saveResult.filePath) {
          setOperationLoading(prev => ({ ...prev, [`pull_${deviceId}_${remotePath}`]: false }));
          return;
        }

        const res = await window.electronAPI.adbPull(deviceId, remotePath, saveResult.filePath);
        if (res.success) {
          showToast(res.message);
        } else {
          showToast(tr("拉取失败: {0}", { 0: res.error }));
        }
      } else {
        showToast(tr("拉取功能需要 Electron 环境"));
      }
    } catch (err) {
      showToast(tr("拉取失败: {0}", { 0: err.message }));
    } finally {
      setOperationLoading(prev => {
        const newState = { ...prev };
        Object.keys(newState).forEach(key => {
          if (key.startsWith(`pull_${deviceId}_`)) {
            newState[key] = false;
          }
        });
        return newState;
      });
    }
  };

  const connectDevice = async (address, historyEntry, { adbOnly = false, source } = {}) => {
    const target = address.trim();
    const key = historyEntry?.deviceId || target;
    if (!target || connectingAddressesRef.current.has(key)) return null;
    connectingAddressesRef.current.add(key);
    setConnectionResults(prev => ({ ...prev, [key]: { status: 'loading', address: target, message: tr("正在连接…") } }));
    try {
      const result = await connectWirelessDevice(target, {
        api: window.electronAPI, refreshDevices: fetchDevices, refreshHistory: () => refreshConnectionHistory(),
        historyEntry, adbOnly, source, onWarning: showToast, bindHistory:true
      });
      setConnectionResults(prev => ({ ...prev, [key]: { ...result, address: target, status: result.success ? 'success' : 'error' } }));
      if (!adbOnly) {
        showToast(result.message);
        if (result.success) setDeviceQuery('');
      }
      return result;
    } finally {
      connectingAddressesRef.current.delete(key);
    }
  };

  const connectFromWifiDetails = (address, source) => connectDevice(address, undefined, { adbOnly: true, source });

  const handleWifiConnect = async (e) => {
    e.preventDefault();
    if (isConnecting || !wifiIp.trim()) return;
    setIsConnecting(true);
    try {
      if ((await connectDevice(wifiIp))?.success) {
        setWifiIp('');
        setConnectionFormOpen(false);
      }
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async (deviceId) => {
    confirmForDevice(deviceId, {
      title: tr("断开设备连接"),
      message: tr("确定断开设备 {0} 吗？", { 0: deviceId }),
      detail: tr("断开后当前投屏、文件操作和终端命令都会失去目标设备。可重新插拔 USB 或重新发起 Wi-Fi 连接恢复。"),
      confirmLabel: tr("断开连接"),
      rememberKey: 'device.disconnect',
      onConfirm: async binding => {
        try {
          if (window.electronAPI) {
            const res = await window.electronAPI.adbDisconnect(deviceId, binding);
            if (res.success) {
              fetchDevices();
            } else {
              showToast(tr("断开连接失败: {0}", { 0: res.error }));
            }
          } else {
            showToast(tr("模拟断开设备: {0}", { 0: deviceId }));
            fetchDevices();
          }
        } catch (err) {
          showToast(tr("断开请求错误: {0}", { 0: err.message }));
        }
      }
    });
  };

  const handleDeviceNameChange = (deviceId, newName) => {
    if (newName) {
      setDeviceNames(prev => ({ ...prev, [deviceId]: newName }));
    } else {
      setDeviceNames(prev => {
        const updated = { ...prev };
        delete updated[deviceId];
        return updated;
      });
    }
  };

  const handleToggleDevicePin = (deviceId) => {
    try { setPinnedDeviceIds(togglePinnedDevice(deviceId)); }
    catch (failure) { showToast(tr("常用设备保存失败：{0}", { 0: failure.message })); }
  };

  const toggleChannelLink = assetKey => {
    const next = unlinked.includes(assetKey) ? unlinked.filter(key=>key!==assetKey) : [...unlinked,assetKey];
    setUnlinked(next);
    try { localStorage.setItem(UNLINKED_CHANNELS_KEY,JSON.stringify(next.filter(key=>key.startsWith('asset:')))); }
    catch { showToast(tr('关联设置仅在本次会话生效')); }
  };

  const t = theme || themes.default;
  const mainTitleBar = window.electronAPI?.initialMainTitleBar;
  const isDark = isDarkTheme(t);
  const missingOriginDevices = membershipOrigin?.devices.filter(origin => !devices.some(device => device.id === origin.id)) || [];
  const deviceCards = missingOriginDevices.length ? [...devices, ...missingOriginDevices.map(device => ({ ...device, status: 'offline' }))] : devices;
  const activeDevice = deviceCards.find(device => device.id === activeDeviceId);
  const hasOnlineDevice = devices.some(device => device.status === 'device');
  const hasConnectionRows = hasOnlineDevice || devices.some(device => device.status === 'unconfirmed');
  const showConnectionForm = connectionFormOpen || (!hasConnectionRows && !discoveryNotice.initial);
  const error = discoveryNotice.failure
    ? tr("设备状态刷新失败：{0}。已保留设备选择，请运行环境自检。", { 0: discoveryNotice.failure })
    : discoveryNotice.channels.length ? tr('{0} 探测未完成，已保留原设备选择。请等待自动刷新或运行环境自检。', { 0: discoveryNotice.channels.map(channel => channel.toUpperCase()).join(' / ') }) : '';
  const discoveryHint = discoveryNotice.adbIssue && ({
    TIMEOUT: tr('ADB 响应超时，正在自动重试。'),
    INVALID_INPUT: tr('ADB 返回的列表不完整，正在自动重试。'),
    NOT_FOUND: tr('未找到 ADB，请运行环境自检。'),
    ACCESS_DENIED: tr('ADB 访问受限，请运行环境自检。')
  }[discoveryNotice.adbIssue] || tr('ADB 连接异常，正在自动重试。'));
  const discoveryStatus = discoveryHint && tr('{0} 上次检查：{1}', {
    0: discoveryHint, 1: new Date(discoveryNotice.checkedAt).toLocaleTimeString(locale, {hour12:false})
  });
  const listPlaceholder = !deviceCards.length && (discoveryNotice.initial
    ? tr('正在读取设备列表…') : discoveryStatus ? tr('设备列表读取失败') : '');
  const membershipState = membershipReadState(vipStatus);
  const eligibleDevices = allowChannelGroups ? deviceCards : [activeDevice || deviceCards[0]].filter(Boolean);
  const displayRows = useMemo(() => discoveryNotice.initial && allowChannelGroups && !showEndpoints
    ? initialDeviceRows(eligibleDevices) : eligibleDevices, [discoveryNotice.initial,allowChannelGroups,showEndpoints,eligibleDevices]);
  const channelCards = useMemo(() => deviceChannelCards(displayRows, { activeId:activeDeviceId, names:deviceNames, groups:inventory.groups,
    preferred:preferredChannels,pinnedIds:pinnedDeviceIds,raw:showEndpoints,unlinked }),
    [displayRows,inventory.groups,activeDeviceId,deviceNames,preferredChannels,pinnedDeviceIds,showEndpoints,unlinked]);
  const visibleDevices = filterDeviceCards(channelCards, { query: deviceQuery, names: deviceNames, pinnedIds: pinnedDeviceIds });
  const lockedCount = deviceCards.length - eligibleDevices.length;
  const deviceCountsReady = (!discoveryNotice.initial || hasConnectionRows) && displayRows === eligibleDevices &&
    (!lockedCount || membershipState === 'ready');
  const settingsSectionClass = `min-w-0 rounded-2xl border p-4 lg:p-6 scroll-mt-24 ${t.card}`;
  const settingsNavShellClass = isDarkTheme(t)
    ? 'bg-[#181818]'
    : 'bg-slate-50';
  const openSettingsSection = (sectionId) => {
    if (sectionId === activeSettingsSection) return;
    setActiveSettingsSection(sectionId);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  };
  const openSettingsCategory = (category) => {
    if (category === activeSettingsCategory) return;
    setSearchDestination(previous => previous?.kind === 'settings' ? null : previous);
    setActiveSettingsCategory(category);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  };
  const currentChangelog = activeTab === 'settings' && activeSettingsCategory === 'version' && appVersion ? getChangelog(appVersion) : null;
  const settingsSections = useMemo(() => {
    void locale;
    return [
    { id: 'settings-commands', label: tr("快捷命令"), icon: ClipboardList },
    { id: 'settings-cast', label: tr("投屏"), icon: Smartphone },
    { id: 'settings-paths', label: tr("保存路径"), icon: Folder },
    { id: 'settings-appearance', label: tr("外观"), icon: Palette },
    { id: 'settings-agent', label: tr('AI 与 Agent'), icon: Star },
    { id: 'settings-data', label: tr("数据迁移"), icon: DownloadCloud },
    { id: 'settings-support', label: tr('支持与诊断'), icon: MessageSquare },
    { id: 'settings-danger', label: tr("高危操作"), icon: RotateCcw }
    ];
  }, [locale]);

  useEffect(() => {
    if (activeTab !== 'settings' || searchDestination?.kind !== 'settings'
      || settingsCategoryForSection(searchDestination.id) !== activeSettingsCategory
      || (activeSettingsCategory === 'software' && activeSettingsSection !== searchDestination.id)) return;
    const frame = requestAnimationFrame(() => {
      const field = searchDestination.field ? document.getElementById(searchDestination.field) : null;
      const target = field || document.getElementById(searchDestination.id);
      target?.scrollIntoView({ behavior: preferredScrollBehavior(), block: field ? 'center' : 'start' });
      field?.focus({ preventScroll: true });
      setSearchDestination(previous => previous?.requestId === searchDestination.requestId ? null : previous);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab, activeSettingsCategory, activeSettingsSection, searchDestination]);

  return (
    <Appearance.Provider value={isDark}>
    <MainWindowTitleBar theme={t} ready={customThemesLoaded || Object.hasOwn(themes, currentTheme)} />
    <div onDrop={dropFiles} onDragOver={event=>{if(event.dataTransfer.types.includes('Files'))event.preventDefault();}}
      data-palette={t === themes[effectiveThemeKey] ? effectiveThemeKey : undefined}
      data-workbench-tone={isDark ? 'dark' : 'light'} className={`workbench-shell ${mainTitleBar ? 'workbench-window-chrome' : ''} flex h-screen select-none ${isDarkTheme(t) ? 'bg-[#202124] text-[#E8EAED]' : 'bg-slate-50 text-slate-900'}`}>
      <AppMessageDialogHost theme={t} isDark={isDark} />
      <Suspense fallback={null}>
        <AiCopilot theme={t} activeTab={activeTab} onOpenWorkspace={item=>{
          if (item?.historyId) openAnalysis(item);
          else if (item?.handoffId) {setIncomingHandoffId(item.handoffId);setActiveTab('ai-workspace');}
        }}/>
      </Suspense>
      <DeskInspector theme={t} run={runGlobalCommand} showToast={showToast} deviceId={activeDeviceId} packageName={selectedApplication}/>
      <IdeBuildNotice isDark={isDark} showToast={showToast}/>
      <Suspense fallback={null}><DeskArchive theme={t} showToast={showToast}/></Suspense>
      <AiOutboundPreviewHost isDark={isDark} usageTarget={activeTab === 'ai-workspace' ? aiUsageTarget : null}
        usageHidden={activeTab === 'ai-workspace' && !aiUsageTarget} />
      {membershipOrigin?.open && <MembershipDialog feature={membershipOrigin.feature} capability={membershipOrigin.capability} theme={t}
        status={vipStatus} onRetry={refreshVipStatus} onActivated={activateMembership} onReturn={returnFromMembership} showToast={showToast} />}
      {reproductionTarget && <ReproductionDialog key={`${reproductionTarget.deviceId}:${reproductionTarget.sessionId || ''}`} theme={t} devices={devices}
        traceFocus={reproductionTarget} deviceId={reproductionTarget.deviceId} sessionId={reproductionTarget.sessionId} issue={reproductionTarget.issue}
        issueId={reproductionTarget.issueId} activeDeviceId={activeDeviceId} packageName={selectedApplication}
        idePackageName={reproductionTarget.packageName} ideProjectName={reproductionTarget.projectName}
        openIssue={id=>{setReproductionTarget(null);runGlobalCommand({destination:{kind:'issue',id}});}}
        onClose={() => setReproductionTarget(null)} />}
      {languageSelectionPending && <InitialLanguageDialog theme={t} isDark={isDark} />}
      {feedbackOpen && <FeedbackDialog theme={t} currentPage={activeTab} onClose={() => setFeedbackOpen(false)} />}
      {/* Toast 提示 */}
      {toast && (
        <div className="fixed top-4 left-1/2 transform -translate-x-1/2 z-50 px-4 py-2 bg-[#2D2F33] text-white rounded-lg shadow-lg text-sm">
          {tr(toast)}
        </div>
      )}
      {latestScreenshot && <ScreenshotResult key={latestScreenshot.path} screenshot={latestScreenshot} theme={t} onClose={() => setLatestScreenshot(null)} />}
      <GlobalCommandPalette
        device={devices.find(row=>row.id===activeDeviceId)}
        open={commandPaletteOpen}
        commands={globalCommands}
        loading={indexedSearch.loading}
        error={indexedSearch.error}
        theme={theme}
        onClose={() => setCommandPaletteOpen(false)}
        onRun={runGlobalCommand}
      />
      {/* 更新说明弹窗（版本升级后首次打开时显示，放在顶层确保任何页面都能弹出） */}
      {!languageSelectionPending && showChangelog && changelogContent && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
          <div className={`w-full max-w-lg max-h-[80vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${isDarkTheme(t) ? 'bg-[#2D2F33] border-[#3E4145]' : 'bg-white border-slate-200'}`}>
            <div className="relative px-6 py-5 bg-gradient-to-br from-cyan-500/20 via-purple-500/20 to-emerald-500/20 border-b border-[#3E4145]/50">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-cyan-500 to-emerald-500 flex items-center justify-center shadow-lg">
                  <DownloadCloud size={24} className="text-white" />
                </div>
                <div className="flex-1">
                  <h3 className={`text-lg font-bold ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-800'}`}>
                    {changelogContent.title}
                  </h3>
                  <p className={`text-xs mt-0.5 ${isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'}`}>{tr("发布日期：")}{changelogContent.date}
                  </p>
                </div>
                <button
                  onClick={() => setShowChangelog(false)}
                  aria-label={tr('关闭')}
                  className={`p-1.5 rounded-lg transition-colors ${isDarkTheme(t) ? 'text-[#9AA0A6] hover:bg-[#3E4145] hover:text-[#E8EAED]' : 'text-[#9AA0A6] hover:bg-slate-100 hover:text-slate-600'}`}
                >
                  <X size={20} />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2.5">
              {changelogContent.items.map((item, idx) => {
                const typeConfig = {
                  feature: { label: tr("新增"), color: isDarkTheme(t) ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' : 'bg-emerald-50 text-emerald-700 border-emerald-200' },
                  fix: { label: tr("修复"), color: isDarkTheme(t) ? 'bg-red-500/20 text-red-400 border-red-500/30' : 'bg-red-50 text-red-600 border-red-200' },
                  improve: { label: tr("优化"), color: isDarkTheme(t) ? 'bg-cyan-500/20 text-cyan-400 border-cyan-500/30' : 'bg-cyan-50 text-cyan-600 border-cyan-200' }
                };
                const cfg = typeConfig[item.type] || typeConfig.improve;
                return (
                  <div key={idx} className="flex items-center gap-3">
                    <span className={`inline-flex h-6 min-w-11 shrink-0 items-center justify-center px-2 text-[10px] leading-none font-semibold rounded border ${cfg.color}`}>
                      {cfg.label}
                    </span>
                    <span className={`text-sm leading-6 ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>
                      {item.text}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className={`px-6 py-4 border-t flex items-center justify-between gap-4 ${isDarkTheme(t) ? 'border-[#3E4145] bg-[#202124]/50' : 'border-slate-100 bg-slate-50'}`}>
              <span className={`min-w-0 flex-1 text-xs ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("感谢使用，如有问题请反馈")}</span>
              <button
                onClick={() => setShowChangelog(false)}
                className={`shrink-0 whitespace-nowrap px-5 py-2 text-sm font-medium rounded-lg transition-all active:scale-95 shadow-sm ${
                  isDarkTheme(t)
                    ? 'bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-600 hover:to-emerald-600 text-white'
                    : 'bg-gradient-to-r from-cyan-600 to-emerald-600 hover:from-cyan-700 hover:to-emerald-700 text-white'
                }`}
              >{tr("知道了")}</button>
            </div>
          </div>
        </div>
      )}
      <DangerConfirmModal
        open={!!confirmModal}
        theme={theme}
        title={confirmModal?.title}
        message={confirmModal?.message}
        detail={confirmModal?.detail}
        bullets={confirmModal?.bullets || []}
        confirmLabel={confirmModal?.confirmLabel || tr("确定")}
        cancelLabel={confirmModal?.cancelLabel || tr("取消")}
        tone={confirmModal?.tone || 'danger'}
        loading={confirmLoading}
        rememberChoice={!!confirmModal?.rememberChoice}
        rememberLabel={confirmModal?.rememberLabel || tr("下次不再提示")}
        onRememberChoiceChange={confirmModal?.rememberKey ? (checked) => {
          setConfirmModal(prev => prev ? { ...prev, rememberChoice: checked } : prev);
        } : undefined}
        onCancel={() => setConfirmModal(null)}
        onConfirm={runConfirmModal}
      />

      {/* 更新安装确认对话框（带加载条） */}
      {updateInstallModal && (updaterState.downloaded || updateInstalling) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className={`p-6 rounded-xl shadow-2xl max-w-sm w-full mx-4 ${isDarkTheme(t) ? 'bg-[#2D2F33]' : 'bg-white'}`}>
            {!updateInstalling ? (
              <>
                <div className="flex items-center gap-3 mb-4">
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center ${isDarkTheme(t) ? 'bg-emerald-500/20' : 'bg-emerald-100'}`}>
                    <DownloadCloud size={20} className="text-emerald-500" />
                  </div>
                  <div>
                    <h3 className={`text-base font-semibold ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-800'}`}>{tr("安装更新并重启")}</h3>
                    <p className={`text-xs ${isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-slate-500'}`}>{tr("新版本 v")}{updaterState.info?.version || tr("未知")}{tr(" 已准备就绪")}</p>
                  </div>
                </div>
                <p className={`mb-5 text-sm ${isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-slate-600'}`}>{tr("安装过程中应用将自动关闭并重启，请确保已保存所有操作。是否立即安装？")}</p>
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setUpdateInstallModal(false)}
                    className={`px-4 py-2 text-sm rounded-lg transition-colors ${isDarkTheme(t) ? 'bg-[#3E4145] text-[#E8EAED] hover:bg-slate-600' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
                  >{tr("稍后")}</button>
                  <button
                    disabled={updateActionBusy}
                    onClick={handleInstallUpdate}
                    className="wb-btn wb-primary"
                  >
                    <RefreshCw size={14} />{tr("安装并重启")}</button>
                </div>
              </>
            ) : (
              <ProgressCard title={updaterInstallLabel(updaterState.installPhase)} />
            )}
          </div>
        </div>
      )}
      {environmentCheckModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4 py-6"
          onClick={() => setEnvironmentCheckModalOpen(false)}
        >
          <div
            className={`flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border shadow-2xl ${isDarkTheme(t) ? 'bg-[#202124] border-[#3E4145]' : 'bg-slate-50 border-slate-200'}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className={`flex items-center justify-between gap-4 border-b px-6 py-4 ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-200'}`}>
              <div>
                <h3 className={`text-lg font-semibold ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-800'}`}>{tr("环境自检")}</h3>
                <p className={`mt-1 text-sm ${isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'}`}>{tr("检查 ADB、scrcpy 和设备授权状态")}</p>
              </div>
              <button
                type="button"
                onClick={() => setEnvironmentCheckModalOpen(false)}
                className={`rounded-lg p-2 transition-colors ${isDarkTheme(t) ? 'text-[#9AA0A6] hover:bg-[#3E4145] hover:text-[#E8EAED]' : 'text-slate-500 hover:bg-slate-200 hover:text-slate-700'}`}
                aria-label={tr("关闭环境自检")}
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              <EnvironmentCheckWizard
                devices={devices}
                activeDeviceId={activeDeviceId}
                onActiveDeviceChange={chooseDevice}
                theme={theme}
                showToast={showToast}
                onRefreshDevices={event => event?.type === 'click' ? refreshDevicesManually() : fetchDevices()}
              />
            </div>
          </div>
        </div>
      )}
      {/* Sidebar */}
      <WorkbenchSidebar activeTab={activeTab} activeCenter={activeCenter?.id || ''} locale={locale} primary={t.primary}
        brandIcon={brandIcon} onNavigate={navigateSidebar} onIntent={destination => warmWorkbenchPage(centerPage(destination, rememberedCenterPages.current ?? readWorkbenchCenterPages()) || destination)} onFeedback={() => setFeedbackOpen(true)}
        renderStatus={rail => <>
        <BackgroundTaskStack devices={devices} onRetryMirror={handleStartScrcpy}
          rail={rail}
          theme={t}
          isDark={isDark}
          tasks={buildSidebarBackgroundTasks(backgroundTasks)}
          showToast={showToast}
          onNavigateConnection={target => {
            if (target === 'ssh') { setActiveTab('ssh'); return; }
            if (['rs232', 'terminal', 'ip-control'].includes(target)) setSerialNavigation({ mode: target });
            setActiveTab('serial');
          }}
          onOpen={(tab, deviceId, id, turnId) => {
            if (tab === 'ide') {
              window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{buildId:id,retry:turnId==='retry'}}));
              return;
            }
            if (tab === 'ai-workspace' && id) {
              if (turnId) setIncomingReportRef({ caseId: id, turnId, requestId: crypto.randomUUID() });
              setAiWorkspaceModeRequest({ caseId: id });
              setActiveTab(tab);
              return;
            }
            if (tab === 'reproduction') { setReproductionTarget({ deviceId: deviceId || '', sessionId: id || '' }); return; }
            if (tab === 'logs') { void window.electronAPI?.logAnalyzerOpen?.({ deviceId }).catch(error => showToast(error.message)); return; }
            if (tab === 'tasks') { if (deviceId) chooseDevice(deviceId); openTaskRun(id || ''); return; }
            if (tab === 'quality') setIncomingGuardId(id ? { id, requestId: crypto.randomUUID() } : null);
            if (deviceId && !(tab === 'quality' && id)) chooseDevice(deviceId);
            setActiveTab(tab);
          }}
        />
          {updaterState.downloaded && (
            <WorkbenchSidebarButton
              label={tr("新版本 v{0} 已就绪，点击安装并重启", { 0: updaterState.info?.version || '' })}
              showHint={rail}
              disabled={updateActionBusy}
              onClick={() => { if (!manualUpdateCheckRef.current && !updateActionBusy) setUpdateInstallModal(true); }}
              className={`relative flex w-full min-h-9 items-center rounded-lg bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25 disabled:opacity-50 ${rail ? 'justify-center' : 'gap-2 px-2'}`}
            >
              <DownloadCloud size={18} aria-hidden="true" />
              {!rail && <span className="min-w-0 break-words text-left text-xs">{tr("新版本已就绪")} · v{updaterState.info?.version || tr("未知")}</span>}
            </WorkbenchSidebarButton>
          )}
        </>} />

      {/* Main Content */}
      <WorkbenchDock dark={isDark} devices={channelCards} names={deviceNames} run={runGlobalCommand} active={activeTab} onSplit={setSplit}/>
      <div className="workbench-main flex-1 flex flex-col pt-5 h-screen overflow-hidden">
        {/* Header */}
        <header className={`px-4 lg:px-6 xl:px-8 pb-3 border-b flex flex-wrap justify-between items-center gap-3 sticky top-0 z-10 ${isDark ? 'bg-[#202124]/90 border-[#3E4145]' : 'bg-slate-50 border-slate-200'}`}>
          <div className="workbench-header-title" style={{ flex: '1 1 18rem', minWidth: 'min(100%, 18rem)' }}>
            {/* 性能监控 Tab 标题与描述 */}
            <h2 className={`text-xl font-bold ${isDark ? 'text-[#E8EAED]' : 'text-slate-800'}`}>
              {activeCenter?.title || (activeTab === 'ide' ? tr('开发调试') : activeTab === 'home' ? tr('工作台') : activeTab === 'devices' ? tr("已连接设备") : activeTab === 'firmware' ? tr('固件刷机') : activeTab === 'serial' ? tr("串口 / RS232") : activeTab === 'ssh' ? tr("SSH 工作区") : activeTab === 'history' ? tr("连接历史") : activeTab === 'member' ? tr("会员中心") : activeTab === 'settings' ? tr('偏好设置') : tr("全局设置"))}
            </h2>
            {activeTab === 'devices' && <p role="status" className={`text-xs mt-1 ${discoveryStatus ? (isDark ? 'text-amber-300' : 'text-amber-700') : t.textMuted}`}>{discoveryStatus || tr("每 5 秒自动刷新 · 当前设备断开后自动选用在线设备")}</p>}
            {activeTab === 'serial' && <p className={`text-xs mt-1 ${t.textMuted}`}>{tr('通过串口或网络连接设备，收发调试数据。')}</p>}
            {activeTab === 'ssh' && <p className={`text-xs mt-1 ${t.textMuted}`}>{tr("多台主机 · 多个终端 · 文件与终端同屏操作")}</p>}
            {activeTab === 'ai-tools' && <p className={`text-xs mt-1 ${t.textMuted}`}>{tr("供应商配置 · 额度查询 · 安全切换与恢复")}</p>}
          </div>

          <div className="workbench-top-tools">
            <div className={`workbench-global-tools ${t.textMuted}`}>
              {toolsEnabled && activeTab !== 'ai-tools' && <button type="button" title={tr('切换卓控台模型')} aria-label={tr('切换卓控台模型')}
                className="workbench-tool-icon" onClick={() => setQuickModel(true)}><BrainCircuit size={17}/></button>}
              {quickModel && toolsEnabled && <Suspense fallback={null}><AiQuickModel theme={t} onRequest={requestAiTools}
                showToast={showToast} onClose={()=>setQuickModel(false)}/></Suspense>}
              <button type="button" onClick={() => setCommandPaletteOpen(true)} title={tr('搜索功能、设置和报告')}
                aria-label={tr('搜索功能、设置和报告')} className="workbench-tool-icon"><Search size={17} /></button>
              <WorkbenchWorksets theme={t} devices={devices} deviceId={activeDeviceId} packageName={selectedApplication} page={activeTab} onRestore={restoreWorkset}
                renderTarget={deviceCards.length > 0 && ['devices', 'troubleshoot', 'quality', 'tasks', 'performance', 'perfetto', 'artifacts'].includes(activeTab)
                  ? close => <WorkbenchContextBar devices={deviceCards} activeDevice={activeDevice} deviceNames={deviceNames} onDeviceChange={chooseDevice}
                      listPlaceholder={listPlaceholder} packageName={selectedApplication} onApplicationChange={chooseApplication}
                      theme={t} onEnvironment={() => { close(); setEnvironmentCheckModalOpen(true); }} />
                  : undefined} />
              <DiagnosticCaptureButton theme={t} open={diagnosticOpen} onOpenChange={setDiagnosticOpen} />
              <button type="button" aria-label={tr('组合工作区')} title={tr('组合工作区')} className="workbench-tool-icon"
                onClick={()=>window.dispatchEvent(new Event('desk:toggle'))}><Columns2 size={17}/></button>
            </div>
            <div className="workbench-device-tools" data-visible={activeTab==='devices'}>
              <Suspense fallback={null}><DeviceStudio visible={activeTab==='devices'} devices={channelCards} names={deviceNames} mirrorSettings={scrcpySettings}
              activeId={activeDeviceId} theme={t} onSelect={chooseDevice} showToast={showToast} /></Suspense>
              {activeTab === 'devices' && <>
                <button type="button" className="workbench-device-tool" title={tr('环境自检')} aria-label={tr('环境自检')}
                  onClick={() => setEnvironmentCheckModalOpen(true)}>
                  <ClipboardCheck size={17} /><span>{tr('环境自检')}</span>
                </button>
                <button type="button" onClick={refreshDevicesManually} disabled={loading} title={tr('刷新')} aria-label={tr('刷新')}
                  className={`workbench-device-refresh disabled:opacity-50 ${t.button.primary}`}>
                  <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /><span>{tr('刷新')}</span>
                </button>
              </>}
            </div>
          </div>
          <LanguageLoadNotice />
          {centerTabs && <div className="w-full min-w-0"><WorkbenchCenterTabs center={centerTabs} activeTab={currentCenterTab} onIntent={warmWorkbenchPage} onChange={page => {
            if (page === 'ai-analysis' || page === 'ai-task') {
              const mode = page === 'ai-task' ? 'task' : 'analysis';
              setAiWorkspaceMode(mode);
              setAiWorkspaceModeRequest({ mode });
              selectCenterLeaf('ai-workspace');
            } else selectCenterLeaf(page);
          }} theme={t} /></div>}
        </header>

        {/* Content Area */}
        <main ref={mainRef} className="flex-1 overflow-y-auto p-4 lg:p-6 xl:p-8">
          {taskRepair && ['serial','devices'].includes(activeTab) && <button type="button" data-task-repair-return onClick={() => setActiveTab('tasks')}
            className={`mb-3 inline-flex max-w-full items-center gap-2 rounded-lg px-3 py-2 text-sm ${t.button.secondary}`}>
            <ArrowLeft size={15} aria-hidden="true" /><span className="truncate">{tr('返回运行前检查：{0}', { 0: taskRepair.name })}</span>
          </button>}
          <div id={activeCenter ? 'workbench-center-panel' : undefined} role={activeCenter ? 'tabpanel' : undefined}
            aria-labelledby={activeCenter ? `workbench-center-tab-${currentCenterTab}` : undefined} tabIndex={activeCenter ? 0 : undefined}>
          {(activeTab==='ide'||ideRequest)&&<div hidden={activeTab!=='ide'} className="ide-page-host">
            <Suspense fallback={<Loader2 className="animate-spin"/>}>
              <DeskIde key={ideRequest?.key||'workspace'} context={ideRequest||undefined} active={activeTab==='ide'}
                theme={t} devices={channelCards} deviceId={activeDeviceId} packageName={selectedApplication}
                run={runGlobalCommand} showToast={showToast} close={()=>setActiveTab('home')}/>
            </Suspense>
          </div>}
          <DockPage target={sideFor('home')}>
          {(activeTab === 'home' || sideFor('home') !== null) && <Suspense fallback={<Loader2 className="animate-spin" />}>
            <WorkbenchHome theme={t} devices={channelCards} names={deviceNames} activeDeviceId={activeDeviceId}
              restore={restoreEntry}
              packageName={selectedApplication} applicationMemory={applicationMemory} request={deskRequest} run={runGlobalCommand} showToast={showToast}
              onLogOpened={requestId=>setDeskRequest(previous=>previous?.requestId===requestId?null:previous)}
              capture={(id,issue)=>setReproductionTarget({deviceId:id,sessionId:'',issue})}/>
          </Suspense>}
          {activeTab === 'devices' && mirrorStateError && <p role="status" className="mb-3 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-amber-600">{tr(mirrorStateError)}</p>}
          {workspaceSaveError && <div role="status" className={`mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/25 p-3 text-xs ${t.textMuted}`}><span className="min-w-0 flex-1 break-words">{tr(workspaceSaveError)}</span><button type="button" onClick={retryWorkspaceSave} className="text-emerald-500 underline">{tr('重试保存界面设置')}</button></div>}
          {applicationSaveError && <div role="status" className={`mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/25 p-3 text-xs ${t.textMuted}`}><span className="min-w-0 flex-1 break-words">{tr(applicationSaveError)}</span><button type="button" onClick={retryApplicationSave} className="text-emerald-500 underline">{tr('重试保存应用选择')}</button></div>}
          {worksetNotice && <div role="status" className={`mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/25 p-3 text-xs ${t.textMuted}`}><span className="min-w-0 flex-1 break-words">{tr(worksetNotice)}</span><button type="button" onClick={() => setWorksetNotice('')} aria-label={tr('关闭')} className="rounded p-1 hover:bg-slate-500/10"><X size={14} /></button></div>}
          {error && !['serial', 'ssh', 'firmware', 'settings'].includes(activeTab) && (
            <div role="status" data-device-discovery-warning="" className={`p-4 rounded-lg mb-6 border flex flex-wrap items-center justify-between gap-3 ${isDarkTheme(t) ? 'bg-red-900/30 text-red-400 border-red-800' : 'bg-red-50 text-red-600 border-red-200'}`}>
              <span>{error}</span>
              {!environmentCheckModalOpen && <button type="button" onClick={() => setEnvironmentCheckModalOpen(true)} className="underline underline-offset-2">{tr("环境自检")}</button>}
            </div>
          )}

          </DockPage>
          <DockPage target={sideFor('devices')}>
          {(activeTab === 'devices' || sideFor('devices') !== null) && (
            <>
              {/* Wi-Fi Connect Section */}
              <div className={`mb-4 rounded-xl border shadow-sm ${showConnectionForm ? 'p-4' : 'px-4 py-2.5'} ${isDarkTheme(t) ? 'bg-slate-800/80 border-[#3E4145]' : 'bg-white border-slate-200'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className={`text-sm font-semibold flex items-center gap-2 whitespace-nowrap ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-800'}`}>
                      <Wifi size={17} className="text-emerald-500" />
                      {hasConnectionRows || discoveryNotice.initial ? tr("设备连接") : tr("连接第一台设备")}
                    </h3>
                    {!showConnectionForm && deviceCountsReady && <span className={`text-xs ${t.textMuted}`}>{channelCards.filter(device => device.status === 'device').length}{tr(" 台在线")}</span>}
                    {allowChannelGroups && eligibleDevices.length>1 && <button type="button" aria-pressed={showEndpoints}
                      onClick={()=>setShowEndpoints(value=>!value)} className={`rounded-lg border px-2.5 py-1.5 text-xs ${t.button.secondary}`}>
                      {showEndpoints ? tr('按设备查看') : tr('查看 {0} 条连接',{0:eligibleDevices.length})}
                    </button>}
                  </div>
                  <div className="workbench-toolbar-actions">
                    <button
                      type="button"
                      onClick={() => setActiveTab('history')}
                      title={tr("查看无线连接历史")}
                      className={`inline-flex w-fit items-center gap-2 px-3 py-1.5 rounded-lg border text-sm font-medium transition-colors ${isDarkTheme(t) ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-slate-100'}`}
                    >
                      <History size={16} />
                      <span>{tr("连接历史")}</span>
                      <span className={`px-1.5 py-0.5 rounded-full text-[11px] leading-none ${isDarkTheme(t) ? 'bg-[#3E4145] text-[#BDC1C6]' : 'bg-slate-100 text-slate-500'}`}>
                        {connectionHistory.length}
                      </span>
                    </button>
                    {(hasConnectionRows || discoveryNotice.initial) && <button
                      type="button"
                      aria-expanded={showConnectionForm}
                      aria-controls="wireless-connection-form"
                      onClick={() => setConnectionFormOpen(prev => !prev)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm ${t.button.secondary}`}
                    >{showConnectionForm ? tr("收起") : tr("连接设备")}</button>}
                  </div>
                </div>
                {showConnectionForm && <div id="wireless-connection-form" className="mt-3 flex flex-col gap-3 xl:flex-row xl:items-center">
                <p className={`min-w-0 flex-1 text-xs leading-relaxed ${t.textMuted}`}>{hasOnlineDevice ? tr("通过 Wi-Fi 连接另一台设备。") : tr("USB：连接设备并开启 USB 调试；Wi-Fi：输入设备的 IP 地址和端口。")}<span className="block">{tr("地址示例：192.168.1.100:5555")}</span></p>
                <form onSubmit={handleWifiConnect} className="workbench-wireless-form">
                  <input
                    type="text"
                    value={wifiIp}
                    onChange={(e) => setWifiIp(e.target.value)}
                    placeholder={tr("IP 地址:端口")}
                    aria-label={tr("Wi-Fi 设备地址")}
                    className="wb-field min-w-0 flex-1 xl:w-64"
                  />
                  <button
                    type="submit"
                    disabled={isConnecting || !wifiIp.trim()}
                    className={`px-6 py-2 rounded-lg font-medium transition-colors whitespace-nowrap ${t.button.primary} disabled:opacity-50`}
                  >
                    {isConnecting ? tr("连接中...") : tr("连接")}
                  </button>
                </form>
                </div>}
                {showConnectionForm && recentWirelessEntries(connectionHistory).length > 0 && <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className={`text-xs ${t.textMuted}`}>{tr('最近连接')}</span>
                  {recentWirelessEntries(connectionHistory).map(entry => {
                    const address = historyConnectionAddress(entry), state = connectionResults[entry.deviceId];
                    return <button type="button" key={entry.deviceId} disabled={state?.status === 'loading'}
                      onClick={() => { setWifiIp(address); void connectDevice(address, entry); }}
                      title={`${entry.deviceName || address} · ${platformLabel(entry.deviceId)} · ${entry.deviceId}`}
                      className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs disabled:opacity-40 ${t.button.secondary}`}>
                      {state?.status === 'loading' ? <Loader2 size={12} className="animate-spin" /> : <History size={12} />}<span className="truncate">{address}</span><span className={t.textMuted}>{platformLabel(entry.deviceId)}</span>
                    </button>;
                  })}
                  {recentWirelessEntries(connectionHistory).some(entry => connectionResults[entry.deviceId]?.status === 'error') && <p role="alert" className="w-full break-words text-xs text-red-500">{recentWirelessEntries(connectionHistory).filter(entry => connectionResults[entry.deviceId]?.status === 'error').map(entry => connectionResults[entry.deviceId].message).join(' · ')}</p>}
                </div>}
              </div>

              {(devices.length > 0 || deviceQuery) && <div className="mb-4 flex flex-wrap items-center gap-3">
                <div className="desk-device-filter relative min-w-0 flex-1 sm:max-w-md">
                  <Search size={16} className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 ${t.textMuted}`} />
                  <input
                    type="search"
                    aria-label={tr("搜索设备")}
                    value={deviceQuery}
                    maxLength={300}
                    onChange={event => setDeviceQuery(event.target.value)}
                    placeholder={tr("搜索设备名称、型号、序列号或 IP")}
                    className={`w-full rounded-lg border py-2 pl-9 pr-9 text-sm outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 [&::-webkit-search-cancel-button]:hidden ${t.input}`}
                  />
                  {deviceQuery && <button type="button" aria-label={tr("清空设备搜索")} title={tr("清空搜索")} onClick={() => setDeviceQuery('')} className={`absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 ${t.textMuted}`}><X size={15} /></button>}
                </div>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
                  {deviceCountsReady && <span className={`inline-flex items-center gap-1.5 text-xs ${t.textMuted}`}><Star size={13} />{tr("常用设备优先 · ")}{visibleDevices.length} / {channelCards.length}{tr(" 台")}</span>}
                  <div role="group" aria-label={tr('设备卡片视图')} className={`inline-flex shrink-0 rounded-lg border p-1 ${t.card}`}>
                    {[['full', tr('完整视图')], ['compact', tr('紧凑视图')], ['smart', tr('智能视图')]].map(([value, label]) => <button type="button" key={value} aria-pressed={deviceCardDensity === value} onClick={() => setDeviceCardDensity(value)} className="wb-btn wb-compact wb-ghost">{label}</button>)}
                  </div>
                </div>
              </div>}
              <div className="workbench-device-grid"><div className="workbench-device-list">
                {listPlaceholder && !error ? (
                  <div className={`col-span-full flex flex-col items-center justify-center gap-3 py-20 text-sm ${t.textMuted}`} role="status">
                    {discoveryNotice.initial || loading
                      ? <Loader2 className="animate-spin text-emerald-500" size={30} aria-hidden="true" />
                      : <AlertCircle className="text-amber-500" size={30} aria-hidden="true" />}
                    <p>{loading ? tr('正在读取设备列表…') : listPlaceholder}</p>
                    {discoveryStatus && !loading && <button type="button" onClick={() => setEnvironmentCheckModalOpen(true)}
                      className={`rounded-lg px-3 py-2 ${t.button.secondary}`}>{tr('打开环境自检')}</button>}
                  </div>
                ) : deviceCards.length === 0 && !loading && !error ? (
                  <div className={`col-span-full flex flex-col items-center justify-center py-20 ${isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#9AA0A6]'}`}>
                    <Smartphone size={48} className={`mb-4 opacity-50 ${t.primary === 'cyan' || t.primary === 'blue' ? 'text-cyan-400' : t.primary === 'pink' ? 'text-pink-400' : t.primary === 'green' ? 'text-green-400' : t.primary === 'orange' ? 'text-orange-400' : 'text-emerald-400'}`} />
                    <p className="text-lg">{tr("未发现设备")}</p>
                    <p className="text-sm">{tr("请确保已开启 USB 调试并连接设备")}</p>
                  </div>
                ) : (
                  <>
                    {deviceCountsReady && deviceQuery.trim() && visibleDevices.length === 0 && <div className={`col-span-full rounded-xl border border-dashed p-8 text-center ${t.textMuted}`}>
                      <Search size={24} className="mx-auto mb-3 opacity-60" />
                      <p className="text-sm font-medium">{tr("没有匹配的设备")}</p>
                      <p className="mt-1 text-xs">{tr("试试设备名称、型号、序列号或 IP。搜索不会改变当前设备选择。")}</p>
                      <button type="button" onClick={() => setDeviceQuery('')} className={`mt-3 rounded-lg border px-3 py-1.5 text-xs ${t.button.secondary}`}>{tr("清空搜索")}</button>
                    </div>}
                    {visibleDevices.map(device => {
                      const listing = directoryListing(apkDirectories, device);
                      return <DeviceCard
                      deviceCardDensity={deviceCardDensity}
                      onOpenReproduction={id => setReproductionTarget({ deviceId: id, sessionId: '' })}
                      key={JSON.stringify([device.id, device.generation])}
                      device={device}
                      isActive={device.id === activeDeviceId}
                      isPinned={device.assetPinned ?? pinnedDeviceIds.includes(device.id)}
                      onTogglePin={() => handleToggleDevicePin(device.pinKey || device.id)}
                      onSelectChannel={id => {
                        setPreferredChannels(previous=>({...previous,[device.assetKey]:id}));
                        chooseDevice(id);
                      }}
                      onToggleChannelLink={()=>toggleChannelLink(device.assetKey)}
                      onSelectDevice={() => chooseDevice(device.id)}
                      onEnvironmentCheck={() => {
                        chooseDevice(device.id);
                        setEnvironmentCheckModalOpen(true);
                      }}
                      onInspectApplication={inspectApplication}
                      onViewApplicationLogs={viewApplicationLogs}
                      operationError={deviceOperationErrors[device.id]}
                      onDismissOperationError={() => dismissDeviceOperationError(device.id)}
                      deviceName={device.assetName || deviceNames[device.id]}
                      onNameChange={(id,name) => handleDeviceNameChange(device.profileKey || id, name)}
                      onConnectNetworkAdb={connectFromWifiDetails}
                      onStart={() => handleStartScrcpy(device.id, { binding:connectionTarget(device) })}
                      mirrorSession={dismissedMirrorSessions[device.id] === mirrorSessions[device.id]?.id ? null : mirrorSessions[device.id]}
                      onDismissMirrorStatus={id => setDismissedMirrorSessions(previous => ({ ...previous, [device.id]: id }))}
                      onRetryMirror={mode => handleStartScrcpy(device.id, { profileMode: mode, binding:connectionTarget(device) })}
                      onMirrorDiagnostics={() => setDiagnosticOpen(true)}
                      onScreenshot={() => handleScreenshot(device.id)}
                      onScreenRecordStart={handleScreenRecordStart}
                      onScreenRecordStop={(deviceId) => handleScreenRecordStop(deviceId)}
                      onReboot={() => handleReboot(device.id)}
                      onRebootLoader={() => handleRebootLoader(device.id)}
                      onUnlock={() => handleUnlock(device.id)}
                      onRoot={() => handleRoot(device.id)}
                      onRemount={() => handleRemount(device.id)}
                      onDisconnect={id => handleDisconnect(typeof id==='string' ? id : device.id)}
                      showApkManager={expandedDeviceIds.has(device.id)}
                      onApkManager={() => {
                        setExpandedDeviceIds(prev => {
                          const next = new Set(prev);
                          if (next.has(device.id)) {
                            next.delete(device.id);
                          } else {
                            next.add(device.id);
                          }
                          return next;
                        });
                      }}
                      onSelectApkForInstall={() => handleSelectApkFile(device.id, 'install')}
                      recentApks={recentApks}
                      onSelectRecentApk={(path) => selectInstallApk(device.id, path)}
                      onSelectApkForPush={() => handleSelectApkFile(device.id, 'push')}
                      onInstallApk={() => handleInstallApk(device.id)}
                      onPushApk={() => handlePushApk(device.id, connectionTarget(device))}
                      onBrowsePath={(path) => handleBrowseApk(device, path)}
                      onPullFile={(path) => handlePullFile(device.id, path)}
                      onPushPathChange={(path) => setApkPushRemotePaths(prev => ({ ...prev, [device.id]: path }))}
                      onPushLocalPathChange={(path) => setApkPushPaths(prev => ({ ...prev, [device.id]: path }))}
                      onInstallPathChange={(path) => setApkInstallPaths(prev => ({ ...prev, [device.id]: path }))}
                      showToast={showToast}
                      apkInstallPath={apkInstallPaths[device.id] ?? ''}
                      apkPushPath={apkPushPaths[device.id] ?? ''}
                      apkInstallResult={apkInstallResults[device.id] ?? null}
                      apkPushResult={apkPushResults[device.id] ?? null}
                      apkPushRemotePath={apkPushRemotePaths[device.id] !== undefined ? apkPushRemotePaths[device.id] : deviceRemoteRoot(device) + '/'}
                      pushRemotePathHistory={pushRemotePathHistory}
                      apkBrowserPath={listing.path ?? deviceRemoteRoot(device)}
                      apkBrowserItems={listing.items}
                      apkBrowserLoading={listing.loading === true}
                      apkBrowserLoaded={listing.loaded === true}
                      apkBrowserError={listing.error || ''}
                      operationLoading={operationLoading}
                      onExecuteCommand={(id, command) => handleExecuteCommand(id, command, connectionTarget(device))}
                      theme={theme}
                      sharedCommandHistory={isHarmonyDevice(device) ? harmonyTerminalCommandHistory : terminalCommandHistory}
                      onSaveTerminalCommand={command => handleSaveTerminalCommand(command, device.id)}
                      onClearTerminalHistory={() => handleClearTerminalHistory(device.id)}
                      vipStatus={vipStatus}
                      pathPreferences={pathPreferences}
                      onOpenMemberCenter={(feature, capability) => openMembership({ deviceId: device.id, feature, capability })}
                    />;
                  })}
                  {lockedCount > 0 && (
                    <MembershipLimitNotice state={membershipState} onRetry={refreshVipStatus}
                      onMembership={() => openMembership({ feature: tr('同时管理设备数量'), capability: 'devices' })}
                      className={`col-span-full flex flex-wrap items-center justify-center gap-3 p-6 rounded-xl border-2 border-dashed text-sm ${t.textMuted} ${isDarkTheme(t) ? 'border-[#3E4145] bg-slate-800/40' : 'border-slate-300 bg-slate-50'}`}>
                      {tr('基础版可管理 {0} 台设备。', { 0: membershipLimits.freeDeviceLimit })}
                    </MembershipLimitNotice>
                  )}
                  </>
                )}
              </div></div>
            </>
          )}

          </DockPage>
          <DockPage target={sideFor('firmware')}>
          {(firmwareVisited || sideFor('firmware')) && (
            <div hidden={activeTab !== 'firmware' && !sideFor('firmware')}>
              <Suspense fallback={<Loader2 className="animate-spin" />}>
                <FirmwareWorkspace theme={t} active={(activeTab === 'firmware' || sideFor('firmware') !== null)} entryDevice={firmwareDrop}
                  suggestedBoard={channelCards.find(row=>row.id===activeDeviceId&&row.status==='device'&&row.platform==='android')?.model}/>
              </Suspense>
            </div>
          )}
          </DockPage>
          <DockPage target={sideFor('serial')}>
          {(activeTab === 'serial' || sideFor('serial') !== null) && <SerialPanel theme={t} showToast={showToast} worksetRequest={worksetRequest} onWorksetContext={rememberWorksetContext}
            onOpenTrafficDraft={protocolDraft => { setFileDrop({requestId:crypto.randomUUID(),protocolDraft}); setActiveTab('tasks'); }}
            navigationRequest={serialNavigation} onNavigationHandled={setSerialNavigation} />}
          </DockPage>
          <DockPage target={sideFor('ai-workspace')}>
          {(aiVisited || sideFor('ai-workspace')) && <div className="ai-workspace-host" hidden={activeTab !== 'ai-workspace' && !sideFor('ai-workspace')}>
            <Suspense fallback={<div className={`p-6 ${t.textMuted}`}><Loader2 className="animate-spin" /></div>}>
              <AiWorkspace active={(activeTab === 'ai-workspace' || sideFor('ai-workspace') !== null)} theme={t} devices={devices} activeDeviceId={activeDeviceId} applicationContext={applicationContext} incomingHandoffId={incomingHandoffId} usageTargetRef={setAiUsageTarget}
                modeRequest={aiWorkspaceModeRequest} onModeChange={setAiWorkspaceMode}
                incomingReportRef={incomingReportRef}
                onOpenRelatedTask={openRelatedTask}
                showToast={showToast} onOpenMembership={openMembership} membershipActive={canUseMembershipFeature(vipStatus, 'ai-workspace')}
                onOpenTasks={openAiTask} />
            </Suspense>
          </div>}
          </DockPage>
          <DockPage target={sideFor('ssh')}>
          {(sshVisited || sideFor('ssh')) && <div hidden={activeTab !== 'ssh' && !sideFor('ssh')}>
            <Suspense fallback={<div className={t.textMuted}>{tr("正在加载 SSH 工作区…")}</div>}>
              <SshWorkspace active={(activeTab === 'ssh' || sideFor('ssh') !== null)} theme={t} showToast={showToast} worksetRequest={worksetRequest} onWorksetContext={rememberWorksetContext} />
            </Suspense>
          </div>}
          </DockPage>
          <DockPage target={sideFor('ai-tools')}>
          {(aiToolsVisited || sideFor('ai-tools')) && <div hidden={activeTab !== 'ai-tools' && !sideFor('ai-tools')}>
            {toolsEnabled ? <Suspense fallback={<div className={t.textMuted}>{tr("正在加载 AI 工具管理…")}</div>}>
              <AiToolsWorkspace active={(activeTab === 'ai-tools' || sideFor('ai-tools') !== null)} incomingTabRequest={searchDestination?.kind === 'ai-tool' ? searchDestination : null} theme={t} isDark={isDark} showToast={showToast} onRequest={requestAiTools} onOpenMembership={openToolsMembership} membershipActive={canUseMembershipFeature(vipStatus, 'ai-tools')} onDisable={toggleTools} />
            </Suspense> : <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-xs ${t.card}`}>
              <span className={t.textMuted}>{tr('工具管理已关闭，已选模型、账户和工具配置保持不变。')}</span>
              <button type="button" onClick={toggleTools} className={`ml-auto rounded-lg border px-3 py-2 ${t.button.secondary}`}>
                {tr('启用工具管理模块')}
              </button>
            </div>}
          </div>}
          </DockPage>
          <DockPage target={sideFor('troubleshoot')}>
          {(activeTab === 'troubleshoot' || sideFor('troubleshoot') !== null) && (
            <TroubleshootingWizard
              devices={devices}
              activeDeviceId={activeDeviceId}
              onActiveDeviceChange={chooseDevice}
              navigationContext={navigationContext}
              theme={theme}
              vipStatus={vipStatus}
              showToast={showToast}
              onOpenMemberCenter={openMembership}
            />
          )}

          </DockPage>
          <DockPage target={sideFor('artifacts')}>
          {(activeTab === 'artifacts' || sideFor('artifacts') !== null) && (
            <ArtifactCenter
              devices={devices}
              onOpenQueue={() => { setQueueRequested(true); setActiveTab('tasks'); }}
              deviceId={activeDeviceId}
              onArtifactRequestHandled={request => setIncomingArtifactRequest(previous => previous === request ? null : previous)}
              incomingArtifactRequest={incomingArtifactRequest}
              onOpenTaskRun={openTaskRun}
              onOpenReproduction={id => setReproductionTarget({ deviceId: '', sessionId: String(id).replace(/^reproduction:/, '') })}
              theme={theme}
              showToast={showToast}
              showConfirm={showConfirm}
            />
          )}

          </DockPage>
          <DockPage target={sideFor('quality')}>
          {(activeTab === 'quality' || sideFor('quality') !== null) && (
            <QualityCenter
              applicationContext={applicationContext}
              onGuardRequestHandled={request => setIncomingGuardId(previous => previous === request ? null : previous)}
              onOpenAnalysis={openAnalysis}
              incomingGuardId={incomingGuardId}
              devices={devices}
              activeDeviceId={activeDeviceId}
              onActiveDeviceChange={chooseDevice}
              deviceLoading={loading}
              onRefreshDevices={refreshDevicesManually}
              theme={theme}
              showToast={showToast}
            />
          )}

          </DockPage>
          <DockPage target={sideFor('history')}>
          {(activeTab === 'history' || sideFor('history') !== null) && (
            <ConnectionHistoryPage entries={connectionHistory} membership={vipStatus} names={deviceNames} results={connectionResults}
              unlinked={unlinked} onRetryMembership={refreshVipStatus}
              theme={t} changing={historyChanging} showToast={showToast} onRemove={changeConnectionHistory}
              onBack={() => setActiveTab('devices')} onConnect={(address, item) => {
                setActiveTab('devices');
                void connectDevice(address, item);
              }}
              onClear={() => showConfirm({
                title: tr("清除连接历史"), message: tr("确定要清除所有连接历史吗？"),
                confirmLabel: tr("清除历史"), rememberKey: 'history.clearConnections',
                onConfirm: () => changeConnectionHistory(null)
              })}
              onMembership={() => openMembership({ deviceId: '', feature: tr('连接历史记录'), capability: 'connection-history' })} />
          )}

          </DockPage>
          <DockPage target={sideFor('tasks')}>
          {((activeTab === 'tasks' || sideFor('tasks') !== null) || taskReviewOpen || taskRepair) && <div hidden={activeTab !== 'tasks' && !sideFor('tasks')}>
            <TaskCenter
              queueRequested={queueRequested} onQueueOpened={() => setQueueRequested(false)}
              stationRef={worksetRequest?.stationRef}
              repairing={activeTab !== 'tasks' && !sideFor('tasks')}
              onReviewOpen={setTaskReviewOpen}
              onOpenDevices={origin => { setTaskRepair(origin); setActiveTab('devices'); }}
              onOpenSerial={(mode, origin) => { setTaskRepair(origin || null); setSerialNavigation({ mode: mode === 'ip-control' ? mode : 'rs232' }); setActiveTab('serial'); }}
              onTaskRequestHandled={taskRequestHandled}
              onOpenAnalysis={openAnalysis}
              initialScriptId={aiTaskId}
              incomingTaskId={activityTaskId}
              incomingDeviceIds={taskDevices}
              incomingFile={fileDrop}
              onFileHandled={id=>setFileDrop(value=>value?.requestId===id?null:value)}
              onDeviceRequestHandled={id=>setTaskDevices(value=>value?.requestId===id?null:value)}
              incomingTaskRequestId={activityTaskRequest}
              devices={devices}
              activeDeviceId={activeDeviceId}
              onActiveDeviceChange={chooseDevice}
              theme={theme}
              taskCenterPath={taskCenterPath}
              showToast={showToast}
              onRefreshDevices={refreshDevicesManually}
            />
          </div>}

          {/* 性能监控页面 */}
          </DockPage>
          <DockPage target={sideFor('performance')}>
          {(activeTab === 'performance' || sideFor('performance') !== null) && (
            <PerformanceDashboard
              devices={devices}
              deviceNames={deviceNames}
              activeDeviceId={activeDeviceId}
              onActiveDeviceChange={chooseDevice}
              theme={theme}
              vipStatus={vipStatus}
              performancePath={performancePath}
              showToast={showToast}
              onOpenMemberCenter={openMembership}
              onRefreshVipStatus={refreshVipStatus}
            />
          )}

          </DockPage>
          <DockPage target={sideFor('perfetto')}>
          {(activeTab === 'perfetto' || sideFor('perfetto') !== null) && (
            <PerfettoPage
              devices={devices}
              deviceNames={deviceNames}
              activeDeviceId={activeDeviceId}
              onActiveDeviceChange={chooseDevice}
              theme={theme}
              panel={tracePanel}
              setPanel={setTracePanel}
            />
          )}

          </DockPage>
          <DockPage target={sideFor('member')}>
          {(activeTab === 'member' || sideFor('member') !== null) && (
            <MemberCenter
              theme={theme}
              vipStatus={vipStatus}
              onActivated={activateMembership}
              onRetry={refreshVipStatus}
              showToast={showToast}
            />
          )}

          </DockPage>
          <DockPage target={sideFor('settings')}>
          {(activeTab === 'settings' || sideFor('settings') !== null) && (
            <div className="preferences-frame">
              <div data-settings-category-bar="" className={`sticky top-0 z-[8] pb-2 mb-4 ${settingsNavShellClass}`}>
                <SettingsCategoryTabs active={activeSettingsCategory} onChange={openSettingsCategory} isDark={isDark} />
              </div>

              <div role="tabpanel" id="settings-panel-software" aria-labelledby="settings-tab-software"
                hidden={activeSettingsCategory !== 'software'}>
              <div className="preferences-software-layout">
              <SettingsSoftwareDirectory sections={settingsSections} active={activeSettingsSection} select={openSettingsSection}
                theme={t} />
              <div className="min-w-0">
              <VisitedSettingsSection id="settings-commands" hidden={shownSetting !== 'settings-commands'} className="min-w-0 scroll-mt-24">
              <GlobalCommandSettings
                settings={globalCommandSettings}
                theme={theme}
                onChange={setGlobalCommandSettings}
              />
              </VisitedSettingsSection>

              {shownSetting === 'settings-cast' && <section id="settings-cast" className={settingsSectionClass}>
              <h3 className={`text-lg font-semibold mb-4 ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-800'}`}>{tr("Scrcpy 投屏设置")}</h3>
              <p className={`text-sm mb-6 ${isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'}`}>{tr("这些设置将在启动新的投屏会话时应用。")}</p>

              <div className="space-y-4">
                <div className={`flex items-center justify-between py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div>
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("投屏时关闭设备屏幕")}</span>
                    <p className={`text-xs mt-0.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>--turn-screen-off</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={scrcpySettings.screenOff}
                      onChange={(e) => setScrcpySettings(prev => ({ ...prev, screenOff: e.target.checked }))}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-emerald-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
                  </label>
                </div>

                <div className={`flex items-center justify-between py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div>
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("保持唤醒")}</span>
                    <p className={`text-xs mt-0.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("设备在投屏期间保持唤醒状态")}</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={scrcpySettings.stayAwake}
                      onChange={(e) => setScrcpySettings(prev => ({ ...prev, stayAwake: e.target.checked }))}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-emerald-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
                  </label>
                </div>

                <div className={`flex items-center justify-between py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div>
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("视频比特率")}</span>
                    <p className={`text-xs mt-0.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>--video-bit-rate</p>
                  </div>
                  <SelectMenu id="cast-bitrate" value={scrcpySettings.bitrate} isDark={isDarkTheme(t)} className="w-40"
                    onChange={value => setScrcpySettings(prev => ({ ...prev, bitrate: value }))}
                    options={['2 Mbps', '4 Mbps', '8 Mbps', '16 Mbps', '32 Mbps'].map(value => ({ value, label: value === '8 Mbps' ? tr("8 Mbps（推荐）") : value }))} />
                </div>

                <div className={`flex items-center justify-between py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div>
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("最大分辨率")}</span>
                    <p className={`text-xs mt-0.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("--max-size，0 表示不限制")}</p>
                  </div>
                  <SelectMenu id="cast-resolution" value={scrcpySettings.maxSize} isDark={isDarkTheme(t)} className="w-40"
                    onChange={value => setScrcpySettings(prev => ({ ...prev, maxSize: value }))}
                    options={['0', '1920', '1280', '1024', '720'].map(value => ({ value, label: value === '0' ? tr("不限制") : value }))} />
                </div>
              </div>
              </section>}

              {shownSetting === 'settings-paths' && <section id="settings-paths" className={settingsSectionClass}>
                <div className="mb-5">
                  <h3 className={`text-lg font-semibold ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-800'}`}>{tr("保存路径")}</h3>
                  <p className={`text-sm mt-1 ${isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'}`}>{tr("集中管理截图、录屏、巡检、性能、任务和质量产物目录。")}</p>
                </div>
                <div className="space-y-4">
                {/* 截图保存路径设置 */}
                <div className={`py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <Camera size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("截图保存路径")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <PathPreferenceInput
                      type="text"
                      id="screenshotPath"
                      aria-label={tr('截图保存位置')}
                      preferences={pathPreferences} pathKey="screenshotPath"
                      placeholder={tr("默认: %APPDATA%/adb-workbench/screenshot/")}
                      className="wb-field flex-1"
                    />
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          const result = await window.electronAPI.selectFolder();
                          if (result.success && result.path) {
                            pathPreferences.edit('screenshotPath', result.path);
                            void pathPreferences.flush();
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <FolderOpen size={16} />{tr("浏览")}</button>
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          let targetPath = pathPreferences.value('screenshotPath');
                          if (!targetPath) {
                            const userDataResult = await window.electronAPI.getUserDataPath();
                            targetPath = userDataResult.success ? `${userDataResult.path}/screenshot` : '';
                          }
                          if (targetPath) {
                            await window.electronAPI.openFolder(targetPath);
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <Folder size={16} />{tr("打开")}</button>
                  </div>
                  <p className={`text-xs mt-1.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("截图将保存到此目录，默认为 %APPDATA%/adb-workbench/screenshot/")}</p>
                </div>

                {/* 录屏保存路径设置 */}
                <div className={`py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <Video size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("录屏保存路径")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <PathPreferenceInput
                      type="text"
                      id="screenRecordPath"
                      aria-label={tr('录屏保存位置')}
                      preferences={pathPreferences} pathKey="screenRecordPath"
                      placeholder={tr("默认: %APPDATA%/adb-workbench/screenrecord/")}
                      className="wb-field flex-1"
                    />
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          const result = await window.electronAPI.selectFolder();
                          if (result.success && result.path) {
                            pathPreferences.edit('screenRecordPath', result.path);
                            void pathPreferences.flush();
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <FolderOpen size={16} />{tr("浏览")}</button>
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          let targetPath = pathPreferences.value('screenRecordPath');
                          if (!targetPath) {
                            const userDataResult = await window.electronAPI.getUserDataPath();
                            targetPath = userDataResult.success ? `${userDataResult.path}/screenrecord` : '';
                          }
                          if (targetPath) {
                            await window.electronAPI.openFolder(targetPath);
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <Folder size={16} />{tr("打开")}</button>
                  </div>
                  <p className={`text-xs mt-1.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("录屏文件将保存到此目录，默认为 %APPDATA%/adb-workbench/screenrecord/")}</p>
                </div>

                {/* 巡检保存路径设置 */}
                <div className={`py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <ClipboardCheck size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("巡检保存路径")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <PathPreferenceInput
                      type="text"
                      id="inspectionPath"
                      aria-label={tr('巡检报告保存位置')}
                      preferences={pathPreferences} pathKey="inspectionPath"
                      placeholder={tr("默认: %APPDATA%/adb-workbench/inspection/")}
                      className="wb-field flex-1"
                    />
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          const result = await window.electronAPI.selectFolder();
                          if (result.success && result.path) {
                            pathPreferences.edit('inspectionPath', result.path);
                            void pathPreferences.flush();
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <FolderOpen size={16} />{tr("浏览")}</button>
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          let targetPath = pathPreferences.value('inspectionPath');
                          if (!targetPath) {
                            const userDataResult = await window.electronAPI.getUserDataPath();
                            targetPath = userDataResult.success ? `${userDataResult.path}/inspection` : '';
                          }
                          if (targetPath) {
                            await window.electronAPI.openFolder(targetPath);
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <Folder size={16} />{tr("打开")}</button>
                  </div>
                  <p className={`text-xs mt-1.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("巡检报告和证据包将保存到此目录，默认为 %APPDATA%/adb-workbench/inspection/")}</p>
                </div>

                {/* 性能导出保存路径设置 */}
                <div className={`py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <Gauge size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("性能导出保存路径")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <PathPreferenceInput
                      type="text"
                      id="performancePath"
                      aria-label={tr('性能报告保存位置')}
                      preferences={pathPreferences} pathKey="performancePath"
                      placeholder={tr("默认: %APPDATA%/adb-workbench/performance-monitor/")}
                      className="wb-field flex-1"
                    />
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          const result = await window.electronAPI.selectFolder();
                          if (result.success && result.path) {
                            pathPreferences.edit('performancePath', result.path);
                            void pathPreferences.flush();
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <FolderOpen size={16} />{tr("浏览")}</button>
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          let targetPath = pathPreferences.value('performancePath');
                          if (!targetPath) {
                            const userDataResult = await window.electronAPI.getUserDataPath();
                            targetPath = userDataResult.success ? `${userDataResult.path}/performance-monitor` : '';
                          }
                          if (targetPath) {
                            await window.electronAPI.ensureFolder(targetPath);
                            await window.electronAPI.openFolder(targetPath);
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <Folder size={16} />{tr("打开")}</button>
                  </div>
                  <p className={`text-xs mt-1.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("性能数据和分析报告将保存到此目录，默认为 %APPDATA%/adb-workbench/performance-monitor/")}</p>
                </div>

                {/* 任务中心保存路径设置 */}
                <div className={`py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <ClipboardList size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("任务中心保存路径")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <PathPreferenceInput
                      type="text"
                      id="taskCenterPath"
                      aria-label={tr('任务产物保存位置')}
                      preferences={pathPreferences} pathKey="taskCenterPath"
                      placeholder={tr("默认: %APPDATA%/adb-workbench/task-center-artifacts/")}
                      className="wb-field flex-1"
                    />
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          const result = await window.electronAPI.selectFolder();
                          if (result.success && result.path) {
                            pathPreferences.edit('taskCenterPath', result.path);
                            void pathPreferences.flush();
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <FolderOpen size={16} />{tr("浏览")}</button>
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          let targetPath = pathPreferences.value('taskCenterPath');
                          if (!targetPath) {
                            const userDataResult = await window.electronAPI.getUserDataPath();
                            targetPath = userDataResult.success ? `${userDataResult.path}/task-center-artifacts` : '';
                          }
                          if (targetPath) {
                            await window.electronAPI.ensureFolder(targetPath);
                            await window.electronAPI.openFolder(targetPath);
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <Folder size={16} />{tr("打开")}</button>
                  </div>
                  <p className={`text-xs mt-1.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("每次任务执行完成后，会在此目录下生成“脚本名-执行完成时间”的独立文件夹。")}</p>
                </div>

                {/* 质量中心保存路径设置 */}
                <div className={`py-3 border-b ${isDarkTheme(t) ? 'border-[#3E4145]' : 'border-slate-100'}`}>
                  <div className="flex items-center gap-2 mb-2">
                    <ShieldCheck size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                    <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("质量中心保存路径")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <PathPreferenceInput
                      type="text"
                      id="qualityCenterPath"
                      aria-label={tr('质量报告保存位置')}
                      preferences={pathPreferences} pathKey="qualityCenterPath"
                      placeholder={tr("默认: %APPDATA%/adb-workbench/quality-center/")}
                      className="wb-field flex-1"
                    />
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          const result = await window.electronAPI.selectFolder();
                          if (result.success && result.path) {
                            pathPreferences.edit('qualityCenterPath', result.path);
                            void pathPreferences.flush();
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <FolderOpen size={16} />{tr("浏览")}</button>
                    <button
                      onClick={async () => {
                        if (window.electronAPI) {
                          let targetPath = pathPreferences.value('qualityCenterPath');
                          if (!targetPath) {
                            const userDataResult = await window.electronAPI.getUserDataPath();
                            targetPath = userDataResult.success ? `${userDataResult.path}/quality-center` : '';
                          }
                          if (targetPath) {
                            await window.electronAPI.ensureFolder(targetPath);
                            await window.electronAPI.openFolder(targetPath);
                          }
                        }
                      }}
                      className="wb-btn shrink-0"
                    >
                      <Folder size={16} />{tr("打开")}</button>
                  </div>
                  <p className={`text-xs mt-1.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("回归基线、回归报告和设备守护报告将保存到此目录，默认为 %APPDATA%/adb-workbench/quality-center/")}</p>
                </div>
                </div>
              </section>}

              {shownSetting === 'settings-appearance' && <section id="settings-appearance" className={settingsSectionClass}>
                <LanguagePreferences theme={t} isDark={isDark} />
                <StartupPreferences theme={t} isDark={isDark} />
                {/* Theme Selection */}
                <div className="py-3">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <Palette size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                      <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("界面主题")}</span>
                    </div>
                    <button
                      onClick={() => {
                        setEditingTheme(null);
                        setNewThemeName('');
                        setThemeColors({
                          primary: 'emerald',
                          primaryFrom: 'from-emerald-500',
                          primaryTo: 'to-emerald-600',
                          useGradient: true,
                          secondary: 'bg-slate-100',
                          secondaryText: 'text-slate-700',
                          secondaryBorder: 'border-slate-200',
                          bg: 'bg-slate-50',
                          card: 'bg-white',
                          cardBorder: 'border-slate-200',
                          input: 'border-slate-200',
                          terminalBg: 'bg-[#202124]',
                          terminalOutput: 'bg-[#0D0E10]',
                          terminalText: 'text-[#E8EAED]',
                          terminalAccent: 'text-emerald-400'
                        });
                        setShowThemeEditor(true);
                      }}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${t.button.primary}`}
                    >{tr("+ 自定义主题")}</button>
                  </div>
                  <div className="preferences-theme-grid grid grid-cols-2 gap-3">
                    {Object.entries(allThemes).filter(([key]) => !key.startsWith('custom_') || customThemes.some(t => t.key === key)).map(([key, themeOption]) => {
                      const isCustom = themeOption.isCustom;
                      return (
                        <div key={key} className="relative">
                          <button
                            data-theme-preserve
                            data-palette={!isCustom ? key : undefined}
                            type="button"
                            aria-pressed={effectiveThemeKey === key}
                            onClick={() => setCurrentTheme(key)}
                            className={`preferences-theme-choice ${themeOption.preview} ${themeOption.text}`}
                          >
                            <span aria-hidden="true" className={`preferences-theme-sample ${themeOption.card}`}>
                              <span className={themeOption.header} />
                              <span className="preferences-theme-rail" />
                              <span className={`preferences-theme-action ${themeOption.button.primary}`} />
                            </span>
                            <span className="min-w-0 break-words">{themeOption.name}</span>
                            {effectiveThemeKey === key && <span className="preferences-theme-check" aria-hidden="true">✓</span>}
                          </button>
                          {isCustom && (
                            <div className="absolute -top-1 -left-1 flex gap-1">
                              <button
                                onClick={(e) => { e.stopPropagation(); editCustomTheme(themeOption); }}
                                className="w-5 h-5 bg-blue-500 hover:bg-blue-600 rounded-full flex items-center justify-center"
                                title={tr("编辑")}
                              >
                                <span className="text-white text-xs">✎</span>
                              </button>
                              <button
                                onClick={(e) => { e.stopPropagation(); deleteCustomTheme(key); }}
                                className="w-5 h-5 bg-red-500 hover:bg-red-600 rounded-full flex items-center justify-center"
                                title={tr("删除")}
                              >
                                <span className="text-white text-xs">×</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
                <CursorPreferences theme={t} />
              </section>}

              {shownSetting === 'settings-agent' && <section id="settings-agent" className={settingsSectionClass}>
                <Suspense fallback={<Loader2 className="animate-spin" size={18}/>}>
                  <McpSettings theme={t} isDark={isDark} canUse={canUseMembershipFeature(vipStatus,'mcp')}
                    onMembership={() => openMembership({deviceId:'',feature:tr('MCP 服务集成'),capability:'mcp'})} />
                </Suspense>
              </section>}
              <VisitedSettingsSection id="settings-data" hidden={shownSetting !== 'settings-data'} className={settingsSectionClass}>
                <Suspense fallback={<p className="p-4 text-sm" role="status">{tr('加载中…')}</p>}><DataMigrationSettings theme={t} showToast={showToast} /></Suspense>
              </VisitedSettingsSection>

              <VisitedSettingsSection id="settings-support" hidden={shownSetting !== 'settings-support'} className={settingsSectionClass}>
                <h3 className={`mb-3 text-lg font-semibold ${t.text}`}>{tr('支持与诊断')}</h3>
                <FeedbackSection theme={t} onOpen={() => setFeedbackOpen(true)} />
                <ApplicationLogSection theme={t} />
              </VisitedSettingsSection>

              {shownSetting === 'settings-danger' && <section id="settings-danger" className={settingsSectionClass}>
                {/* 重置所有设置（放在最后） */}
                <div className="py-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <RotateCcw size={16} className={isDarkTheme(t) ? 'text-[#9AA0A6]' : 'text-[#80868B]'} />
                      <div>
                        <span className={`font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("重置所有设置")}</span>
                        <p className={`text-xs mt-0.5 ${isDarkTheme(t) ? 'text-[#80868B]' : 'text-[#9AA0A6]'}`}>{tr("清除所有自定义配置，恢复默认状态")}</p>
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        showConfirm({
                          title: tr("重置所有设置"),
                          message: tr("确定要重置所有设置吗？这将清除所有自定义主题和配置。"),
                          confirmLabel: tr("重置"),
                          rememberKey: 'settings.resetAll',
                          onConfirm: async () => {
                          try { saveCursor('system'); }
                          catch { showToast(tr('指针设置保存失败，请重试。')); return; }
                          setCustomThemes([]);
                          setCurrentTheme('default');
                          for (const key of Object.keys(paths)) pathPreferences.edit(key, '');
                          setScrcpySettings({
                            screenOff: false,
                            stayAwake: true,
                            bitrate: '8 Mbps',
                            maxSize: '0'
                          });
                          // 重置自动更新开关为默认值（开启）
                          setAutoUpdateEnabled(true);
                          localStorage.setItem('autoUpdateEnabled', 'true');
                          if (window.electronAPI) {
                            await window.electronAPI.saveCustomThemes([]);
                            if (!await pathPreferences.flush()) return;
                            await window.electronAPI.saveSettingsPatch?.({ taskCenterOnboarding: null });
                          }
                          clearConfirmSuppressionMemory();
                          showToast(tr("所有设置已重置为默认值"));
                          }
                        });
                      }}
                      className={`px-4 py-2 rounded-lg font-medium transition-colors flex items-center gap-2 ${isDarkTheme(t) ? 'bg-red-500/20 hover:bg-red-500/30 text-red-400 border border-red-500/30' : 'bg-red-50 hover:bg-red-100 text-red-600 border border-red-200'}`}
                    >
                      <RotateCcw size={16} />{tr("重置")}</button>
                  </div>
                </div>
              </section>}

              </div>
              </div>
              </div>

              <div role="tabpanel" id="settings-panel-legal" aria-labelledby="settings-tab-legal"
                hidden={activeSettingsCategory !== 'legal'}>
                <section id="settings-legal" className="space-y-4 scroll-mt-24">
                  {activeSettingsCategory === 'legal' && <Suspense fallback={<p role="status" className={`p-4 text-sm ${t.textMuted}`}>{tr('加载中…')}</p>}>
                    <SettingsLegal theme={t} />
                  </Suspense>}
                </section>
              </div>

              <div role="tabpanel" id="settings-panel-version" aria-labelledby="settings-tab-version"
                hidden={activeSettingsCategory !== 'version'}>
                <section id="settings-update" className="mx-auto w-full max-w-4xl space-y-4">
                  <div className={`flex flex-wrap items-center justify-between gap-5 rounded-2xl border p-5 sm:p-6 ${t.card}`}>
                    <div className="flex min-w-0 items-center gap-4">
                      <div className={`grid size-12 shrink-0 place-items-center rounded-xl ${isDark ? 'bg-emerald-500/15 text-emerald-300' : 'bg-emerald-50 text-emerald-700'}`}>
                        <Package size={23} aria-hidden="true" />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <h2 className={`text-xs font-semibold ${t.textMuted}`}>{tr('版本与更新')}</h2>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span className={`font-mono text-2xl font-semibold leading-none tracking-tight ${t.text}`}>{appVersion ? `v${appVersion}` : tr('未知')}</span>
                          <span className={`rounded-full px-2 py-1 text-[11px] font-medium ${isDark ? 'bg-white/7 text-[#BDC1C6]' : 'bg-slate-100 text-slate-600'}`}>{tr('当前版本')}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {currentChangelog && <button type="button" className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors ${t.button.secondary}`}
                        onClick={() => { setChangelogContent({ version: appVersion, ...currentChangelog }); setShowChangelog(true); }}>
                        <History size={15} aria-hidden="true" />{tr('查看更新日志')}
                      </button>}
                      <button type="button"
                        onClick={handleManualUpdateCheck}
                        disabled={updateActionBusy}
                        className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${updaterState.available || updaterState.downloaded ? t.button.secondary : t.button.primary}`}
                        title={tr('手动检查是否有新版本')}
                      >
                        <RefreshCw size={15} aria-hidden="true" className={updaterState.checking ? 'animate-spin' : ''} />
                        {tr('检查更新')}
                      </button>
                      {updaterState.available && !updaterState.downloading && !updaterState.downloaded && (
                        <button type="button"
                          disabled={updateActionBusy}
                          onClick={() => window.electronAPI?.downloadUpdate?.()}
                          className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${t.button.primary}`}
                        >
                          <Download size={15} aria-hidden="true" />
                          {tr('下载更新')}
                        </button>
                      )}
                      {updaterState.downloaded && (
                        <button type="button"
                          disabled={updateActionBusy}
                          onClick={handleInstallUpdate}
                          className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${t.button.primary}`}
                        >
                          <DownloadCloud size={15} aria-hidden="true" />
                          {updateInstalling ? updaterInstallLabel(updaterState.installPhase) : tr('立即安装并重启')}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className={`rounded-2xl border p-5 sm:px-6 ${t.card}`}>
                    <label className="flex cursor-pointer items-center justify-between gap-4">
                      <span className="min-w-0">
                        <span className={`block text-sm font-semibold ${t.text}`}>{tr('自动检查更新')}</span>
                        <span className={`mt-1 block text-xs leading-relaxed ${t.textMuted}`}>{tr('启动 3 秒后检查，之后每 2 小时自动检测新版本')}</span>
                      </span>
                      <span className="relative inline-flex shrink-0 items-center">
                        <input
                          type="checkbox"
                          checked={autoUpdateEnabled}
                          aria-label={tr('自动检查更新')}
                          onChange={e => setAutoUpdateEnabled(e.target.checked)}
                          className="sr-only peer"
                        />
                        <span aria-hidden="true" className={`relative h-6 w-11 rounded-full transition-colors after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform after:content-[''] peer-checked:bg-emerald-600 peer-checked:after:translate-x-full peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-400 peer-focus-visible:ring-offset-2 ${isDark ? 'bg-[#4A4D52] peer-focus-visible:ring-offset-[#202124]' : 'bg-slate-300 peer-focus-visible:ring-offset-white'}`} />
                      </span>
                    </label>

                    {(updaterState.error || updaterState.checking || updaterState.notAvailable || updaterState.available || updaterState.downloading || updaterState.downloaded) && (
                      <div className={`mt-4 space-y-2 border-t pt-4 ${isDark ? 'border-white/10' : 'border-slate-200'}`}>
                        {updaterState.error && (
                          <div role="alert" className={`flex items-start gap-2 rounded-lg px-3 py-2.5 text-xs ${isDark ? 'bg-red-500/10 text-red-300' : 'bg-red-50 text-red-600'}`}>
                            <AlertCircle size={15} aria-hidden="true" className="shrink-0" />
                            <span className="min-w-0 break-words">{tr(updaterState.error)}</span>
                          </div>
                        )}
                        {updaterState.checking && (
                          <div role="status" className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs ${isDark ? 'bg-white/5 text-[#BDC1C6]' : 'bg-slate-50 text-slate-600'}`}>
                            <Loader2 size={15} aria-hidden="true" className="animate-spin" />
                            {tr('正在检查更新…')}
                          </div>
                        )}
                        {updaterState.notAvailable && !updaterState.checking && (
                          <div role="status" className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs ${isDark ? 'bg-white/5 text-[#BDC1C6]' : 'bg-slate-50 text-slate-600'}`}>
                            <CheckCircle2 size={15} aria-hidden="true" />
                            {tr('当前已是最新版本')}
                          </div>
                        )}
                        {updaterState.available && !updaterState.downloaded && (
                          <div role="status" className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs font-medium ${isDark ? 'bg-emerald-500/10 text-emerald-300' : 'bg-emerald-50 text-emerald-700'}`}>
                            <DownloadCloud size={15} aria-hidden="true" />
                            <span>{tr('发现新版本 v')}{updaterState.info?.version || tr('未知')}</span>
                          </div>
                        )}
                        {updaterState.downloading && updaterState.progress && (
                          <ProgressCard title={tr('正在下载…')} percent={updaterState.progress.percent} precision={1}
                            stage={`${(updaterState.progress.transferred / 1048576).toFixed(2)} / ${(updaterState.progress.total / 1048576).toFixed(2)} MB`} />
                        )}
                        {updaterState.downloaded && (
                          <div role="status" className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs ${isDark ? 'bg-emerald-500/10 text-emerald-300' : 'bg-emerald-50 text-emerald-700'}`}>
                            <CheckCircle2 size={15} aria-hidden="true" />
                            <span>{tr('更新已下载完成，点击"立即安装"重启应用')}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              </div>

                {/* Custom Theme Editor Modal */}
                {showThemeEditor && (
                  <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 overflow-y-auto">
                    <div className={`w-full max-w-xl my-4 mx-2 sm:mx-auto p-4 sm:p-6 rounded-xl border shadow-xl ${isDarkTheme(t) ? 'bg-[#2D2F33] border-[#3E4145]' : 'bg-white border-slate-200'}`}>
                      <div className="flex items-center justify-between mb-4">
                        <h4 className={`text-lg font-semibold ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-800'}`}>
                          {editingTheme ? tr("编辑自定义主题") : tr("创建自定义主题")}
                        </h4>
                        <button onClick={() => setShowThemeEditor(false)} className={`p-1 ${isDarkTheme(t) ? 'text-[#9AA0A6] hover:text-[#E8EAED]' : 'text-[#9AA0A6] hover:text-slate-600'}`}>
                          <X size={20} />
                        </button>
                      </div>

                      <div className="space-y-4 overflow-y-auto">
                        <div>
                          <label className={`block text-sm font-medium mb-1 ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("主题名称")}</label>
                          <input
                            type="text"
                            value={newThemeName}
                            onChange={(e) => setNewThemeName(e.target.value)}
                            placeholder={tr("输入主题名称...")}
                            className="wb-field w-full"
                          />
                        </div>

                        <div>
                          <label className={`block text-sm font-medium mb-2 ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("主色调")}</label>
                          <div className="flex flex-wrap gap-2">
                            {[
                              { name: 'emerald', color: '#10b981' },
                              { name: 'cyan', color: '#06b6d4' },
                              { name: 'blue', color: '#3b82f6' },
                              { name: 'pink', color: '#ec4899' },
                              { name: 'rose', color: '#f43f5e' },
                              { name: 'green', color: '#22c55e' },
                              { name: 'orange', color: '#f97316' },
                              { name: 'amber', color: '#f59e0b' },
                              { name: 'purple', color: '#a855f7' },
                              { name: 'red', color: '#ef4444' }
                            ].map(({ name, color }) => (
                              <button
                                key={name}
                                onClick={() => setThemeColors(prev => ({ ...prev, primary: name, primaryFrom: `from-${name}-500`, primaryTo: `to-${name}-600` }))}
                                style={{ backgroundColor: color }}
                                className={`w-7 h-7 rounded-full flex-shrink-0 ${themeColors.primary === name ? 'ring-2 ring-offset-2 ring-emerald-500' : ''}`}
                              />
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className={`text-sm font-medium ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("按钮渐变")}</span>
                          <label className="relative inline-flex items-center cursor-pointer">
                            <input
                              type="checkbox"
                              checked={themeColors.useGradient}
                              onChange={(e) => setThemeColors(prev => ({ ...prev, useGradient: e.target.checked }))}
                              className="sr-only peer"
                            />
                            <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-emerald-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500"></div>
                            <span className={`ml-2 text-xs ${themeColors.useGradient ? 'text-emerald-500' : 'text-slate-400'}`}>{themeColors.useGradient ? tr("已启用") : tr("已禁用")}</span>
                          </label>
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className={`block text-sm font-medium mb-1 ${themeColors.useGradient ? (isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700') : 'text-[#9AA0A6]'}`}>{tr("按钮渐变起点")}</label>
<SelectMenu id="theme-primaryFrom" value={themeColors.primaryFrom} isDark={isDarkTheme(t)} className="w-full"
                              onChange={value => setThemeColors(prev => ({ ...prev, primaryFrom: value }))}
                              disabled={!themeColors.useGradient} options={gradientOptions('from', themeColors.primaryFrom)} />
                          </div>
                          <div>
                            <label className={`block text-sm font-medium mb-1 ${themeColors.useGradient ? (isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700') : 'text-[#9AA0A6]'}`}>{tr("按钮渐变终点")}</label>
<SelectMenu id="theme-primaryTo" value={themeColors.primaryTo} isDark={isDarkTheme(t)} className="w-full"
                              onChange={value => setThemeColors(prev => ({ ...prev, primaryTo: value }))}
                              disabled={!themeColors.useGradient} options={gradientOptions('to', themeColors.primaryTo)} />
                          </div>
                        </div>

                        <div>
                          <label className={`block text-sm font-medium mb-1 ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("卡片背景")}</label>
<SelectMenu id="theme-card" value={themeColors.card} isDark={isDarkTheme(t)} className="w-full"
                              onChange={value => setThemeColors(prev => ({ ...prev, card: value }))}
                              options={CARD_BACKGROUNDS} />
                        </div>

                        <div>
                          <label className={`block text-sm font-medium mb-1 ${isDarkTheme(t) ? 'text-[#E8EAED]' : 'text-slate-700'}`}>{tr("终端背景")}</label>
<SelectMenu id="theme-terminalBg" value={themeColors.terminalBg} isDark={isDarkTheme(t)} className="w-full"
                              onChange={value => setThemeColors(prev => ({ ...prev, terminalBg: value }))}
                              options={TERMINAL_BACKGROUNDS} />
                        </div>
                      </div>

                      <div className="flex justify-end gap-3 mt-6">
                        <button
                          onClick={() => setShowThemeEditor(false)}
                          className={`px-4 py-2 text-sm font-medium rounded-lg border transition-colors ${isDarkTheme(t) ? 'border-[#5F6368] text-[#E8EAED] hover:bg-[#3E4145]' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                        >{tr("取消")}</button>
                        <button
                          onClick={saveCustomTheme}
                          className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${t.button.primary}`}
                        >
                          {editingTheme ? tr("保存修改") : tr("创建主题")}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
          )}
          </DockPage>
          </div>
        </main>
      </div>
    </div>
    </Appearance.Provider>
  );
}

function BackgroundTaskStack({ devices, onRetryMirror, tasks, onOpen, showToast, onNavigateConnection, theme, isDark, rail }) {
  return <WorkbenchActivity devices={devices} onRetryMirror={onRetryMirror} tasks={tasks} onOpen={onOpen} showToast={showToast} onNavigateConnection={onNavigateConnection} theme={theme} isDark={isDark} rail={rail} />;
}

function buildSidebarBackgroundTasks(backgroundTasks) {
  return [
    toSidebarTask('inspection', backgroundTasks.inspection),
    toSidebarTask('performanceReport', backgroundTasks.performanceReport)
  ].filter(Boolean);
}

function toSidebarTask(key, task) {
  if (!task) return null;
  const running = isBackgroundTaskActive(task);
  const failed = task.status === 'failed';
  const cancelled = task.status === 'cancelled';
  const percent = getBackgroundTaskPercent(key, task);
  if (!running && !failed && !cancelled && task.status !== 'success') return null;
  if (key === 'inspection') {
    return {
      key,
      id: task.id,
      startedAt: task.startedAt || task.createdAt,
      endedAt: task.endedAt,
      tab: 'devices',
      deviceId: task.deviceId,
      icon: ClipboardCheck,
      status: task.status || 'running',
      title: running ? tr("设备巡检运行中") : cancelled ? tr("设备巡检已取消") : failed ? tr("设备巡检失败") : tr("设备巡检完成"),
      message: tr((failed && task.result?.error) || task.progress?.stepLabel || task.progress?.message) || task.deviceId || tr("等待巡检进度"),
      percent
    };
  }
  return {
    key,
    id: task.id,
    startedAt: task.startedAt || task.createdAt,
    endedAt: task.endedAt,
    tab: 'performance',
    deviceId: task.deviceId,
    icon: Gauge,
    status: task.status || 'running',
    title: running ? tr("性能报告生成中") : failed ? tr("性能报告失败") : tr("性能报告完成"),
    message: tr((failed && task.result?.error) || task.progress?.message) || task.deviceId || tr("等待报告进度"),
    percent
  };
}

function getBackgroundTaskPercent(key, task) {
  const progress = task?.progress || {};
  if (Number.isFinite(progress.percent)) return Math.max(0, Math.min(100, Math.round(progress.percent)));
  if (key === 'inspection' && progress.total) {
    return Math.max(0, Math.min(100, Math.round((Number(progress.index) || 0) / progress.total * 100)));
  }
  if (task?.status === 'success' || task?.status === 'failed' || task?.status === 'cancelled') return 100;
  return 5;
}

function isBackgroundTaskActive(task) {
  return task?.status === 'running' || task?.status === 'cancelling';
}

export default App;
