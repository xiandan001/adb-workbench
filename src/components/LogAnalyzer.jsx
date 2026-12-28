import { tr, useLocale, getLocale } from '../shared/i18n';
// H5: 导入 memo 用于 LogRow 性能优化
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useDeferredValue, useRef, memo } from 'react';
import { Terminal, X, Sparkles, Loader2, Maximize2, Minimize2, FileDown, Trash2, Search, Brain, ChevronDown, BookmarkPlus, Pause, BookOpen, Cable } from "lucide-react";
import { isDarkTheme } from '../shared/theme';
import { fingerprintLogLines, logEvidenceScopeKey, nearbyHiddenLogEvidence, normalizeLogBuffers, normalizeLogFilter, resolveLogEvidenceRow, restoreLogEvidenceFromSession, sameLogEvidenceRow } from '../shared/logWorkspace';
import LogSessionManager from './LogSessionManager';
import LogMarkers from './LogMarkers';
import AiOutboundPreviewHost from './AiOutboundPreviewHost';
import LogFilterHandoff from './LogFilterHandoff';
import useLogWorksetMemory from '../shared/useLogWorksetMemory';
import { captureLogMarker, logEntryIdentity, markersForSnapshot, MAX_LOG_MARKERS } from '../shared/logMarkers';
import { appendLogWindow, boundLogWindow, createLogBatchBuffer, LOG_VIEW_LIMIT } from '../shared/logStream';
// 日志诊断规则库面板
import DiagnosticRuleLibrary from './DiagnosticRuleLibrary';
import LogWorkbenchToolbar from './LogWorkbenchToolbar.jsx';
import LogLanding from './LogLanding.jsx';
import LogClosePrompt from './LogClosePrompt.jsx';
import LogIssueInbox from './LogIssueInbox.jsx';
import SharedAiReviews from './SharedAiReviews.jsx';
import LogEntryDetail from './LogEntryDetail.jsx';
import LogInlineAnalysisResult from './LogInlineAnalysisResult.jsx';
import LogInlineAnalysisScope from './LogInlineAnalysisScope.jsx';
import LogThread from './LogThread.jsx';
import LogExportDialog from './LogExportDialog.jsx';
import AppMessageDialogHost from './AppMessageDialogHost.jsx';
import MembershipDialog from './MembershipDialog.jsx';
import { canUseMembershipFeature } from '../shared/membershipEntitlements.js';
import useMembershipStatus from '../shared/useMembershipStatus.js';
import useLogViewPreferences from '../shared/useLogViewPreferences.js';
import useLogViewEngine from '../shared/useLogViewEngine.js';
import { prepareInlineLogAnalysis } from '../shared/logInlineAnalysis.js';
import { planLargeLogAnalysis } from '../shared/logAnalysisPlanner.js';
import { logTimeWarningText } from '../shared/logTimeLabels.js';
import { advanceLogAiRevision, buildLogClipboardText, freezeLogSessionSnapshot, logDocumentKey, logListPreview } from '../shared/logSessionSnapshot.js';
import { confirmAppMessage, showAppMessage } from '../shared/appMessageDialog.js';
import { applyLogRowFilter, logEntryTimestamp } from '../shared/logWorkbenchModel.js';
import useLogCloseProtection from '../shared/useLogCloseProtection.js';
import { isLogAnalysisAnswer, isLogAnalysisTerminal, logAnalysisAttemptMatches, logAnalysisPhase, retireLogAnalysisRequest, LOG_ANALYSIS_PROMPT_LIMIT } from '../shared/logAnalysisState.js';
import LogAnalysisStatus from './LogAnalysisStatus.jsx';
import LogAnalysisComposer from './LogAnalysisComposer.jsx';
import LogDisplayInfo from './LogDisplayInfo.jsx';
import LogFocusToolbar from './LogFocusToolbar.jsx';
import { shouldExitLogFocus } from '../shared/logFocus.js';
import LanguageLoadNotice from './LanguageLoadNotice.jsx';
import LogWorkbenchFilters from './LogWorkbenchFilters.jsx';
import LogSceneFilters from './LogSceneFilters.jsx';
import { highlightParts } from '../shared/logSearchTerms.js';
import SelectMenu from './SelectMenu';
import { useLogIncidents } from './LogIncidents.jsx';
import LogSources from './LogSources.jsx';
import LogBridgeActions from './LogBridgeActions.jsx';
import './LogAnalyzerLayout.css';
import './LogStudio.css';

const emptyFilter = {};
const LOG_ROW_HEIGHT = 28;
const LOG_ROW_OVERSCAN = 30;

const levels = [
  { v: 'V', label: 'V Verbose' },
  { v: 'D', label: 'D Debug' },
  { v: 'I', label: 'I Info' },
  { v: 'W', label: 'W Warn' },
  { v: 'E', label: 'E Error' },
  { v: 'F', label: 'F Fatal' },
  { v: 'A', label: 'A Assert' }
];

const levelColors = {
  V: 'text-slate-400',
  D: 'text-blue-400',
  I: 'text-emerald-400',
  W: 'text-amber-400',
  E: 'text-red-400',
  F: 'text-red-500',
  A: 'text-white'
};

const levelBgColors = {
  V: 'bg-slate-500/10 border-slate-500/20',
  D: 'bg-blue-500/10 border-blue-500/20',
  I: 'bg-emerald-500/10 border-emerald-500/20',
  W: 'bg-amber-500/10 border-amber-500/20',
  E: 'bg-red-500/10 border-red-500/20',
  F: 'bg-red-500/20 border-red-500/30',
  A: 'bg-white/10 border-white/20'
};

function fmtTs(ts) {
  if (!Number.isFinite(ts)) return '--';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${mm}-${dd} ${hh}:${mi}:${ss}.${ms}`;
}

function compatibleFor(target, values) {
  const allowed = target.startsWith('hdc:') ? ['app', 'core', 'init', 'kmsg'] : ['main', 'system', 'radio', 'events', 'crash', 'kernel'];
  return Array.isArray(values) ? values.filter(value => allowed.includes(value)) : target.startsWith('hdc:') ? [] : ['main'];
}

export default function LogAnalyzer({ theme }) {
  const locale = useLocale();
  const t = theme || {
    primary: 'tech',
    button: {
      primary: 'bg-emerald-500 hover:bg-emerald-600 text-white'
    }
  };
  const isDark = isDarkTheme(t);
  const logTheme = useMemo(() => ({ primary: isDark ? 'tech' : 'default', text: isDark ? 'text-slate-100' : 'text-slate-800',
    textMuted: isDark ? 'text-slate-400' : 'text-slate-500', card: isDark ? 'border-slate-600 bg-[#202124] text-slate-100' : 'border-slate-200 bg-white text-slate-800',
    input: 'wb-field ' + (isDark ? 'border-slate-600 bg-[#2D2F33] text-slate-100' : 'border-slate-200 bg-slate-50 text-slate-700'),
    button: { primary: 'wb-btn wb-primary', secondary: 'wb-btn' } }), [isDark]);
  const { status: vipStatus, refresh: refreshVipStatus, acceptVerifiedStatus } = useMembershipStatus();
  const [aiSource, setAiSource] = useState(null);
  const externalAi = aiSource?.external === true;
  const canUseLogAi = externalAi || canUseMembershipFeature(vipStatus, 'ai-analysis');
  useEffect(() => {
    const api = window.electronAPI;
    let revision = 0;
    const update = status => setAiSource(status?.ok === true ? status : null);
    const refresh = async () => {
      const request = ++revision;
      let status;
      try { status = await api?.aiOutboundSource?.(); }
      catch { /* The sending service still verifies the selected model. */ }
      if (request === revision) update(status);
    };
    const unsubscribe = api?.onAiOutboundSourceChanged?.(status => { revision++; update(status); });
    window.addEventListener('focus', refresh);
    void refresh();
    return () => {
      revision++;
      unsubscribe?.();
      window.removeEventListener('focus', refresh);
    };
  }, []);
  const canUseMcp = canUseMembershipFeature(vipStatus, 'mcp');
  const [membershipOrigin, setMembershipOrigin] = useState(null);
  const membershipOriginRef = useRef(null);
  const showVipBlock = (feature, capability = 'ai-analysis') => {
    if (membershipOriginRef.current) return;
    const origin = { feature, capability, deviceId: source === 'realtime' ? captureDeviceId || deviceId : '', documentId };
    membershipOriginRef.current = origin;
    setMembershipOrigin(origin);
    void refreshVipStatus();
  };
  const returnFromMembership = () => {
    const origin = membershipOriginRef.current;
    membershipOriginRef.current = null;
    setMembershipOrigin(null);
    if (origin?.documentId !== documentId) setNote(tr('日志来源已变化，操作已取消，请重新核对。'));
    else if (origin?.deviceId && !devices.some(device => device.id === origin.deviceId && device.status === 'device')) {
      setNote(tr('所选设备已断开，不会自动改用其他设备。已有证据仍属于原设备。'));
    }
  };
  const activateMembership = status => {
    if (acceptVerifiedStatus(status) && canUseMembershipFeature(status, membershipOriginRef.current?.capability)) returnFromMembership();
  };
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState('');
  const [running, setRunning] = useState(false);
  const [deviceClearable, setDeviceClearable] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [startingCapture, setStartingCapture] = useState(false);
  // runningRef: 在事件回调（useEffect 内）中同步读取捕获状态，判断是否应切换到 clean 状态
  const runningRef = useRef(false);
  const captureSessionRef = useRef({ captureId: '', deviceId: '', source: 'realtime' });
  const [source, setSource] = useState('realtime');
  const [entries, setEntries] = useState([]);
  const sourceLines = useRef(0);
  const [incidentMode, setIncidentMode] = useState(true), [incidentView, setIncidentView] = useState({});
  const logBatchBufferRef = useRef(null);
  const awaitingLogPaint = useRef(null);
  const markerContextRef = useRef({ entries: [], deviceId: '', count: 0 });
  const loadedWindowRef = useRef([]);
  const [truncated, setTruncated] = useState(false);
  const [sourceLabel, setSourceLabel] = useState('');
  const [captureDeviceId, setCaptureDeviceId] = useState('');
  const [sourceIdentity, setSourceIdentity] = useState('');
  const preferenceDevice = source === 'file' ? '' : captureDeviceId || deviceId;
  const viewPreferences = useLogViewPreferences(preferenceDevice, source);
  const setViewField = viewPreferences.setField;
  const forTargetView = viewPreferences.forTarget, setTargetField = viewPreferences.setTargetField;
  const targetViewReaderRef = useRef(forTargetView);
  useLayoutEffect(() => { targetViewReaderRef.current = forTargetView; }, [forTargetView]);
  const readTargetView = useCallback((target, targetSource) => targetViewReaderRef.current(target, targetSource), []);
  const flushViewPreferences = viewPreferences.retry;
  const [paused, setPaused] = useState(false), [timeRange, setTimeRange] = useState({ kind: 'all' });
  const [documentId, setDocumentId] = useState(() => crypto.randomUUID());
  const [sidePanel, setSidePanel] = useState(''), [selectedIssue, setSelectedIssue] = useState(null), [detailEntry, setDetailEntry] = useState(null);
  const [archiveState, setArchiveState] = useState(null), [importState, setImportState] = useState(null), [diagnosticError, setDiagnosticError] = useState('');
  const [enabledRules, setEnabledRules] = useState([]), [exportOpen, setExportOpen] = useState(false), [analysisScope, setAnalysisScope] = useState(null);
  const [savedDocumentKey, setSavedDocumentKey] = useState(''), [initialLogStateLoaded, setInitialLogStateLoaded] = useState(false), [hydrateError, setHydrateError] = useState('');
  const latestDocument = useRef(null), refreshLogStateRef = useRef(null), commitResetRef = useRef(null), sourceEventRevision = useRef(0);
  const importRequestRef = useRef(''), importFlightRef = useRef(false), importEpochRef = useRef(0), pendingImportReset = useRef(null), pendingImportProgress = useRef(null), ignoredImports = useRef(new Set());
  const replaceFlightRef = useRef(false), startFlightRef = useRef(false), hydratedRef = useRef(false), mountedRef = useRef(true), aiRequestRef = useRef({ active: false, id: '', retired: new Set() });
  const sourceActionEpoch = useRef(0), stopPromiseRef = useRef(null);
  const conversationEpoch = useRef(0), [conversationReady, setConversationReady] = useState(true);
  const conversationBound = useRef(false), aiPreparing = useRef(false);
  const programmaticScroll = useRef(false);
  const scrollIntentUntil = useRef(0), scrollPointerActive = useRef(false);
  const preferenceTarget = useRef(''), restoringPreference = useRef(null), explicitPreference = useRef('');
  const preparedContext = useRef(null), startingSettings = useRef(null), preparedBufferTarget = useRef('');
  const filterTouched = useRef(false);
  const [evidence, setEvidence] = useState([]);
  const [markers, setMarkers] = useState([]);
  const [markerDraft, setMarkerDraft] = useState(null);
  const [locatedMarkerIdentity, setLocatedMarkerIdentity] = useState('');
  const [locatedEvidence, setLocatedEvidence] = useState(null);
  const evidenceScopeKey = logEvidenceScopeKey(documentId, sourceIdentity);
  const markerIdentities = useMemo(() => { void locale; return new Set(markers.map(marker => logEntryIdentity(marker.entry))); }, [markers, locale]);
  const markerEntryIds = useMemo(() => { void locale; return new Set(markers.map(marker => marker.entry.id)); }, [markers, locale]);
  const evidenceByRef = useMemo(() => { void locale; return new Map(evidence.map(entry => [entry.ref, entry])); }, [evidence, locale]);
  const [aiHistoryReadOnly, setAiHistoryReadOnly] = useState(false);
  const [restoredSessionName, setRestoredSessionName] = useState('');
  const [historyOrigin, setHistoryOrigin] = useState(null);
  const [matchedTurn, setMatchedTurn] = useState(null);
  const [filter, setFilterState] = useState(emptyFilter);
  const [visualQuery, setVisualQuery] = useState({});
  const tools = visualQuery.documentId === documentId ? visualQuery : {};
  const [filterReset, setFilterReset] = useState(0);
  function updateTools(changes) {
    setVisualQuery(previous => ({ ...(previous.documentId === documentId ? previous : {}), ...changes, documentId }));
  }
  const setFilter = useCallback(value => { filterTouched.current = true; setFilterState(value); }, []);
  const [pendingLogContext, setPendingLogContext] = useState(null);
  const [note, setNote] = useState(undefined);
  const [noteType, setNoteType] = useState('info');
  // AI 分析状态
  const findChat = useRef(null);
  const [usageTarget, setUsageTarget] = useState(null);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const aiAnalyzingRef = useRef(false);
  const [aiError, setAiError] = useState('');
  const [aiTurns, setAiTurnsState] = useState([]), [aiRevision, setAiRevision] = useState(0);
  const aiContentVersionRef = useRef({ revision: 0, turns: [] });
  const setAiTurns = useCallback(value => {
    const incoming = typeof value === 'function' ? value(aiTurnsRef.current) : value;
    const next = incoming.map(turn => Object.isFrozen(turn.evidenceRefs) ? turn : { ...turn, evidenceRefs: Object.freeze([...(turn.evidenceRefs || [])]) });
    const version = advanceLogAiRevision(aiContentVersionRef.current, next); aiContentVersionRef.current = version;
    aiTurnsRef.current = next; setAiRevision(version.revision); setAiTurnsState(next);
  }, []);
  const [aiThinkingMode, setAiThinkingMode] = useState(false); // 思考模式开关（默认快速模式）
  const [mapReduceProgress, setMapReduceProgress] = useState(null); // { phase, current, total, lineRange }
  const [contextUsage, setContextUsage] = useState(null); // { usedTokens, maxTokens, percent, messageCount }
  const [aiCustomPrompt, setAiCustomPrompt] = useState('');
  const [aiFullscreen, setAiFullscreen] = useState(false);
  const hasAnalysisAnswer = useMemo(() => aiTurns.some(turn => isLogAnalysisAnswer(turn.content)), [aiTurns]);
  // Keep the stored panel size compatible with existing view preferences.
  const analysisWidth = Math.max(340, viewPreferences.view.aiPanelHeight);
  const focusMode = viewPreferences.view.focusMode;
  const visiblePanel = focusMode ? '' : sidePanel;
  const aiPanelOpen = visiblePanel === 'analysis';
  const columnHeaderRef = useRef(null);
  useEffect(() => {
    if (!focusMode) return;
    const onKey = event => { if (!membershipOriginRef.current && shouldExitLogFocus(event)) { event.preventDefault(); setViewField('focusMode', false); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [focusMode, setViewField]);
  const aiListenersRef = useRef([]);
  const aiContentRef = useRef('');
  const aiReasoningRef = useRef('');
  const aiTurnsRef = useRef([]); // 对话轮次 ref
  const [analysisStates, setAnalysisStates] = useState([]);
  const analysisAttemptRef = useRef(null), aiOperationsRef = useRef(new Map()), aiStopFlightRef = useRef(null);
  const planning = useRef(null);
  const aiStreamEpochRef = useRef(0);
  const aiHistoryReadOnlyRef = useRef(false);
  const aiResizingRef = useRef(false);
  // 记录上次发送给 AI 的日志指纹（用于判断追问时日志是否变化）
  const aiLastLogHashRef = useRef('');
  // AI 自动诊断状态
  const [autoDiagnoseEnabled, setAutoDiagnoseEnabled] = useState(true);
  // 日志诊断规则库弹窗状态
  const [ruleLibraryOpen, setRuleLibraryOpen] = useState(false);
  const autoDiagnoseListenersRef = useRef([]);
  // 缓存最后一次检测到异常的 alert，用于"展开监控"时恢复显示（而非显示空状态）
  // 智能日志搜索状态
  const [smartSearchQuery, setSmartSearchQuery] = useState('');
  const [smartSearching, setSmartSearching] = useState(false), smartSearchingRef = useRef(false);
  const [smartSearchProgress, setSmartSearchProgress] = useState(null); // { completed, total, matchedCount }
  const [smartSearchResult, setSmartSearchResult] = useState(null); // { matchedEntries, analysis, query, matchedCount }
  const originalSearch = useRef(null);
  const [followRange, setFollowRange] = useState('evidence');
  const [analysisMode, setAnalysisMode] = useState('smart');
  const [smartSearchMatchedIds, setSmartSearchMatchedIds] = useState(new Set()); // 匹配的 entry ID 集合
  const [smartSearchIncremental, setSmartSearchIncremental] = useState([]); // 增量累积的匹配条目（流式显示）
  const [searchViewId, setSearchViewId] = useState(0);
  const smartSearchListenersRef = useRef([]);
  const smartRequestRef = useRef({ active: false, id: '', retired: new Set() });
  const isCurrentAnalysisAttempt = useCallback(attempt => mountedRef.current && analysisAttemptRef.current === attempt && !aiHistoryReadOnlyRef.current
    && logAnalysisAttemptMatches(attempt, latestDocument.current?.documentId, captureSessionRef.current.sourceIdentity || ''), []);
  const updateAnalysisAttempt = useCallback((attempt, patch) => {
    if (!isCurrentAnalysisAttempt(attempt)) return false;
    Object.assign(attempt, patch);
    setAnalysisStates(previous => {
      const state = { status: attempt.status, error: attempt.error || '', sentRequests: attempt.sentRequests || 0 }, old = previous[attempt.turnIndex];
      if (old?.status === state.status && old?.error === state.error && old?.sentRequests === state.sentRequests) return previous;
      const next = [...previous]; next[attempt.turnIndex] = state; return next;
    });
    return true;
  }, [isCurrentAnalysisAttempt]);
  const flushAnalysisAttempt = useCallback(attempt => {
    if (!isCurrentAnalysisAttempt(attempt)) return;
    const turns = [...aiTurnsRef.current], turn = turns[attempt.turnIndex];
    if (turn) { turns[attempt.turnIndex] = { ...turn, content: aiContentRef.current, reasoning: aiReasoningRef.current,
      ...(attempt.streamEnded && isLogAnalysisAnswer(aiContentRef.current) ? { reviewStatus: 'completed', modelRef: attempt.reviewModel } : {}),
      ...(attempt.streamEnded && aiReasoningRef.current ? { reasoningExpanded: false } : {}) }; setAiTurns(turns); }
  }, [isCurrentAnalysisAttempt, setAiTurns]);
  const finishAnalysisAttempt = useCallback((attempt, status, error = '') => {
    if (!isCurrentAnalysisAttempt(attempt)) return;
    flushAnalysisAttempt(attempt);
    if (status === 'completed' && attempt.streamEnded && isLogAnalysisAnswer(aiContentRef.current)) {
      aiLastLogHashRef.current = attempt.fingerprint;
      setAiCustomPrompt(previous => previous === attempt.composerDraft ? '' : previous);
    } else { aiLastLogHashRef.current = ''; if (status === 'completed') status = 'empty'; }
    updateAnalysisAttempt(attempt, { status, error });
    const operation = aiRequestRef.current; operation.active = false;
    retireLogAnalysisRequest(operation, operation.id);
    aiAnalyzingRef.current = false; setAiAnalyzing(false); setMapReduceProgress(null);
  }, [isCurrentAnalysisAttempt, flushAnalysisAttempt, updateAnalysisAttempt]);
  const applyAnalysisOperation = useCallback(analysis => {
    const attempt = analysisAttemptRef.current;
    if (!analysis || !isCurrentAnalysisAttempt(attempt) || !logAnalysisAttemptMatches(attempt, latestDocument.current?.documentId, captureSessionRef.current.sourceIdentity || '', analysis.id)) return;
    attempt.sentRequests = Math.max(attempt.sentRequests || 0, analysis.usage?.sentRequests || 0);
    if (analysis.status === 'cancelled') { if (!['stopped', 'failed'].includes(attempt.status)) finishAnalysisAttempt(attempt, 'cancelled'); }
    else if (analysis.status === 'failed') { if (!['cancelled', 'stopped'].includes(attempt.status)) finishAnalysisAttempt(attempt, 'failed', attempt.error || tr('本次分析未能完成，请重试。')); }
    else if (analysis.status === 'completed') { if (!isLogAnalysisTerminal(attempt.status)) finishAnalysisAttempt(attempt, 'empty'); }
    else if (!isLogAnalysisTerminal(attempt.status)) {
      const phase = logAnalysisPhase(analysis.phase);
      updateAnalysisAttempt(attempt, { status: phase === 'sending' && attempt.status === 'responding' ? 'responding' : phase });
    }
  }, [isCurrentAnalysisAttempt, finishAnalysisAttempt, updateAnalysisAttempt]);
  useEffect(() => window.electronAPI?.onAiOutboundChanged?.(payload => {
    const operations = Array.isArray(payload?.operations) ? payload.operations.slice(-12) : [];
    aiOperationsRef.current = new Map(operations.map(operation => [operation.id, operation]));
    applyAnalysisOperation(aiOperationsRef.current.get(aiRequestRef.current.id));
  }), [applyAnalysisOperation]);
  useLayoutEffect(() => { smartSearchingRef.current = smartSearching; }, [smartSearching]);
  // 当前搜索会话 ID：用于过滤旧搜索会话的事件，防止"停止→重新搜索"时
  // 旧搜索的 complete/chunk/progress 事件污染新搜索状态
  const searchSessionRef = useRef(0);
  const logListenersRef = useRef([]);
  const deferredFilter = useDeferredValue(filter);
  const logScrollRef = useRef(null);
  const logViewportRafRef = useRef(null);
  const logAutoScrollRafRef = useRef(null);
  const pendingLogViewportRef = useRef(null);
  const [logViewport, setLogViewport] = useState({ scrollTop: 0, height: 0 });
  // H7: onResizeStart 全局监听器泄漏修复 - 存储 mousemove/mouseup 监听器，组件卸载时清理
  const resizeListenersRef = useRef(null);
  // H6: 列宽拖拽 requestAnimationFrame 节流
  const colResizeRafRef = useRef(null);
  // M8: 过滤输入防抖 - 本地状态保持输入响应，防抖 setFilter
  const filterDebounceRef = useRef(null);
  const [filterTextInput, setFilterTextInput] = useState('');
  // M9: 导出分批处理状态
  const [copying, setCopying] = useState(false);
  // M13: 加载状态
  const [loading, setLoading] = useState(false);
  // L1: 智能滚动 - 仅在用户已滚动到底部时自动跟随
  const autoScrollRef = useRef(true);
  // UX1: note 自动清除定时器
  const noteTimerRef = useRef(null);
  // 多缓冲区抓取：默认仅 main（与原行为一致）
  // 可选项：main / system / radio / events / crash / kernel
  const isHarmonyTarget = deviceId.startsWith('hdc:');
  const isHarmonyLog = captureDeviceId.startsWith('hdc:') || entries.slice(0, 64).some(entry => entry.logFormat === 'hilog');
  const LOG_BUFFERS = isHarmonyTarget ? [
    { id: 'app', label: tr('应用日志'), desc: 'HiLog app' }, { id: 'core', label: tr('系统日志'), desc: 'HiLog core' },
    { id: 'init', label: tr('启动日志'), desc: 'HiLog init' }, { id: 'kmsg', label: tr('内核日志'), desc: tr('内核日志须单独选择。') },
  ] : [
    { id: 'main', label: tr("主日志"), desc: tr("应用与大部分系统日志（默认）") },
    { id: 'system', label: tr("系统日志"), desc: tr("SystemServer、系统服务") },
    { id: 'radio', label: tr("通信日志"), desc: 'Telephony / Wi-Fi / Bluetooth' },
    { id: 'events', label: tr("事件日志"), desc: tr("二进制事件统计") },
    { id: 'crash', label: tr("崩溃日志"), desc: tr("应用 crash 栈") },
    { id: 'kernel', label: tr("内核日志"), desc: tr("Linux kernel 日志") }
  ];
  const [buffers, setBuffers] = useState(['main']);
  const [scopeBuffers, setScopeBuffers] = useState(['main']);
  const rememberedFilter = source === 'file' || captureDeviceId && captureDeviceId !== deviceId ? forTargetView(deviceId, 'realtime').filter : filter;
  const worksetMemory = useLogWorksetMemory({ deviceId, filter: rememberedFilter, buffers });
  const compatibleBuffers = useMemo(() => buffers.filter(id => (isHarmonyTarget ? ['app', 'core', 'init', 'kmsg'] : ['main', 'system', 'radio', 'events', 'crash', 'kernel']).includes(id)), [buffers, isHarmonyTarget]);
  const selectedBuffers = compatibleBuffers;
  const preferenceKey = JSON.stringify([preferenceDevice, source]);

  function configureDevice(value) {
    const saved = readTargetView(value, 'realtime');
    setDeviceId(value); setBuffers(compatibleFor(value, saved.hasSavedView ? saved.buffers : value.startsWith('hdc:') ? [] : ['main']));
    preparedBufferTarget.current = value;
    if (preparedContext.current?.deviceId !== value) preparedContext.current = null;
    if (!latestDocument.current?.entries.length && !latestDocument.current?.markers.length && !latestDocument.current?.aiTurns.length) {
      filterTouched.current = false; if (!saved.hasSavedView) applyRememberedFilter({});
    }
  }
  const applyRememberedFilter = useCallback(value => { clearTimeout(filterDebounceRef.current); setFilterState(value); setFilterTextInput(value.text || ''); }, []);
  useEffect(() => {
    if (!initialLogStateLoaded || preferenceTarget.current === preferenceKey) return;
    preferenceTarget.current = preferenceKey;
    if (explicitPreference.current === preferenceKey || filterTouched.current) { explicitPreference.current = ''; restoringPreference.current = null; return; }
    if (!viewPreferences.hasSavedView) { restoringPreference.current = null; return; }
    const restored = normalizeLogFilter(viewPreferences.view.filter);
    restoringPreference.current = { key: preferenceKey, filter: JSON.stringify(restored) };
    applyRememberedFilter(restored);
  }, [preferenceKey, initialLogStateLoaded, viewPreferences.hasSavedView, viewPreferences.view.filter, applyRememberedFilter]);
  useEffect(() => {
    if (!initialLogStateLoaded || preferenceTarget.current !== preferenceKey) return;
    const selected = normalizeLogFilter(filter), key = JSON.stringify(selected), restoring = restoringPreference.current;
    if (restoring?.key === preferenceKey && restoring.filter !== key) return;
    restoringPreference.current = null;
    if (JSON.stringify(viewPreferences.view.filter) !== key) setViewField('filter', selected);
  }, [initialLogStateLoaded, preferenceKey, filter, setViewField, viewPreferences.view.filter]);
  const applyFilterPreset = (preset) => {
    clearTimeout(filterDebounceRef.current);
    updateTools({ scene: null, foreground: null });
    setFilter(normalizeLogFilter(preset.filter));
    setFilterTextInput(preset.filter?.text || '');
    if (!runningRef.current) {
      setBuffers(normalizeLogBuffers(preset.buffers)); preparedBufferTarget.current = deviceId;
      viewPreferences.setTargetField(deviceId, 'realtime', 'buffers', normalizeLogBuffers(preset.buffers));
      if (source === 'file' || !captureDeviceId || deviceId === captureDeviceId) setScopeBuffers(normalizeLogBuffers(preset.buffers));
    }
    else setNote(tr('已套用过滤条件；抓取中的日志类型保持不变。'));
  };

  const applyContext = useCallback((context) => {
      if (!context?.deviceId && !context?.worksetLogs) return;
      if (membershipOriginRef.current) {
        setPendingLogContext({ ...context, manual: true });
        return;
      }
      if (!hydratedRef.current || runningRef.current || aiAnalyzingRef.current || smartSearchingRef.current || importFlightRef.current) {
        setPendingLogContext(context);
        setNote(tr("日志抓取或 AI 分析仍在运行，未切换设备或过滤条件；请先停止后重新打开设备日志"));
        return;
      }
      clearTimeout(filterDebounceRef.current);
      if (context.deviceId) setDeviceId(context.deviceId);
      const restoredFilter = context.worksetLogs ? normalizeLogFilter(context.worksetLogs.filter) : context.packageName ? { pkg: context.packageName } : {};
      const current = latestDocument.current;
      if (context.deviceId && (current?.entries.length || current?.deviceId || current?.source === 'file') && (current.deviceId !== context.deviceId || current.source !== 'realtime')) {
        preparedContext.current = { deviceId: context.deviceId, filter: restoredFilter, buffers: context.worksetLogs ? normalizeLogBuffers(context.worksetLogs.buffers) : null };
        setTargetField(context.deviceId, 'realtime', 'filter', restoredFilter);
        const remembered = context.worksetLogs ? normalizeLogBuffers(context.worksetLogs.buffers) : readTargetView(context.deviceId, 'realtime').buffers;
        setBuffers(compatibleFor(context.deviceId, remembered)); preparedBufferTarget.current = context.deviceId;
        setPendingLogContext(null); setNote(tr('已选择下次采集设备，当前显示来源保持不变；开始新抓取前会提示保存。')); return;
      }
      explicitPreference.current = JSON.stringify([context.deviceId || '', 'realtime']);
      setFilter(restoredFilter);
      setFilterTextInput(restoredFilter.text || '');
      if (context.worksetLogs) {
        const next = compatibleFor(context.deviceId || '', normalizeLogBuffers(context.worksetLogs.buffers));
        setBuffers(next); preparedBufferTarget.current = context.deviceId || ''; setScopeBuffers(next);
        setTargetField(context.deviceId || '', 'realtime', 'buffers', next);
      }
      setPendingLogContext(null);
      setNote(tr("已选择 {0}{1}，未自动抓取；现有日志保持不变", { 0: context.deviceId, 1: context.packageName ? ` / ${context.packageName}` : '' }));
  }, [readTargetView, setTargetField, setFilter]);
  useEffect(() => {
    if (pendingLogContext && !pendingLogContext.manual && initialLogStateLoaded && !running && !entries.length && !markers.length && !aiTurns.length) applyContext(pendingLogContext);
  }, [pendingLogContext, initialLogStateLoaded, running, entries.length, markers.length, aiTurns.length, applyContext]);
  useEffect(() => {
    const unsubscribe = window.electronAPI?.onLogAnalyzerContext?.(applyContext);
    window.electronAPI?.logAnalyzerGetContext?.().then(applyContext).catch(() => {});
    return () => unsubscribe?.();
  }, [applyContext]);

  const restoreSession = (session, response) => {
    setDeviceClearable(false);
    const restoredId = crypto.randomUUID();
    const identity = typeof response?.sourceIdentity === 'string' ? response.sourceIdentity : '';
    sourceEventRevision.current++;
    awaitingLogPaint.current = null; logBatchBufferRef.current?.reset();
    aiStreamEpochRef.current += 1;
    aiHistoryReadOnlyRef.current = session.aiTurns.length > 0;
    searchSessionRef.current += 1;
    setSmartSearchResult(null);
    setSmartSearchMatchedIds(new Set());
    setSmartSearchIncremental([]);
    setSource(session.source);
    setSourceLabel(session.sourceLabel);
    setCaptureDeviceId(session.deviceId);
    if (session.deviceId) setDeviceId(session.deviceId);
    const restoredWindow = boundLogWindow(session.entries);
    sourceLines.current = session.truncated ? null : session.entries.length;
    setEntries(restoredWindow.entries); loadedWindowRef.current = restoredWindow.entries;
    setTruncated(session.truncated || restoredWindow.omittedRows > 0);
    clearTimeout(filterDebounceRef.current); setFilter(normalizeLogFilter(session.filter)); setFilterTextInput(session.filter?.text || '');
    setScopeBuffers(Array.isArray(session.buffers) ? [...session.buffers] : ['main']);
    if (session.source === 'realtime') { setBuffers(Array.isArray(session.buffers) ? [...session.buffers] : ['main']); preparedBufferTarget.current = session.deviceId || ''; }
    explicitPreference.current = JSON.stringify([session.source === 'file' ? '' : session.deviceId || '', session.source]);
    setTargetField(session.source === 'file' ? '' : session.deviceId || '', session.source, 'filter', normalizeLogFilter(session.filter));
    setTargetField(session.source === 'file' ? '' : session.deviceId || '', session.source, 'buffers', Array.isArray(session.buffers) ? [...session.buffers] : ['main']);
    setEvidence(restoreLogEvidenceFromSession(session.evidence, logEvidenceScopeKey(restoredId, identity)));
    setMarkers(session.markers || []);
    setMarkerDraft(null);
    setLocatedMarkerIdentity('');
    setLocatedEvidence(null);
    aiTurnsRef.current = session.aiTurns;
    analysisAttemptRef.current = null; setAnalysisStates([]);
    setAiTurns(session.aiTurns);
    aiContentRef.current = '';
    aiReasoningRef.current = '';
    aiLastLogHashRef.current = '';
    setAiCustomPrompt('');
    setAiError('');
    setContextUsage(null);
    setPaused(false); setTimeRange(session.timeRange || { kind: 'all' }); setSelectedIssue(null); setDetailEntry(null); setAnalysisScope(null);
    captureSessionRef.current = { captureId: '', deviceId: session.deviceId || '', source: session.source, sourceIdentity: identity };
    setSourceIdentity(identity); hydratedRef.current = true; setInitialLogStateLoaded(true); setHydrateError('');
    runningRef.current = false; aiRequestRef.current.active = false;
    setRunning(false);
    setAiHistoryReadOnly(session.aiTurns.length > 0);
    setRestoredSessionName(session.name);
    setHistoryOrigin({documentId:restoredId, id:session.id, query:response?.keyword || '',retest:session.retest});
    setMatchedTurn(null);
    setSidePanel(previous => session.aiTurns.length > 0 ? 'analysis' : previous === 'analysis' ? '' : previous);
    conversationEpoch.current++; conversationBound.current = false; setConversationReady(true);
    setDocumentId(restoredId);
    setSavedDocumentKey(logDocumentKey({ ...session, documentId: restoredId, aiRevision: aiContentVersionRef.current.revision, timeRange: session.timeRange || { kind: 'all' } }));
    setNote(tr("已恢复“{0}”，没有启动采集或 AI 请求", { 0: session.name }));
  };

  // 日志列表列宽可拖拽调整（每列有 min/max 限制）
  // 列顺序：时间 | 级别 | 包名 | Tag | 消息
  const { ts: tsWidth, pkg: pkgWidth, tag: tagWidth } = viewPreferences.view.colWidths;
  const colWidths = useMemo(() => ({ ts:tsWidth, level:28, pkg:pkgWidth, tag:tagWidth }), [tsWidth, pkgWidth, tagWidth]);
  const setColWidths = useCallback(value => setViewField('colWidths', previous => {
    const next = typeof value === 'function' ? value({ ...previous, level: 28 }) : value;
    return { ts: next.ts, pkg: next.pkg, tag: next.tag };
  }), [setViewField]);
  const colResizeRef = useRef(null); // { col, startX, startWidth }

  function onColResizeStart(e, col) {
    e.preventDefault();
    e.stopPropagation();
    colResizeRef.current = {
      col,
      startX: e.clientX,
      startWidth: colWidths[col]
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  }

  // 同步 running 状态到 ref，供 useEffect 内的事件回调读取
  useEffect(() => {
    runningRef.current = running;
  }, [running]);
  useEffect(() => { captureSessionRef.current = { ...captureSessionRef.current, source, deviceId: captureDeviceId, sourceIdentity }; }, [source, captureDeviceId, sourceIdentity]);

  useEffect(() => {
    aiAnalyzingRef.current = aiAnalyzing;
  }, [aiAnalyzing]);

  useEffect(() => {
    function onMouseMove(ev) {
      if (!colResizeRef.current) return;
      const { col, startX, startWidth } = colResizeRef.current;
      const delta = ev.clientX - startX;
      let newWidth = startWidth + delta;
      // 应用 min/max 限制
      const limits = { ts: [100, 220], pkg: [60, 200], tag: [50, 200] };
      const [min, max] = limits[col] || [50, 300];
      newWidth = Math.round(Math.max(min, Math.min(max, newWidth)));
      // H6: 使用 requestAnimationFrame 节流，避免每次 mousemove 都触发 setColWidths 重渲染
      if (colResizeRafRef.current != null) return;
      colResizeRafRef.current = requestAnimationFrame(() => {
        colResizeRafRef.current = null;
        setColWidths(prev => ({ ...prev, [col]: newWidth }));
      });
    }
    function onMouseUp() {
      scrollPointerActive.current = false;
      if (colResizeRef.current) {
        // H6: 取消 pending raf，确保最终状态正确
        if (colResizeRafRef.current != null) {
          cancelAnimationFrame(colResizeRafRef.current);
          colResizeRafRef.current = null;
        }
        colResizeRef.current = null;
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        flushViewPreferences();
      }
    }
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
  }, [setColWidths, flushViewPreferences]);

  const viewSource = smartSearching ? smartSearchIncremental : smartSearchResult ? smartSearchResult.matchedEntries : entries;
  const queryScopeKey = documentId + (smartSearching || smartSearchResult ? ':search:' + searchViewId : ':loaded');
  // Corrections and page keys can contain raw message text: keep them out of
  // persisted filters, saved sessions, and the outbound AI filter context.
  const currentIncidentView = incidentView.scope === queryScopeKey ? incidentView : null;
  const foregroundPids = tools.foreground?.pkg === deferredFilter.pkg && tools.foreground?.source === sourceIdentity
    ? tools.foreground?.pids : undefined;
  const viewFilter = useMemo(() => ({ ...deferredFilter, foregroundPids, hideRepeats: tools.hideRepeats, disableIncidents: !incidentMode,
    splitIncidents: incidentMode ? currentIncidentView?.split : undefined, incidentPage: currentIncidentView?.page }),
  [deferredFilter, foregroundPids, incidentMode, currentIncidentView, tools.hideRepeats]);
  const viewEngine = useLogViewEngine({ entries: viewSource, filter: viewFilter, timeRange, paused, scopeKey: queryScopeKey,
    rules: autoDiagnoseEnabled ? enabledRules : [] });
  const deferLogDisplay = useRef(false);
  useLayoutEffect(() => {
    deferLogDisplay.current = viewEngine.pending && !paused && viewSource === entries;
  }, [viewEngine.pending, paused, viewSource, entries]);
  useLayoutEffect(() => {
    const target = awaitingLogPaint.current;
    if (!target) return;
    const release = () => { if (awaitingLogPaint.current === target) awaitingLogPaint.current = null; };
    if (paused || viewEngine.error || viewSource !== entries) { release(); return; }
    if (viewEngine.windowRows !== target) return; // Old/empty worker reply, not the admitted prefix.
    if (!viewEngine.rows.length || document.visibilityState === 'hidden') { release(); return; }
    let task;
    const frame = requestAnimationFrame(() => { task = setTimeout(release, 0); });
    const fallback = setTimeout(release, 150); // Background/minimized windows may not receive a frame.
    return () => { cancelAnimationFrame(frame); clearTimeout(task); clearTimeout(fallback); };
  }, [entries, paused, viewSource, viewEngine.error, viewEngine.rows, viewEngine.windowRows]);
  const filtered = viewEngine.rows, counts = viewEngine.counts;
  const sourceTransitionBusy = loading || importState?.status === 'reading';
  const queryBlocked = sourceTransitionBusy || viewEngine.selectionPending || Boolean(viewEngine.error) || deferredFilter !== filter || filterTextInput !== (filter.text || '');
  const analysisBlocked = queryBlocked || !conversationReady;
  const snapshotTruncated = truncated || viewEngine.omittedRows > 0 || Boolean(smartSearching || smartSearchResult);
  const clearTargetId = deviceClearable && source === 'realtime' && !restoredSessionName && deviceId === captureDeviceId &&
    devices.some(row => row.id === deviceId && row.status === 'device') ? captureDeviceId : '';
  const documentKey = useMemo(() => logDocumentKey({ documentId, entries, markers, aiTurns, aiRevision, filter, buffers: scopeBuffers, timeRange }),
    [documentId, entries, markers, aiTurns, aiRevision, filter, scopeBuffers, timeRange]);
  const hasUnsaved = Boolean(entries.length || markers.length || aiTurns.length) && documentKey !== savedDocumentKey;
  const reviewKey = useMemo(() => JSON.stringify([documentId, markers.map(marker => [marker.id, marker.note]), filter, scopeBuffers, aiTurns.length, timeRange]),
    [documentId, markers, filter, scopeBuffers, aiTurns.length, timeRange]);
  useLayoutEffect(() => {
    latestDocument.current = { name: restoredSessionName || tr('日志分析 {0}', { 0: new Date().toLocaleString(getLocale()) }), documentId, documentKey, hasUnsaved, aiRevision,
      incidents: incidentMode ? viewEngine.issues : undefined, overflow: viewEngine.ungroupedIssueCount,
      entries, windowRows: viewEngine.windowRows, filtered, source, sourceIdentity, sourceLabel, deviceId: captureDeviceId, filter: { ...filter, text: filterTextInput || undefined },
      buffers: scopeBuffers, aiTurns: aiTurnsRef.current, evidence, markers, timeRange, truncated: snapshotTruncated, paused, selectedIssue, queryBlocked, clearTargetId };
  });
  const close = useLogCloseProtection({ documentId, sourceIdentity, reviewKey, dirty: hasUnsaved, ready: initialLogStateLoaded, getSnapshot,
    getCaptureIdentity: () => captureSessionRef.current, onStop: stopCaptureAndImport, onStopAi: stopAllAnalysis,
    onSaved: sessionSaved, paused, onMessage: setNote });

  useLayoutEffect(() => {
    markerContextRef.current = { entries: viewEngine.windowRows, deviceId: captureDeviceId, count: markers.length };
  }, [viewEngine.windowRows, captureDeviceId, markers.length]);

  const addMarker = useCallback((entry) => {
    const context = markerContextRef.current;
    if (context.count >= MAX_LOG_MARKERS) {
      setNote(tr("问题标记已达 500 个上限，请保存会话后再整理标记；未丢弃任何标记"));
      return;
    }
    setMarkerDraft(captureLogMarker(entry, context.entries, context.deviceId, tr("问题标记"), crypto.randomUUID()));
  }, []);

  function locateMarker(marker) {
    const identity = logEntryIdentity(marker.entry);
    const index = filtered.findIndex(entry => entry.id === marker.entry.id && logEntryIdentity(entry, captureDeviceId) === identity);
    if (index < 0) return tr("原日志不在当前视图中，可能被过滤或已超过显示上限。下方仍保留标记时的上下文；可关闭窗口调整过滤条件后再定位。");
    if (!scrollToLogRow(index)) return tr("日志视图尚未就绪，请稍后再试。");
    setLocatedMarkerIdentity(identity);
    revealLocatedLog();
    return true;
  }

  function revealLocatedLog() {
    if (window.matchMedia?.('(max-width: 1080px)').matches) closeSidePanel(false);
    requestAnimationFrame(() => logScrollRef.current?.focus?.({ preventScroll: true }));
  }

  function scrollToLogRow(index) {
    const scroll = logScrollRef.current;
    if (!scroll) return false;
    autoScrollRef.current = false;
    if (logAutoScrollRafRef.current != null) cancelAnimationFrame(logAutoScrollRafRef.current);
    logAutoScrollRafRef.current = null;
    scroll.scrollTop = Math.max(0, index * LOG_ROW_HEIGHT - scroll.clientHeight / 3);
    syncLogViewport(scroll.scrollTop, scroll.clientHeight);
    return true;
  }

  function locateEvidence(entry) {
    const doc = latestDocument.current;
    const scopeKey = doc?.sourceIdentity === captureSessionRef.current.sourceIdentity
      ? logEvidenceScopeKey(doc?.documentId, doc?.sourceIdentity) : '';
    const match = resolveLogEvidenceRow(entry, { ...doc, scopeKey });
    if (match.status === 'unsupported') return tr("此证据没有可定位的原始记录。");
    if (match.status === 'source-changed') return tr("日志来源已变化，无法在当前列表中定位。");
    if (match.status === 'hidden') {
      const neighborhood = nearbyHiddenLogEvidence(entry, { ...doc, scopeKey });
      if (!neighborhood) return tr("此证据没有可定位的原始记录。");
      setDetailEntry({ ...neighborhood, documentId: doc.documentId, sourceIdentity: doc.sourceIdentity, temporary: true });
      return true;
    }
    if (match.status === 'evicted') return tr("原始日志已不在当前保留范围内。");
    if (match.status !== 'visible' || !scrollToLogRow(match.index)) return tr("日志视图尚未就绪，请稍后再试。");
    if (runningRef.current) setPaused(true);
    setAiFullscreen(false);
    setLocatedEvidence(entry);
    requestAnimationFrame(() => {
      const latest = latestDocument.current;
      if (scopeKey === logEvidenceScopeKey(latest?.documentId, captureSessionRef.current.sourceIdentity)) {
        if (aiFullscreen) {
          const realigned = resolveLogEvidenceRow(entry, { ...latest, scopeKey });
          if (realigned.status !== 'visible' || !scrollToLogRow(realigned.index)) return;
        }
        if (window.matchMedia?.('(max-width: 1080px)').matches) closeSidePanel(false);
        logScrollRef.current?.focus?.({ preventScroll: true });
      }
    });
    return true;
  }

  const syncLogViewport = useCallback((scrollTop, height, followTail = false) => {
    // Let native scrolling move within the overscan. Only advance the virtual
    // window in small batches, keeping half the margin for the next frame.
    const step = LOG_ROW_HEIGHT * (LOG_ROW_OVERSCAN / 2);
    // A pinned viewport depends on the row count, not the previous packet's offset.
    const windowTop = followTail ? null : Math.floor(scrollTop / step) * step;
    const pending = pendingLogViewportRef.current;
    if (pending?.scrollTop === windowTop && pending.height === height) return;
    pendingLogViewportRef.current = { scrollTop:windowTop, height };
    if (logViewportRafRef.current != null) return;
    logViewportRafRef.current = requestAnimationFrame(() => {
      logViewportRafRef.current = null;
      const next = pendingLogViewportRef.current;
      if (!next) return;
      setLogViewport((prev) => (
        prev.scrollTop === next.scrollTop && prev.height === next.height ? prev : next
      ));
    });
  }, []);

  const virtualLogRows = useMemo(() => {
    void locale;
    const total = filtered.length;
    if (total === 0) {
      return { entries: [], start: 0, topOffset: 0, totalHeight: 0 };
    }
    const viewportHeight = logViewport.height || 600;
    if (logViewport.scrollTop === null) {
      const start = Math.max(0, total - Math.ceil(viewportHeight / LOG_ROW_HEIGHT) - LOG_ROW_OVERSCAN / 2);
      return { entries: filtered.slice(start), start, topOffset: start * LOG_ROW_HEIGHT, totalHeight: total * LOG_ROW_HEIGHT };
    }
    const rawStart = Math.floor(logViewport.scrollTop / LOG_ROW_HEIGHT) - LOG_ROW_OVERSCAN;
    const start = Math.min(Math.max(0, rawStart), Math.max(0, total - 1));
    const visibleCount = Math.ceil(viewportHeight / LOG_ROW_HEIGHT) + LOG_ROW_OVERSCAN * 2;
    const end = Math.min(total, start + visibleCount);
    return {
      entries: filtered.slice(start, end),
      start,
      topOffset: start * LOG_ROW_HEIGHT,
      totalHeight: total * LOG_ROW_HEIGHT
    };
  }, [filtered, logViewport, locale]);

  useEffect(() => {
    // L1: 仅在用户已处于底部时自动滚动，避免打断用户浏览；直接滚容器减少虚拟列表额外 DOM。
    if (paused || !autoScrollRef.current || !logScrollRef.current) return;
    if (logAutoScrollRafRef.current != null) {
      cancelAnimationFrame(logAutoScrollRafRef.current);
    }
    logAutoScrollRafRef.current = requestAnimationFrame(() => {
      logAutoScrollRafRef.current = null;
      const el = logScrollRef.current;
      if (!el || !autoScrollRef.current) return;
      programmaticScroll.current = true;
      el.scrollTop = virtualLogRows.totalHeight;
      syncLogViewport(0, logViewport.height || el.clientHeight, true);
      requestAnimationFrame(() => { programmaticScroll.current = false; });
    });
  }, [virtualLogRows.totalHeight, paused, logViewport.height, syncLogViewport]);

  useEffect(() => {
    const el = logScrollRef.current;
    if (!el) return;
    const updateViewport = () => syncLogViewport(el.scrollTop, el.clientHeight, autoScrollRef.current);
    updateViewport();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateViewport);
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, [syncLogViewport]);

  useEffect(() => {
    let disposed = false;
    mountedRef.current = true;
    const batchBuffer = createLogBatchBuffer(({ entries: batch, truncated: batchTruncated, replaceWindow }, paced) => {
      const previous = replaceWindow ? [] : loadedWindowRef.current, rows = appendLogWindow(previous, batch);
      if (batchTruncated || rows.length < previous.length + batch.length) setTruncated(true);
      awaitingLogPaint.current = paced ? rows : null;
      loadedWindowRef.current = rows; setEntries(rows);
    }, { deferDisplay: () => deferLogDisplay.current || awaitingLogPaint.current !== null });
    logBatchBufferRef.current = batchBuffer;

    let hydratingPackets = { key: '', rows: [], truncated: false };
    async function refreshDevices() {
      try {
        const values = await window.electronAPI?.adbListDevices?.();
        if (!disposed && Array.isArray(values)) setDevices(values.map(device => ({ ...device, status: 'device', label: device.model ? device.model + ' · ' + device.id : device.id })));
      } catch (failure) { if (!disposed) { setNote(failure.message); setNoteType('error'); } }
    }
    function resetAnalysis() {
      aiStreamEpochRef.current++; const request = aiRequestRef.current;
      if (request.id) request.retired.add(request.id); request.active = false; request.id = '';
      if (aiAnalyzingRef.current) void window.electronAPI?.aiStopAnalyze?.().catch(() => {});
      if (smartSearchingRef.current) void window.electronAPI?.smartSearchStop?.().catch(() => {});
      aiAnalyzingRef.current = false; smartSearchingRef.current = false;
      setAiAnalyzing(false); setSmartSearching(false); searchSessionRef.current++;
      setSmartSearchResult(null); setSmartSearchIncremental([]); setSmartSearchMatchedIds(new Set());
      setSmartSearchProgress(null); setMapReduceProgress(null); setAnalysisScope(null);
      aiContentRef.current = ''; aiReasoningRef.current = ''; aiLastLogHashRef.current = ''; setAiTurns([]);
      analysisAttemptRef.current = null; setAnalysisStates([]);
      setEvidence([]); setMarkers([]); setMarkerDraft(null); setAiError(''); setSidePanel(previous => previous === 'analysis' ? '' : previous);
      aiHistoryReadOnlyRef.current = false; setAiHistoryReadOnly(false); setRestoredSessionName('');
      conversationEpoch.current++; conversationBound.current = false; setConversationReady(true);
    }
    function commitReset(payload) {
      if (disposed || !payload || !['file', 'realtime'].includes(payload.source)) return;
      if (payload.source === 'file' && payload.reason === 'import-completed') {
        if (ignoredImports.current.has(payload.requestId)) return;
        if (importFlightRef.current && !importRequestRef.current) { pendingImportReset.current = payload; return; }
        if (!importRequestRef.current || payload.requestId !== importRequestRef.current) return;
      }
      sourceEventRevision.current++; awaitingLogPaint.current = null;
      if (payload.reason === 'capture-started' && payload.source === 'realtime') batchBuffer.beginCapture();
      else batchBuffer.reset();
      hydratingPackets = { key: '', rows: [], truncated: false };
      if (payload.reason === 'cleared') {
        // Finished searches are also list sources; their old rows must not survive a clear.
        setSmartSearchResult(null); setSmartSearchIncremental([]); setSmartSearchMatchedIds(new Set());
      } else { resetAnalysis(); setDeviceClearable(false); }
      const bounded = boundLogWindow(payload.entries || []), rows = bounded.entries, identity = typeof payload.sourceIdentity === 'string' ? payload.sourceIdentity : '';
      sourceLines.current = payload.sourceLines ?? payload.import?.lineCount ?? (payload.truncated ? null : rows.length);
      captureSessionRef.current = { source: payload.source, deviceId: payload.deviceId || '', captureId: payload.captureId || '', sourceIdentity: identity, buffers: payload.buffers || [] };
      const requested = startingSettings.current?.deviceId === payload.deviceId ? startingSettings.current : null;
      if (payload.reason === 'capture-started') {
        filterTouched.current = false;
        if (requested) { explicitPreference.current = JSON.stringify([payload.deviceId || '', 'realtime']); applyRememberedFilter(requested.filter); }
        const actualBuffers = Array.isArray(payload.buffers) ? payload.buffers : requested?.buffers || [];
        setBuffers(actualBuffers); preparedBufferTarget.current = payload.deviceId || ''; setScopeBuffers(actualBuffers);
        setTargetField(payload.deviceId || '', 'realtime', 'buffers', actualBuffers);
        preparedContext.current = null; startingSettings.current = null;
      } else if (payload.source === 'file' && payload.reason === 'import-completed') {
        filterTouched.current = false; setScopeBuffers([]);
      }
      setSource(payload.source); setCaptureDeviceId(payload.deviceId || ''); setSourceIdentity(identity);
      if (payload.source === 'realtime' && payload.deviceId) setDeviceId(payload.deviceId);
      setSourceLabel(payload.sourceLabel || payload.fileName || (payload.source === 'file' ? tr('日志文件') : tr('设备 {0}', { 0: payload.deviceId || '' })));
      setEntries(rows); loadedWindowRef.current = rows; setTruncated(payload.truncated === true || bounded.omittedRows > 0);
      setDocumentId(crypto.randomUUID()); setSelectedIssue(null); setDetailEntry(null); setTimeRange({ kind: 'all' }); setPaused(false); autoScrollRef.current = true; scrollIntentUntil.current = 0; scrollPointerActive.current = false;
      hydratedRef.current = true; setInitialLogStateLoaded(true); setHydrateError(''); setNote(undefined);
      if (payload.source === 'file') {
        setRunning(false); runningRef.current = false; setImportState(payload.import || { requestId: payload.requestId, status: 'completed', keptCount: rows.length });
        importFlightRef.current = false; importRequestRef.current = ''; setLoading(false); setArchiveState(null);
      }
    }
    commitResetRef.current = commitReset;
    async function loadInitialState() {
      const revision = sourceEventRevision.current;
      try {
        if (!window.electronAPI?.logGetState) {
          if (!window.electronAPI) { hydratedRef.current = true; setInitialLogStateLoaded(true); return; }
          throw new Error(tr('日志服务不可用，请重启桌面应用后重试。'));
        }
        const state = await window.electronAPI.logGetState();
        if (disposed || sourceEventRevision.current !== revision) return;
        if (!state || !['realtime', 'file'].includes(state.source)) throw new Error(tr('日志状态读取失败，请重试；当前内容保持不变。'));
        const identity = typeof state.sourceIdentity === 'string' ? state.sourceIdentity : '';
        captureSessionRef.current = { source: state.source, deviceId: state.deviceId || '', captureId: state.captureId || '', sourceIdentity: identity, buffers: state.buffers || [] };
        setDeviceClearable(state.canClearBoth === true);
        const actualBuffers = Array.isArray(state.buffers) ? state.buffers : state.source === 'file' ? [] : compatibleFor(state.deviceId || '', readTargetView(state.deviceId || '', state.source).buffers);
        setScopeBuffers(actualBuffers);
        if (state.source === 'realtime' && state.deviceId) { setBuffers(actualBuffers); preparedBufferTarget.current = state.deviceId; }
        setSource(state.source); setCaptureDeviceId(state.deviceId || ''); setSourceIdentity(identity);
        setRunning(state.running === true); runningRef.current = state.running === true;
        if (state.deviceId) setDeviceId(state.deviceId);
        awaitingLogPaint.current = null;
        const bounded = boundLogWindow(state.entries || []), rows = bounded.entries;
        sourceLines.current = state.sourceLines ?? (state.truncated ? null : rows.length);
        setEntries(rows); loadedWindowRef.current = rows; setTruncated(state.truncated === true || bounded.omittedRows > 0);
        setSourceLabel(state.sourceLabel || (state.source === 'file' ? state.import?.fileName || tr('日志文件') : state.deviceId ? tr('设备 {0}', { 0: state.deviceId }) : ''));
        setArchiveState(state.archive || null); setImportState(state.import || null);
      if (state.recovery?.notice) { setNote(state.recovery.notice); setNoteType('info'); setTruncated(true); }
        if (state.import?.status === 'reading') { importRequestRef.current = state.import.requestId; importFlightRef.current = true; }
        const packetKey = JSON.stringify([state.source, state.captureId || '', state.deviceId || '', identity]);
        if (hydratingPackets.key === packetKey) {
          if (hydratingPackets.sourceLines != null) sourceLines.current = Math.max(sourceLines.current ?? 0, hydratingPackets.sourceLines);
          const ids = new Set(rows.map(row => row.id)); batchBuffer.push({ entries: hydratingPackets.rows.filter(row => !ids.has(row.id)), truncated: hydratingPackets.truncated });
        }
        hydratingPackets = { key: '', rows: [], truncated: false }; hydratedRef.current = true; setInitialLogStateLoaded(true); setHydrateError('');
      } catch (failure) { if (!disposed && sourceEventRevision.current === revision) { setHydrateError(failure.message); setInitialLogStateLoaded(false); } }
    }
    refreshLogStateRef.current = loadInitialState;
    function setupLogListeners() {
      const listeners = [];
      const listen = (method, callback) => { const off = window.electronAPI?.[method]?.(callback); if (off) listeners.push(off); };
      listen('onLogCaptureState', value => {
        const current = captureSessionRef.current;
        if (value.source !== 'realtime' || current.source !== 'realtime' || value.captureId !== current.captureId || value.deviceId !== current.deviceId
          || value.sourceIdentity && current.sourceIdentity && value.sourceIdentity !== current.sourceIdentity) return;
        if (typeof value.canClearBoth === 'boolean') setDeviceClearable(value.canClearBoth);
        if (value.sourceLines != null) sourceLines.current = value.sourceLines;
        runningRef.current = value.running === true; setRunning(value.running === true);
      if (value.recovery?.notice) { setNote(value.recovery.notice); setNoteType('info'); setTruncated(true); }
        if (value.omittedLines) { setTruncated(true); setNote(tr('已跳过 {0} 条超长日志，当前显示与归档可能不完整。', { 0: value.omittedLines })); }
        if (!value.running) { setNote(value.error || tr('日志采集已结束。')); setNoteType(value.error ? 'error' : 'info'); }
      });
      listen('onLogReset', commitReset);
      listen('onLogAppendBatch', payload => {
        if (!payload || payload.source !== 'realtime') return;
        if (!hydratedRef.current) {
          const key = JSON.stringify([payload.source, payload.captureId || '', payload.deviceId || '', payload.sourceIdentity || '']);
          const previous = hydratingPackets.key === key ? hydratingPackets.rows : [], incoming = payload.entries || [], rows = appendLogWindow(previous, incoming);
          hydratingPackets = { key, rows, sourceLines: payload.sourceLines, truncated: payload.truncated === true || hydratingPackets.truncated || rows.length < previous.length + incoming.length };
          return;
        }
        const current = captureSessionRef.current;
        if (current.source !== payload.source || current.captureId !== payload.captureId || current.deviceId !== payload.deviceId
          || payload.sourceIdentity && current.sourceIdentity && payload.sourceIdentity !== current.sourceIdentity) return;
        const firstPacket = !loadedWindowRef.current.length && payload.entries?.length > 0;
        sourceLines.current = payload.sourceLines ?? null;
        batchBuffer.push(payload);
        if (firstPacket && !batchBuffer.isCapture) batchBuffer.flush();
      });
      listen('onLogImportState', value => {
        if (ignoredImports.current.has(value.requestId)) return;
        if (value.requestId !== importRequestRef.current) { if (importFlightRef.current && !importRequestRef.current) pendingImportProgress.current = value; return; }
        setImportState(value);
        if (['cancelled', 'failed'].includes(value.status)) { importFlightRef.current = false; setLoading(false); if (value.error) { setNote(value.error); setNoteType('error'); } }
      });
      listen('onLogArchiveState', value => {
        if (captureSessionRef.current.source !== 'realtime' || value.captureId !== captureSessionRef.current.captureId) return;
        setArchiveState(value);
      });
      logListenersRef.current = listeners;
    }
    setupLogListeners();

    // AI 流式事件监听
    function setupAiListeners() {
      const listeners = [];
      const accept = (payload, bind = false) => {
        const operation = aiRequestRef.current, id = payload?.requestId;
        if (!id) return false;
        if (!operation.active || aiHistoryReadOnlyRef.current || operation.documentId !== latestDocument.current?.documentId
          || operation.sourceIdentity !== (captureSessionRef.current.sourceIdentity || '')) {
          retireLogAnalysisRequest(operation, id); return false;
        }
        if (operation.retired.has(id) || operation.id && operation.id !== id) return false;
        if (!operation.id) { if (!bind) return false; operation.id = id; if (analysisAttemptRef.current) analysisAttemptRef.current.requestId = id; }
        return true;
      };
      const acceptTerminal = payload => {
        const attempt = analysisAttemptRef.current, id = payload?.requestId;
        return isCurrentAnalysisAttempt(attempt) && aiRequestRef.current.id === id
          && logAnalysisAttemptMatches(attempt, latestDocument.current?.documentId, captureSessionRef.current.sourceIdentity || '', id);
      };
      if (window.electronAPI && window.electronAPI.onAiStreamStart) {
        const offStart = window.electronAPI.onAiStreamStart((payload) => {
          if (!accept(payload, true)) return;
          setAiAnalyzing(true);
          setAiError('');
          // 重置思考内容（新一轮分析）
          aiReasoningRef.current = '';
          applyAnalysisOperation(aiOperationsRef.current.get(payload.requestId));
        });
        listeners.push(offStart);
      }
      if (window.electronAPI && window.electronAPI.onAiStreamChunk) {
        // 高频节流 + requestAnimationFrame：60ms 间隔刷新，配合 rAF 保证浏览器渲染帧对齐
        let aiFlushTimer = null;
        let aiRafPending = false;
        let aiPendingFlush = null;
        const offChunk = window.electronAPI.onAiStreamChunk((payload) => {
          if (!accept(payload)) return;
          const streamEpoch = aiStreamEpochRef.current;
          const attempt = analysisAttemptRef.current;
          aiPendingFlush = { attempt, streamEpoch };
          updateAnalysisAttempt(attempt, { status: 'responding' });
          // 收到首个 chunk 说明压缩/分块已完成，清除进度状态
          setMapReduceProgress(null);
          if (payload.type === 'reasoning') {
            aiReasoningRef.current += payload.text;
          } else {
            aiContentRef.current += payload.text;
          }
          if (!aiFlushTimer) {
            aiFlushTimer = setTimeout(() => {
              aiFlushTimer = null;
              if (!aiRafPending) {
                aiRafPending = true;
                requestAnimationFrame(() => {
                  aiRafPending = false;
                  const pending = aiPendingFlush; aiPendingFlush = null;
                  if (!pending || pending.streamEpoch !== aiStreamEpochRef.current) return;
                  // 更新当前轮的 reasoning/content
                  flushAnalysisAttempt(pending.attempt);
                });
              }
            }, 60);
          }
        });
        listeners.push(() => {
          if (aiFlushTimer) { clearTimeout(aiFlushTimer); aiFlushTimer = null; }
          offChunk();
        });
      }
      if (window.electronAPI && window.electronAPI.onAiStreamEnd) {
        const offEnd = window.electronAPI.onAiStreamEnd((payload) => {
          if (!acceptTerminal(payload)) return;
          const attempt = analysisAttemptRef.current;
          if (['cancelled', 'stopped', 'stopping', 'failed'].includes(attempt.status)) return;
          attempt.reviewModel = payload.reviewModel;
          attempt.streamEnded = true; finishAnalysisAttempt(attempt, 'completed');
          refreshContextUsage();
        });
        listeners.push(offEnd);
      }
      if (window.electronAPI && window.electronAPI.onAiStreamError) {
        const offErr = window.electronAPI.onAiStreamError((payload) => {
          if (!acceptTerminal(payload)) return;
          const attempt = analysisAttemptRef.current;
          if (['cancelled', 'stopped', 'stopping'].includes(attempt.status)) return;
          finishAnalysisAttempt(attempt, 'failed', payload.error || tr('分析失败'));
        });
        listeners.push(offErr);
      }
      if (window.electronAPI && window.electronAPI.onAiMapReduceProgress) {
        const offMr = window.electronAPI.onAiMapReduceProgress((payload) => {
          if (!accept(payload, true)) return;
          setMapReduceProgress(payload);
        });
        listeners.push(offMr);
      }
      aiListenersRef.current = listeners;
    }
    setupAiListeners();

    async function refreshRules() {
      try {
        const result = await window.electronAPI?.autoDiagnoseRulesList?.();
        if (!disposed && result?.ok) { setEnabledRules(result.rules || []); setDiagnosticError(''); }
        else if (!disposed && result) setDiagnosticError(result.error || tr('无法读取诊断规则，请重试。'));
      } catch (failure) { if (!disposed) setDiagnosticError(failure.message); }
    }
    void refreshRules();
    void window.electronAPI?.autoDiagnoseStatus?.().then(value => { if (!disposed && value?.ok) setAutoDiagnoseEnabled(value.enabled === true); }).catch(() => {});
    const offIncomplete = window.electronAPI?.onAutoDiagnoseIncomplete?.(value => {
      if (!disposed) setDiagnosticError(value?.error || value?.message || tr('部分诊断规则未完成，未将未扫描的日志视为正常。'));
    });
    autoDiagnoseListenersRef.current = offIncomplete ? [offIncomplete] : [];

    // 智能日志搜索：监听搜索进度和结果
    function setupSmartSearchListeners() {
      const listeners = [];
      const accept = (payload, bind = false) => {
        const request = smartRequestRef.current, id = payload?.requestId;
        if (!id || !request.active || request.documentId !== latestDocument.current?.documentId || request.sourceIdentity !== (captureSessionRef.current.sourceIdentity || '')) return false;
        if (request.retired.has(id) || request.id && request.id !== id) return false;
        if (!request.id) { if (!bind) return false; request.id = id; }
        return true;
      };
      if (window.electronAPI) {
        if (window.electronAPI.onSmartSearchStart) {
          const off = window.electronAPI.onSmartSearchStart((payload) => {
            // 会话 ID 过滤：忽略旧搜索会话的事件，防止"停止→重新搜索"时旧事件污染新搜索
            if (!accept(payload, true)) return;
            setSmartSearching(true);
            setSmartSearchProgress({ completed: 0, total: payload.totalChunks, matchedCount: 0 });
            setSmartSearchResult(null);
            setSmartSearchMatchedIds(new Set());
            setSmartSearchIncremental([]); // 清空增量列表
          });
          listeners.push(off);
        }
        if (window.electronAPI.onSmartSearchProgress) {
          const off = window.electronAPI.onSmartSearchProgress((payload) => {
            // 会话 ID 过滤：忽略旧搜索会话的进度事件
            if (!accept(payload)) return;
            setSmartSearchProgress(payload);
          });
          listeners.push(off);
        }
        // 增量推送：每完成一个分块就追加匹配条目，用户能看到结果逐步出现
        if (window.electronAPI.onSmartSearchChunk) {
          const off = window.electronAPI.onSmartSearchChunk((payload) => {
            // 会话 ID 过滤：忽略旧搜索会话的分块结果，防止旧结果混入新搜索
            if (!accept(payload)) return;
            setSmartSearchIncremental(prev => appendLogWindow(prev, payload.entries));
          });
          listeners.push(off);
        }
        if (window.electronAPI.onSmartSearchComplete) {
          const off = window.electronAPI.onSmartSearchComplete((payload) => {
            // 会话 ID 过滤：忽略旧搜索会话的完成事件
            // 关键修复：旧搜索被停止后仍会发送 complete 事件，若不过滤会错误地
            // 将 smartSearching 置为 false，中断新搜索，并清空增量结果导致"匹配 0 条"
            if (!accept(payload)) return;
            smartRequestRef.current.active = false; smartRequestRef.current.retired.add(payload.requestId);
            smartSearchingRef.current = false;
            setSmartSearching(false);
            setSmartSearchProgress(null);
            setSmartSearchIncremental([]); // 清空增量列表，使用最终结果
            if (payload.ok && !payload.aborted) {
              const bounded = boundLogWindow(payload.matchedEntries || []);
              setSmartSearchResult({ ...payload, matchedEntries: bounded.entries, truncated: payload.truncated === true || bounded.omittedRows > 0 });
              const idSet = new Set(bounded.entries.map(e => e.id));
              setSmartSearchMatchedIds(idSet);
            }
          });
          listeners.push(off);
        }
      }
      smartSearchListenersRef.current = listeners;
    }
    setupSmartSearchListeners();

    refreshDevices();
    loadInitialState();

    return () => {
      disposed = true;
      mountedRef.current = false; aiStreamEpochRef.current++;
      planning.current?.abort();
      if (refreshLogStateRef.current === loadInitialState) refreshLogStateRef.current = null;
      if (commitResetRef.current === commitReset) commitResetRef.current = null;
      awaitingLogPaint.current = null; batchBuffer.reset();
      if (logBatchBufferRef.current === batchBuffer) logBatchBufferRef.current = null;
      logListenersRef.current.forEach(off => off && off());
      aiListenersRef.current.forEach(off => off && off());
      autoDiagnoseListenersRef.current.forEach(off => off && off());
      smartSearchListenersRef.current.forEach(off => off && off());
      // H7: 清理可能残留的 onResizeStart 全局监听器（拖拽过程中卸载时）
      if (resizeListenersRef.current) {
        document.removeEventListener('mousemove', resizeListenersRef.current.onMouseMove);
        document.removeEventListener('mouseup', resizeListenersRef.current.onMouseUp);
        resizeListenersRef.current = null;
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
      }
      // M8: 清理 filter 防抖定时器
      if (filterDebounceRef.current) {
        clearTimeout(filterDebounceRef.current);
        filterDebounceRef.current = null;
      }
      // H6: 清理 pending raf
      if (colResizeRafRef.current != null) {
        cancelAnimationFrame(colResizeRafRef.current);
        colResizeRafRef.current = null;
      }
      // 虚拟日志列表：清理 pending viewport raf
      if (logViewportRafRef.current != null) {
        cancelAnimationFrame(logViewportRafRef.current);
        logViewportRafRef.current = null;
      }
      if (logAutoScrollRafRef.current != null) {
        cancelAnimationFrame(logAutoScrollRafRef.current);
        logAutoScrollRafRef.current = null;
      }
      // UX1: 清理 note 自动清除定时器
      if (noteTimerRef.current) {
        clearTimeout(noteTimerRef.current);
        noteTimerRef.current = null;
      }
    };
  }, [applyRememberedFilter, readTargetView, setAiTurns, setTargetField, isCurrentAnalysisAttempt, applyAnalysisOperation, updateAnalysisAttempt, flushAnalysisAttempt, finishAnalysisAttempt]);

  function getSnapshot(scope = 'loaded') {
    const value = latestDocument.current;
    if (!value) throw new Error(tr('日志视图尚未就绪，请稍后再试。'));
    let rows = scope === 'filtered' ? value.filtered : scope === 'issue' ? value.selectedIssue?.context || [] : value.windowRows;
    if (scope === 'loaded' && !value.paused && value.queryBlocked && !rows.length && value.entries.length) rows = value.entries;
    const selectedMarkers = markersForSnapshot(scope, value.markers, rows, value.deviceId);
    const snapshot = freezeLogSessionSnapshot({ ...value, aiTurns: aiTurnsRef.current, aiRevision: aiContentVersionRef.current.revision, entries: rows, markers: selectedMarkers },
      { rows, name: String(value.name || tr('日志快照')).slice(0, 80) });
    snapshot.uiRevision = logDocumentKey({ ...snapshot, documentId: value.documentId });
    if (historyOrigin?.documentId === value.documentId && historyOrigin.retest) snapshot.retest = historyOrigin.retest;
    snapshot.sourceIdentity = captureSessionRef.current.sourceIdentity || '';
    return snapshot;
  }
  function sessionSaved(snapshot) {
    if (snapshot.uiRevision && snapshot.uiRevision === latestDocument.current?.documentKey) setSavedDocumentKey(snapshot.uiRevision);
  }
  async function confirmReplacement(title) {
    const reviewed = latestDocument.current;
    if (!reviewed?.hasUnsaved) return true;
    const answer = await showAppMessage({ type: 'warning', title, message: tr('继续会替换当前显示的日志、标记和分析。是否先保存当前快照？'),
      detail: tr('只保存当前已加载的窗口；暂停查看时只保存冻结范围，之后新增的日志可能不包含在快照中。原始归档不会删除。'),
      buttons: [tr('取消'), tr('保存当前并继续'), tr('不保存并继续')], defaultId: 0, cancelId: 0 });
    if (answer.response === 0) return false;
    if (latestDocument.current?.documentId !== reviewed.documentId) { setNote(tr('日志来源已变化，操作已取消，请重新核对。')); return false; }
    if (answer.response === 1) {
      const snapshot = getSnapshot(), response = await window.electronAPI.logSessionSave(snapshot);
      if (!response?.ok) throw new Error(response?.error || tr('会话保存失败，当前内容未替换。'));
      sessionSaved(snapshot);
      if (latestDocument.current?.documentId !== reviewed.documentId) { setNote(tr('快照已保存，但日志来源已变化，未继续替换。')); return false; }
    }
    return true;
  }
  async function refreshDevices() {
    try { const values = await window.electronAPI?.adbListDevices?.(); if (mountedRef.current && Array.isArray(values)) setDevices(values.map(device => ({ ...device, status: 'device', label: device.model ? device.model + ' · ' + device.id : device.id }))); }
    catch (failure) { setNote(failure.message); setNoteType('error'); }
  }
  function changeText(value, phase) {
    if (tools.scene) updateTools({ scene: null });
    filterTouched.current = true; setFilterTextInput(value); clearTimeout(filterDebounceRef.current);
    if (phase === 'composing') return;
    const commit = () => setFilter(previous => previous.text === (value || undefined) ? previous : { ...previous, text: value || undefined });
    if (phase === 'commit' || !value) commit();
    else filterDebounceRef.current = setTimeout(commit, 150);
  }
  // Keep a single reversible scene override across switches and panel close/reopen.
  function changeScene(query, name) {
    const current = tools.scene?.query === filterTextInput ? tools.scene : null;
    const previous = current?.previous ?? filterTextInput;
    const next = query === filterTextInput ? null : { query, name, previous };
    changeText(next?.query ?? current?.previous ?? '', 'commit');
    updateTools({ scene: next });
  }
  function resetFilters() {
    clearTimeout(filterDebounceRef.current);
    setVisualQuery({});
    setFilter(emptyFilter);
    setFilterTextInput('');
    setTimeRange({ kind: 'all' });
    setFilterReset(previous => previous + 1);
  }
  function toggleBuffer(id) {
    if (runningRef.current) return;
    const current = buffers.filter(value => LOG_BUFFERS.some(option => option.id === value));
    const next = isHarmonyTarget && id === 'kmsg' ? current.includes(id) ? [] : ['kmsg'] : current.includes(id) ? current.filter(value => value !== id) : [...current.filter(value => !isHarmonyTarget || value !== 'kmsg'), id];
    setBuffers(next); preparedBufferTarget.current = deviceId; setTargetField(deviceId, 'realtime', 'buffers', next);
  }
  const rowFilter = useCallback(action => {
    try {
      applyLogRowFilter({}, action);
      if (action.field === 'pkg') setVisualQuery(previous => previous.foreground ? { ...previous, foreground: null } : previous);
      setFilter(previous => applyLogRowFilter(previous, action));
      setDetailEntry(null);
    }
    catch { setNote(tr('该字段无法直接筛选，请在高级条件中核对。')); setNoteType('error'); }
  }, [setFilter]);
  const showDetail = useCallback(entry => {
    const value = latestDocument.current, rows = value?.windowRows || [];
    const identity = logEntryIdentity(entry, value?.deviceId);
    const index = rows.findIndex(row => row.id === entry.id && logEntryIdentity(row, value.deviceId) === identity);
    const bridgeRows = index < 0 ? [entry] : rows.slice(Math.max(0,index - 30),index + 121)
      .filter(item => (!entry.pid || !item.pid || item.pid === entry.pid) && item.fileId === entry.fileId);
    setDetailEntry({ bridgeRows, entry: { ...entry }, context: index < 0 ? [entry] : rows.slice(Math.max(0, index - 5), index + 6), label: value?.sourceLabel || '', documentId: value?.documentId });
  }, []);
  function aroundEntry(entry) {
    const basis = logEntryTimestamp(entry).value !== null ? 'source' : Number.isFinite(entry.receivedAt) ? 'received' : 'source';
    setTimeRange({ kind: 'around', entryId: entry.id, windowMs: 30000, basis }); setDetailEntry(null);
  }
  function markIssue(group) {
    if (!group.representative || markers.length >= MAX_LOG_MARKERS) return;
    setMarkerDraft({ id: crypto.randomUUID(), note: '', createdAt: Date.now(), entry: { ...group.representative, deviceId: group.representative.deviceId || captureDeviceId },
      context: group.context.map(entry => ({ ...entry, deviceId: entry.deviceId || captureDeviceId })) });
  }
  function locateIssue(group, expectedDocumentId) {
    const doc = latestDocument.current;
    if (!doc || doc.documentId !== expectedDocumentId) {
      setNoteType('error'); setNote(tr('日志来源已变化，无法在当前列表中定位。')); return;
    }
    const identity = logEntryIdentity(group.representative, doc.deviceId);
    const matches = entry => entry.id === group.representative.id && logEntryIdentity(entry, doc.deviceId) === identity;
    const index = doc.filtered.findIndex(matches);
    if (index !== -1) {
      if (!scrollToLogRow(index)) { setNoteType('error'); setNote(tr('日志视图尚未就绪，请稍后再试。')); return; }
      setSelectedIssue({ ...group, documentId: doc.documentId });
      if (runningRef.current) setPaused(true);
      revealLocatedLog();
    } else if (doc.windowRows.some(matches)) {
      setDetailEntry({ entry: group.representative, context: group.context, label: sourceLabel, documentId: doc.documentId, sourceIdentity: doc.sourceIdentity, temporary: true });
    } else { setNoteType('error'); setNote(tr('原始日志已不在当前保留范围内。')); }
  }
  function openSharedRow(reference, recheck = false) {
    const doc = latestDocument.current;
    const row = reference.sourceIdentity === doc.sourceIdentity && doc.windowRows.find(item => item.id === reference.rowId);
    if (!row) { setNoteType('error'); setNote(tr('原始日志已不在当前保留范围内。')); return; }
    if (recheck) void onAiAnalyze(tr('请核对所选上下文中的日志事实与待验证线索。'), [row], doc.documentId);
    else locateIssue({ representative:row, context:[row] }, doc.documentId);
  }
  function latest() {
    setPaused(false); autoScrollRef.current = true; scrollIntentUntil.current = 0; scrollPointerActive.current = false;
    requestAnimationFrame(() => {
      const element = logScrollRef.current; if (!element) return;
      programmaticScroll.current = true; element.scrollTop = element.scrollHeight; syncLogViewport(0, element.clientHeight, true);
      requestAnimationFrame(() => { programmaticScroll.current = false; });
    });
  }
  function togglePause() { if (paused) latest(); else { autoScrollRef.current = false; setPaused(true); } }
  async function openRecent(id) {
    if (replaceFlightRef.current || runningRef.current || !initialLogStateLoaded || hasUnsaved) return;
    const revision = sourceEventRevision.current;
    replaceFlightRef.current = true; setLoading(true);
    try {
      const response = await window.electronAPI.logSessionLoad({id, expectedSourceIdentity:sourceIdentity});
      if (!mountedRef.current || revision !== sourceEventRevision.current) return;
      if (!response?.ok) throw new Error(response?.error || tr('操作失败，请重试'));
      restoreSession(response.session, response);
    } catch (error) { setNote(error.message); setNoteType('error'); }
    finally { replaceFlightRef.current = false; setLoading(false); }
  }
  async function onStart() {
    if (startFlightRef.current || replaceFlightRef.current || importFlightRef.current || aiAnalyzingRef.current || smartSearchingRef.current) return;
    const target = deviceId || (devices.length === 1 ? devices[0].id : '');
    if (!target || !devices.some(device => device.id === target)) { setNote(tr('请明确选择一台在线设备；所选设备离线时不会自动切换到其他设备')); return; }
    replaceFlightRef.current = true;
    try {
      if (!await confirmReplacement(tr('开始新的日志抓取'))) return;
      startFlightRef.current = true; const operation = ++sourceActionEpoch.current;
      setLoading(true); setStartingCapture(true); setNote(tr('启动中…'));
      const saved = readTargetView(target, 'realtime'), prepared = preparedContext.current?.deviceId === target ? preparedContext.current : null;
      const sameScope = source === 'realtime' && (!captureDeviceId || captureDeviceId === target);
      const nextFilter = prepared?.filter || (sameScope ? normalizeLogFilter(filter) : saved.hasSavedView ? saved.filter : {});
      const types = compatibleFor(target, prepared?.buffers || (preparedBufferTarget.current === target ? buffers : saved.hasSavedView ? saved.buffers : target.startsWith('hdc:') ? [] : ['main']));
      startingSettings.current = { deviceId: target, filter: nextFilter, buffers: types };
      setTargetField(target, 'realtime', 'buffers', types);
      const request = { deviceId: target, archive: { ...viewPreferences.archive }, ...(target.startsWith('hdc:') ? { types } : { buffers: types }) };
      const response = await window.electronAPI.adbStartLog(request);
      if (!mountedRef.current || operation !== sourceActionEpoch.current) return;
      if (!response?.ok) throw new Error(response?.error || tr('日志启动失败，请检查所选设备连接和调试授权。'));
      const actual = await window.electronAPI.logGetState({ metadataOnly: true });
      if (!mountedRef.current || operation !== sourceActionEpoch.current) return;
      if (!actual.running || actual.captureId !== response.captureId || actual.deviceId !== target) throw new Error(actual.captureError || tr('日志采集未能持续运行，请检查所选设备。'));
      captureSessionRef.current = { captureId: response.captureId, deviceId: target, source: 'realtime', sourceIdentity: actual.sourceIdentity || '' };
      setDeviceClearable(actual.canClearBoth === true);
      setSourceIdentity(actual.sourceIdentity || ''); setRunning(true); runningRef.current = true; setArchiveState(actual.archive || response.archive || null); setNote(undefined);
    } catch (failure) { if (mountedRef.current) { setNote(failure.message); setNoteType('error'); } }
    finally {
      startFlightRef.current = false; replaceFlightRef.current = false;
      if (mountedRef.current) { setLoading(false); setStartingCapture(false); }
    }
  }
  async function stopCapture(expected) {
    if (stopPromiseRef.current) return stopPromiseRef.current;
    if (!runningRef.current && !startFlightRef.current) return;
    const identity = expected && typeof expected === 'object' && typeof expected.sourceIdentity === 'string' ? expected : captureSessionRef.current;
    const args = Object.fromEntries(['captureId', 'deviceId', 'sourceIdentity'].filter(key => typeof identity[key] === 'string' && identity[key]).map(key => [key, identity[key]]));
    sourceActionEpoch.current++;
    const pending = (async () => {
      const response = await window.electronAPI.adbStopLog(args);
      if (response?.ok === false) throw new Error(response.error || tr('停止日志抓取失败，请重试。'));
      logBatchBufferRef.current?.flush(); runningRef.current = false; setRunning(false); setNote(tr('已停止抓取'));
    })();
    stopPromiseRef.current = pending;
    try { await pending; } finally { if (stopPromiseRef.current === pending) stopPromiseRef.current = null; }
  }
  async function onStop() { try { await stopCapture(); } catch (failure) { setNote(failure.message); setNoteType('error'); } }
  async function cancelImport() {
    const requestId = importRequestRef.current; importEpochRef.current++;
    if (!requestId) { importFlightRef.current = false; setLoading(false); return; }
    const response = await window.electronAPI.logCancelImport({ requestId });
    if (response?.ok === false) throw new Error(response.error || tr('取消日志导入失败，请重试。'));
    if (response.cancelled) {
      ignoredImports.current.add(requestId); while (ignoredImports.current.size > 20) ignoredImports.current.delete(ignoredImports.current.values().next().value);
      importRequestRef.current = ''; importFlightRef.current = false; pendingImportReset.current = null; pendingImportProgress.current = null;
      setImportState(previous => ({ ...previous, status: 'cancelled' })); setLoading(false); setNote(tr('已取消导入，原来的日志视图保持不变。'));
    }
  }
  async function stopCaptureAndImport(expected) { await cancelImport(); await stopCapture(expected); }
  async function stopAllAnalysis() { await onAiStop(); if (smartSearchingRef.current) await onSmartSearchStop(); }
  async function onOpenFile(input) {
    if (runningRef.current || aiAnalyzingRef.current || smartSearchingRef.current || replaceFlightRef.current || importFlightRef.current) return;
    replaceFlightRef.current = true;
    try {
      if (!await confirmReplacement(tr('打开新的日志文件'))) return;
      const ticket = ++importEpochRef.current; importFlightRef.current = true; importRequestRef.current = ''; pendingImportReset.current = null; pendingImportProgress.current = null;
      setLoading(true); setNote(tr('正在准备读取日志文件…'));
      const response = await window.electronAPI.logOpenFile(input?.kind ? input : undefined);
      if (!mountedRef.current || ticket !== importEpochRef.current) return;
      if (!response?.ok) { importFlightRef.current = false; if (!response?.cancelled) throw new Error(response?.error || tr('打开日志文件失败，原来的视图保持不变。')); setNote(undefined); return; }
      importRequestRef.current = response.requestId;
      const progress = pendingImportProgress.current;
      setImportState(progress?.requestId === response.requestId ? progress : { requestId: response.requestId, status: 'reading', readBytes: 0, totalBytes: 0, keptCount: 0 });
      const reset = pendingImportReset.current; pendingImportReset.current = null;
      if (reset?.requestId === response.requestId) commitResetRef.current?.(reset);
    } catch (failure) { importFlightRef.current = false; if (mountedRef.current) { setNote(failure.message); setNoteType('error'); } }
    finally { replaceFlightRef.current = false; if (mountedRef.current) setLoading(false); }
  }
  async function onClear() {
    const reviewed = latestDocument.current, identity = { ...captureSessionRef.current };
    const target = reviewed?.clearTargetId, revision = sourceEventRevision.current;
    const busy = () => aiAnalyzingRef.current || smartSearchingRef.current || importFlightRef.current || startFlightRef.current;
    if (!target || replaceFlightRef.current || busy() || identity.source !== 'realtime' || identity.deviceId !== target ||
        !identity.captureId || !identity.sourceIdentity) return;
    const current = () => mountedRef.current && !busy() && revision === sourceEventRevision.current &&
      latestDocument.current?.documentId === reviewed.documentId && latestDocument.current?.clearTargetId === target &&
      captureSessionRef.current.captureId === identity.captureId && captureSessionRef.current.sourceIdentity === identity.sourceIdentity;
    replaceFlightRef.current = true; setClearingLogs(true);
    try {
      const buttons = reviewed.hasUnsaved ? [tr('取消'), tr('保存并清理'), tr('直接清理')] : [tr('取消'), tr('确认清理')];
      const { response } = await showAppMessage({ type: 'warning', title: tr('清理日志'),
        message: tr('清理设备 {0} 的系统日志缓存，并清空当前页面？', { 0: target }),
        detail: tr('设备缓存清理后无法恢复，其他调试工具也会受影响。已保存的会话和归档文件不会删除；抓取中的新日志会继续显示。'),
        buttons, defaultId: 0, cancelId: 0 });
      if (!Number.isInteger(response) || response <= 0 || response >= buttons.length) return;
      if (!current()) throw new Error(tr('日志来源已变化，操作已取消，请重新核对。'));
      if (reviewed.hasUnsaved && response === 1) {
        const snapshot = getSnapshot(), saved = await window.electronAPI.logSessionSave(snapshot);
        if (!saved?.ok) throw new Error(saved?.error || tr('会话保存失败，当前内容未替换。'));
        if (!current()) throw new Error(tr('日志来源已变化，操作已取消，请重新核对。'));
        sessionSaved(snapshot);
      }
      const result = await window.electronAPI.logClearBoth({ deviceId: target, captureId: identity.captureId, sourceIdentity: identity.sourceIdentity, confirmed: true });
      if (!result?.ok) throw new Error(result?.deviceCleared ? tr('设备缓存已清理，但当前页面未清空。') : result?.error || tr('设备日志清理失败，本机证据已保留。'));
      if (!mountedRef.current) return;
      if (current()) commitResetRef.current?.({ ...identity, sourceIdentity: result.sourceIdentity, reason: 'cleared', entries: [] });
      if (captureSessionRef.current.sourceIdentity === result.sourceIdentity) {
        setNote(tr('已清理设备日志缓存和当前显示。')); setNoteType('info');
      }
    } catch (failure) { if (mountedRef.current) { setNote(failure.message); setNoteType('error'); } }
    finally { replaceFlightRef.current = false; if (mountedRef.current) setClearingLogs(false); }
  }
  function onExport() { if (!queryBlocked && filtered.length) setExportOpen(true); }
  async function onCopyAll() {
    if (copying || queryBlocked) return;
    const rows = filtered, document = latestDocument.current?.documentId; setCopying(true);
    try { const text = await buildLogClipboardText(rows); await navigator.clipboard.writeText(text); if (latestDocument.current?.documentId === document) setNote(tr('已复制 {0} 条原始日志到剪贴板', { 0: rows.length.toLocaleString(getLocale()) })); }
    catch (failure) { if (latestDocument.current?.documentId === document) { setNote(failure.message); setNoteType('error'); } }
    finally { if (mountedRef.current) setCopying(false); }
  }

  async function onToggleMcp() {
    const result = await window.electronAPI?.mcpOpenSettings?.();
    if (result?.ok) return;
    if (!canUseMcp) showVipBlock(tr('MCP 服务集成'), 'mcp');
    else { setNoteType('error'); setNote(tr('无法打开偏好设置，请重试。')); }
  }

  async function resetBackendConversation() {
    const ticket = ++conversationEpoch.current; setConversationReady(false);
    try {
      const response = await window.electronAPI?.aiClearConversation?.();
      if (!response?.ok) throw new Error(response?.error || tr('分析上下文未能重置，请重试；未开始新的 AI 请求。'));
      if (mountedRef.current && ticket === conversationEpoch.current) { setConversationReady(true); return true; }
    } catch (failure) { if (mountedRef.current && ticket === conversationEpoch.current) { setAiError(failure.message); setSidePanel('analysis'); } }
    return false;
  }
  // Send the frozen local selection through the existing outbound preview.
  async function onAiAnalyze(promptOverride, selectedRows, expectedDocumentId, priorScope) {
    if (!canUseLogAi) { showVipBlock(tr('AI 深度分析')); return; }
    if (aiAnalyzingRef.current || aiPreparing.current || aiStopFlightRef.current || (!priorScope && latestDocument.current?.queryBlocked) || !conversationReady) return;
    if (expectedDocumentId && expectedDocumentId !== latestDocument.current?.documentId) { setNote(tr('日志来源已变化，操作已取消，请重新核对。')); return; }
    if (aiHistoryReadOnly) { setSidePanel('analysis'); setNote(tr('恢复的 AI 对话为只读；请先选择“开始新的分析”')); return; }
    const specific = Array.isArray(selectedRows);
    const mode = priorScope?.mode || (specific ? 'precise' : analysisMode);
    const rows = specific ? selectedRows : mode === 'precise' && selectedIssue?.documentId === documentId
      ? selectedIssue.context : filtered;
    if (!rows.length) { setNoteType('error'); setNote(tr('当前范围没有可分析的日志，请调整筛选条件。')); return; }
    const customPrompt = typeof promptOverride === 'string' ? promptOverride.trim() : aiCustomPrompt.trim();
    const requestFilter = priorScope?.filter ?? { ...deferredFilter };
    const thinkingMode = priorScope?.thinkingMode ?? aiThinkingMode;
    if (customPrompt.length > LOG_ANALYSIS_PROMPT_LIMIT) { setNoteType('error'); setNote(tr('补充要求最多 4,000 字，请缩短后再发送；未截断内容。')); return; }
    let prepared;
    try {
      const planOptions = { deviceId: captureDeviceId, previousEvidence: evidence, sourceTruncated: priorScope?.partial ?? snapshotTruncated,
        mode, incidents: specific ? undefined : latestDocument.current?.incidents,
        overflow: latestDocument.current?.overflow, frozenScope: priorScope,
        evidenceScopeKey: latestDocument.current?.sourceIdentity === captureSessionRef.current.sourceIdentity ? evidenceScopeKey : '',
        scopeLabel: sourceLabel || tr('当前显示范围') };
      if ((rows.length > 2000 || evidence.length > 2000) && typeof Worker !== 'undefined') {
        const controller = new AbortController();
        planning.current = controller; aiPreparing.current = true; setAiAnalyzing(true); setSidePanel('analysis');
        try {
          prepared = await planLargeLogAnalysis(rows, planOptions, controller.signal);
          if (controller.signal.aborted || !mountedRef.current || latestDocument.current?.documentId !== documentId) return;
        } finally {
          if (planning.current === controller) { planning.current = null; aiPreparing.current = false; setAiAnalyzing(false); }
        }
      } else prepared = prepareInlineLogAnalysis(rows, planOptions);
      if (!prepared.selectedEntries.length) throw new Error(tr('所选记录均超过单次分析范围，请查看原文或改用导出。'));
      setFollowRange('evidence');
      setAnalysisScope({ ...prepared.scope, rows: prepared.selectedEntries, documentId, deviceId: captureDeviceId, prompt: customPrompt,
        boundary: priorScope?.boundary ?? entries.at(-1)?.id, filter: requestFilter, thinkingMode });
      setSidePanel('analysis');
    } catch (failure) { if (failure.name === 'AbortError') return; setNoteType('error'); setNote(failure.message); return; }
    const attempt = { documentId: latestDocument.current.documentId, sourceIdentity: captureSessionRef.current.sourceIdentity || '',
      requestId: '', turnIndex: aiTurnsRef.current.length, status: 'preparing', sentRequests: 0, prompt: customPrompt,
      composerDraft: typeof promptOverride === 'string' ? undefined : aiCustomPrompt, fingerprint: prepared.fingerprint ?? fingerprintLogLines(prepared.lines) };
    const operation = aiRequestRef.current;
    retireLogAnalysisRequest(operation, operation.id);
    operation.active = false; operation.id = ''; aiStreamEpochRef.current++;
    analysisAttemptRef.current = attempt;
    aiContentRef.current = ''; aiReasoningRef.current = '';
    const evidenceRefs = [...new Set([...aiTurnsRef.current.flatMap(turn => turn.evidenceRefs || []), ...prepared.evidenceRefs])];
    const currentTurn = { header: '[' + new Date().toLocaleTimeString(getLocale()) + '] ' + (customPrompt ? tr('追问') + '：' + customPrompt : tr('分析')),
      analysisId: crypto.randomUUID(), reviewStatus: 'incomplete', analysisRefs: prepared.evidenceRefs,
      reviewRange: { total: prepared.scope.totalEntries, bytes: prepared.scope.bytes, partial: prepared.scope.partial },
      reasoning: '', content: '', reasoningExpanded: true, evidenceRefs };
    setEvidence(prepared.evidence); setAiTurns([...aiTurnsRef.current, currentTurn]); updateAnalysisAttempt(attempt, { status: 'preparing' });
    aiAnalyzingRef.current = true; setAiAnalyzing(true); setAiError(''); setMapReduceProgress(null);
    if (!conversationBound.current) {
      aiPreparing.current = true;
      try {
        if (!await resetBackendConversation()) { finishAnalysisAttempt(attempt, 'failed', tr('分析上下文未能重置，请重试；未开始新的 AI 请求。')); return; }
        if (!isCurrentAnalysisAttempt(attempt) || attempt.status !== 'preparing') return;
        conversationBound.current = true;
      } finally { aiPreparing.current = false; }
    }
    if (!isCurrentAnalysisAttempt(attempt) || isLogAnalysisTerminal(attempt.status)) return;
    operation.active = true; operation.documentId = attempt.documentId; operation.sourceIdentity = attempt.sourceIdentity;
    const epoch = aiStreamEpochRef.current;
    try {
      const response = await window.electronAPI.aiAnalyzeLog({ mode: prepared.scope.mode, lines: [...prepared.lines], filterContext: { ...requestFilter },
        review: { id: currentTurn.analysisId, name: sourceLabel, sourceIdentity: attempt.sourceIdentity, ...currentTurn.reviewRange,
          refs: prepared.selectedEntries.map(row => ({ id: row.id, ref: prepared.references.get(row.id) })) },
        customPrompt: customPrompt || undefined, logChanged: aiLastLogHashRef.current !== attempt.fingerprint, thinkingMode });
      if (!isCurrentAnalysisAttempt(attempt) || epoch !== aiStreamEpochRef.current) return;
      if (!response?.ok && !['cancelled', 'stopped'].includes(attempt.status)) {
        finishAnalysisAttempt(attempt, response?.cancelled ? 'cancelled' : 'failed', response?.cancelled ? '' : response?.error || tr('启动分析失败'));
      }
      // The legacy response acknowledges local setup; only a usable matching stream end commits it.
    } catch (failure) {
      if (isCurrentAnalysisAttempt(attempt) && epoch === aiStreamEpochRef.current && !['cancelled', 'stopped'].includes(attempt.status)) finishAnalysisAttempt(attempt, 'failed', failure.message);
    }
  }
  function retryLogAnalysis() {
    if (!analysisScope?.rows.length) return;
    return onAiAnalyze(analysisScope.prompt, analysisScope.rows, analysisScope.documentId, analysisScope);
  }
  async function onAiStop() {
    if (planning.current) { planning.current.abort(); return; }
    if (aiStopFlightRef.current) return aiStopFlightRef.current;
    const operation = aiRequestRef.current, attempt = analysisAttemptRef.current, active = operation.active || aiAnalyzingRef.current;
    if (!active) return;
    retireLogAnalysisRequest(operation, operation.id);
    operation.active = false; aiStreamEpochRef.current++; aiLastLogHashRef.current = '';
    flushAnalysisAttempt(attempt); updateAnalysisAttempt(attempt, { status: 'stopping' });
    const flight = (async () => {
      try {
        const response = await window.electronAPI?.aiStopAnalyze?.();
        if (response?.ok === false) throw new Error(response.error || tr('停止分析失败，请重试。'));
        if (attempt?.status !== 'failed') finishAnalysisAttempt(attempt, 'stopped');
      } catch (failure) { finishAnalysisAttempt(attempt, 'failed', failure.message); throw failure; }
      finally { if (aiStopFlightRef.current === flight) aiStopFlightRef.current = null; }
    })();
    aiStopFlightRef.current = flight; return flight;
  }
  function branchHistory() {
    const last = aiTurns[matchedTurn]?.content?.trim() ? aiTurns[matchedTurn] : [...aiTurns].reverse().find(turn=>turn.content?.trim());
    if (!last || aiAnalyzingRef.current || documentId !== latestDocument.current?.documentId) return;
    const rows = (last.analysisRefs?.length ? last.analysisRefs : last.evidenceRefs || []).map(ref=>evidenceByRef.get(ref)).filter(Boolean);
    const excerpt = [last.header,last.content].join('\n').slice(0,1600);
    setAiCustomPrompt(tr('历史对话摘录（仅供核对）：{0}', {0:excerpt}) + '\n\n');
    if (rows.length) setAnalysisScope({documentId,deviceId:captureDeviceId,rows,filter:{...filter},mode:'precise',partial:last.reviewRange?.partial ?? true,
      label:restoredSessionName,retainedEntries:rows.length,totalEntries:last.reviewRange?.total || rows.length,retainedLines:rows.length,
      bytes:last.reviewRange?.bytes || rows.reduce((sum,row)=>sum+new TextEncoder().encode(row.raw).length,0),boundary:entries.at(-1)?.id});
    setRestoredSessionName(name=>(name.slice(0,62)+' · '+tr('新分支')).slice(0,80));
    aiHistoryReadOnlyRef.current = false; setAiHistoryReadOnly(false); setFollowRange('evidence');
    conversationBound.current = false;
    setNote(tr('已创建新分支，发送前可编辑历史摘录。')); setNoteType('info');
  }
  async function onAiClear() {
    if (!aiHistoryReadOnly && aiTurnsRef.current.length && !await confirmAppMessage({ type: 'warning', title: tr('清空分析对话'),
      message: tr('清空当前未保存的分析对话？原始日志、标记和已保存会话不受影响。'), confirmLabel: tr('清空对话') })) return;
    try {
      await onAiStop();
      if (!await resetBackendConversation()) return;
      conversationBound.current = true;
      aiHistoryReadOnlyRef.current = false; setAiHistoryReadOnly(false); setEvidence([]); setAnalysisScope(null);
      aiContentRef.current = ''; aiReasoningRef.current = ''; aiLastLogHashRef.current = ''; setAiTurns([]); setAiError('');
      analysisAttemptRef.current = null; setAnalysisStates([]);
      refreshContextUsage();
    } catch (failure) { setAiError(failure.message); }
  }

  async function refreshContextUsage() {
    if (window.electronAPI && window.electronAPI.aiGetContextUsage) {
      try {
        const res = await window.electronAPI.aiGetContextUsage();
        if (res?.ok && mountedRef.current) setContextUsage(res);
      } catch { /* Context counters are optional; do not interrupt analysis. */ }
    }
  }

  function onAiExport() {
    if (aiTurns.length) setExportOpen('md');
  }

  async function refreshRules() {
    try {
      const result = await window.electronAPI?.autoDiagnoseRulesList?.();
      if (!result?.ok) throw new Error(result?.error || tr('无法读取诊断规则，请重试。'));
      if (mountedRef.current) { setEnabledRules(result.rules || []); setDiagnosticError(''); }
    } catch (failure) { if (mountedRef.current) setDiagnosticError(failure.message); }
  }
  async function onToggleAutoDiagnose() {
    const next = !autoDiagnoseEnabled;
    try {
      const result = await window.electronAPI?.autoDiagnoseToggle?.(next);
      if (result?.ok === false) throw new Error(result.error || tr('诊断设置未能保存，请重试。'));
      setAutoDiagnoseEnabled(next); if (next) await refreshRules();
    } catch (failure) { setDiagnosticError(failure.message); }
  }

  // Semantic search uses the existing outbound preview.
  async function onSmartSearch(withinResults = false) {
    if (!canUseLogAi) { showVipBlock(tr('AI 智能搜索')); return; }
    if (!smartSearchQuery.trim() || smartSearchingRef.current || queryBlocked) return;
    const previous = originalSearch.current;
    const repeat = smartSearchResult && previous?.documentId === documentId && previous.sourceIdentity === sourceIdentity;
    let selectedIds;
    if (repeat && withinResults !== true) {
      const kept = new Set(entries.map(row => row.id));
      selectedIds = previous.ids.filter(id => kept.has(id));
    } else selectedIds = filtered.map(row => row.id);
    if (!selectedIds.length) {
      setNoteType('error'); setNote(tr('当前范围没有可分析的日志，请调整筛选条件。')); return;
    }
    if (!repeat) originalSearch.current = { ids: selectedIds, documentId, sourceIdentity };
    const token = ++searchSessionRef.current; setSearchViewId(token);
    const request = smartRequestRef.current;
    request.active = true; request.id = ''; request.documentId = latestDocument.current.documentId; request.sourceIdentity = captureSessionRef.current.sourceIdentity || '';
    smartSearchingRef.current = true; setSmartSearching(true); setPaused(false);
    setSmartSearchProgress({ completed: 0, total: 0, matchedCount: 0 }); setSmartSearchResult(null); setSmartSearchMatchedIds(new Set()); setSmartSearchIncremental([]);
    try {
      const response = await window.electronAPI.smartSearch({ query: smartSearchQuery.trim(), source, entryIds: selectedIds });
      if (!mountedRef.current || token !== searchSessionRef.current || request.documentId !== latestDocument.current?.documentId) return;
      if (!response?.ok) throw new Error(response?.error || tr('智能搜索未完成。'));
    } catch (failure) {
      if (mountedRef.current && token === searchSessionRef.current) {
        request.active = false; smartSearchingRef.current = false; setSmartSearching(false); setSmartSearchProgress(null);
        setSmartSearchResult({ matchedEntries: [], matchedCount: 0, query: smartSearchQuery, failed: true });
        setNote(tr('智能搜索失败：{0}', { 0: failure.message })); setNoteType('error');
      }
    }
  }
  async function onSmartSearchStop() {
    const request = smartRequestRef.current;
    if (!request.active && !smartSearchingRef.current) return;
    if (request.id) request.retired.add(request.id);
    while (request.retired.size > 32) request.retired.delete(request.retired.values().next().value);
    request.active = false; searchSessionRef.current++; smartSearchingRef.current = false;
    const visible = latestDocument.current?.windowRows || [];
    setSmartSearching(false); setSmartSearchProgress(null);
    setSmartSearchResult({ matchedEntries: visible, matchedCount: visible.length, query: smartSearchQuery, aborted: true });
    const response = await window.electronAPI?.smartSearchStop?.();
    if (response?.ok === false) throw new Error(response.error || tr('停止智能搜索失败，请重试。'));
  }
  async function onSmartSearchClear() {
    try { await onSmartSearchStop(); setSmartSearchResult(null); setSmartSearchIncremental([]); setSmartSearchMatchedIds(new Set()); latest(); }
    catch (failure) { setNote(failure.message); setNoteType('error'); }
  }

  // 拖拽调整面板高度
  function onResizeStart(e) {
    e.preventDefault();
    aiResizingRef.current = true;
    const startX = e.clientX;
    const initialWidth = analysisWidth;

    function onMouseMove(ev) {
      if (!aiResizingRef.current) return;
      const width = Math.round(Math.max(340, Math.min(800, window.innerWidth - 340, initialWidth + startX - ev.clientX)));
      setViewField('aiPanelHeight', width);
    }

    function onMouseUp() {
      aiResizingRef.current = false;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      // H7: 清空 ref，标记监听器已移除
      resizeListenersRef.current = null;
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      flushViewPreferences();
    }

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    // H7: 存储监听器引用，组件卸载时可清理残留监听器
    resizeListenersRef.current = { onMouseMove, onMouseUp };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'ew-resize';
  }

  function onToggleFullscreen() {
    setAiFullscreen(!aiFullscreen);
  }

  function closeSidePanel(restoreFocus = true) {
    const opened = visiblePanel;
    setSidePanel('');
    setAiFullscreen(false);
    if (restoreFocus && opened) requestAnimationFrame(() => document.querySelector(`[data-log-panel-trigger="${opened}"]:not([disabled])`)?.focus());
  }

  function toggleSidePanel(panel) {
    if (visiblePanel === panel) { closeSidePanel(); return; }
    setAiFullscreen(false);
    setSidePanel(panel);
    requestAnimationFrame(() => {
      if (!document.querySelector('dialog[open]')) document.getElementById('log-workbench-side-panel')?.focus();
    });
  }

  function closePanelOnEscape(event) {
    if (!visiblePanel || !shouldExitLogFocus(event)) return;
    event.preventDefault();
    if (aiFullscreen) setAiFullscreen(false);
    else closeSidePanel();
  }

  const historyTrigger = useRef(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const returnToSessions = () => document.querySelector('[data-log-session-trigger]')?.focus();
  const activeFields = Object.entries(filter).filter(([key,value]) => key !== 'regexFlags' && value != null && value !== '');
  const filterCount = activeFields.length + Number(timeRange.kind !== 'all') + Number(Boolean(tools.hideRepeats)) + Number(Boolean(tools.highlight));
  const hasFilters = filterCount > 0;
  const currentScene = tools.scene?.query === filterTextInput ? tools.scene : null;
  function removeField(field) {
    if (field === 'text') {
      if (currentScene) changeScene(currentScene.query, currentScene.name);
      else changeText('', 'commit');
      return;
    }
    if (field === 'pkg') updateTools({ foreground: null });
    setFilter(previous => {
      const next = { ...previous };
      delete next[field];
      if (field === 'regex') delete next.regexFlags;
      return next;
    });
  }
  const archiveActive = archiveState?.status === 'recording';
  const archiveNotice = archiveState?.partial ? tr('归档未完整，后续日志仍可在当前显示窗口查看；请检查磁盘和配额。')
    : archiveActive ? tr('原始日志正在本机归档') : !running && viewPreferences.archive.enabled ? tr('下次开始抓取将同时保存原始日志到本机') : '';
  const compactButton = 'wb-btn wb-compact';
  const columnMinimum = colWidths.ts + colWidths.level + colWidths.pkg + colWidths.tag + 252;
  const filterDeviceId = captureDeviceId || deviceId;
  const filterDevice = devices.find(device => device.id === filterDeviceId) || (filterDeviceId ? { id: filterDeviceId, status: 'offline' } : null);
  const frozenScope = analysisScope?.documentId === documentId ? analysisScope : null;
  const deltaIndex = aiPanelOpen && frozenScope ? entries.findLastIndex(row => row.id === frozenScope.boundary) : -1;
  const deltaCount = deltaIndex < 0 ? 0 : entries.length - deltaIndex - 1;
  function submitFollowup() {
    if (!frozenScope || followRange === 'current') return onAiAnalyze();
    if (followRange === 'new') {
      if (!deltaCount) return;
      return onAiAnalyze(undefined, entries.slice(deltaIndex + 1), documentId);
    }
    return onAiAnalyze(undefined, frozenScope.rows, documentId, { ...frozenScope, thinkingMode: aiThinkingMode });
  }

  const incidentDesk = useLogIncidents({
    entries, filtered, running, deviceId: captureDeviceId, device: devices.find(d => d.id === captureDeviceId),
    buffers: scopeBuffers, importState, source, sourceIdentity, documentId, groups: viewEngine.issues, truncated: snapshotTruncated,
    sourceLines: sourceLines.current, theme: logTheme, isDark, busy: analysisBlocked || aiAnalyzing || aiHistoryReadOnly,
    onAnalyze: rows => onAiAnalyze(undefined, rows, documentId),
    onLocate: entry => locateIssue({ representative: entry, context: [entry] }, documentId),
    onOpenIssues: () => { setViewField('focusMode', false); setSidePanel('issues'); },
    onMarker: marker => setMarkers(old => old.length < MAX_LOG_MARKERS ? [...old, marker] : old),
    onMessage: message => { setNote(message); setNoteType('info'); }, onRange: setTimeRange,
  });
  const modelLabel = aiSource?.unavailable ? tr('本应用选用的模型不可用，请重新选择或恢复内置 AI。') : aiSource?.modelSource
    ? tr('当前生效：{0} · {1}', { 0: aiSource.modelSource.label, 1: aiSource.modelSource.model }) : tr('本应用 AI：内置 AI');
  const idle = !running && !startingCapture && !entries.length && !aiTurns.length && !sourceTransitionBusy && !smartSearchResult;


  return (
    <div className={`log-studio flex h-full min-w-0 flex-col overflow-hidden ${isDark ? 'bg-[#202124]' : 'bg-slate-50'}`} data-idle={idle} data-dark={isDark} onKeyDown={closePanelOnEscape}>
      <LanguageLoadNotice />
      {focusMode && <LogFocusToolbar active onToggle={() => setViewField('focusMode', false)} theme={logTheme}
        sourceLabel={sourceLabel || captureDeviceId || tr('尚未加载日志')} deviceLabel={devices.find(device => device.id === (running ? captureDeviceId : deviceId))?.model || (running ? captureDeviceId : deviceId)}
        running={running} busy={loading || importState?.status === 'reading' || Boolean(close.request)} canStart={devices.some(device => device.id === deviceId && device.status === 'device') && !aiAnalyzing && !smartSearching}
        onStart={onStart} onStop={onStop} text={filterTextInput} onText={changeText} />}
      <div className="shrink-0" style={focusMode ? { display: 'none' } : undefined}>
      <LogWorkbenchToolbar theme={logTheme} isDark={isDark} devices={devices} deviceId={deviceId}
          modeName={analysisMode === 'full' ? tr('全量分析') : analysisMode === 'precise' ? tr('精准分析') : tr('智能分析')}
          idle={idle} incidentControls={incidentDesk.capture} modeSelector={!aiHistoryReadOnly && <SelectMenu compact isDark={isDark} ariaLabel={tr('分析模式')} className="log-mode" value={analysisMode}
    onChange={setAnalysisMode} disabled={aiAnalyzing} options={[
      { value:'smart', label:tr('智能分析') }, { value:'precise', label:tr('精准分析') }, { value:'full', label:tr('全量分析') }
    ]} />}
          sourceControls={<LogSources importState={importState} onOpen={onOpenFile} onInspect={showDetail}
            disabled={running || loading || aiAnalyzing || smartSearching} isDark={isDark} />}
        reviewControls={<SharedAiReviews theme={logTheme} logs onLocate={openSharedRow}
          onRecheck={aiAnalyzing || aiHistoryReadOnly || analysisBlocked ? undefined : reference => openSharedRow(reference, true)} />}
        onDeviceChange={configureDevice}
        onRefresh={refreshDevices} running={running} busy={loading || importState?.status === 'reading' || Boolean(close.request)} analyzing={aiAnalyzing}
        buffers={LOG_BUFFERS} selectedBuffers={selectedBuffers} onToggleBuffer={toggleBuffer}
        onStart={onStart} onStop={onStop} onOpenFile={onOpenFile}
        archive={viewPreferences.archive} archiveState={archiveState} onArchiveChange={viewPreferences.setArchive}
        onArchiveFolder={() => window.electronAPI?.logOpenArchiveDirectory?.().then(result => { if (!result?.ok) { setNote(result?.error || tr('无法打开归档目录。')); setNoteType('error'); } }).catch(failure => { setNote(failure.message); setNoteType('error'); })}
        shownCount={filtered.length} onExport={onExport} onCopy={onCopyAll} copiedDisabled={copying || !filtered.length || queryBlocked}
        onClear={onClear} clearDisabled={!clearTargetId || aiAnalyzing || smartSearching || clearingLogs}
        clearTitle={!clearTargetId ? tr('仅可清理当前已连接设备的实时日志。') : undefined}
        sessionControls={<LogSessionManager portalDialog historyTrigger={historyTrigger} onHistoryChanged={() => setHistoryRevision(v => v + 1)}
          returnFocus={returnToSessions} isDark={isDark} disabled={!initialLogStateLoaded || sourceTransitionBusy || Boolean(close.request) || viewEngine.selectionPending} canRestore={!running && !aiAnalyzing && !smartSearching && importState?.status !== 'reading' && !loading && !close.request}
          getSnapshot={getSnapshot} sourceIdentity={sourceIdentity} onRestore={restoreSession} onSaved={sessionSaved} onMessage={setNote} hasUnsaved={hasUnsaved}
          defaultName={restoredSessionName || tr('日志分析 {0}', { 0: new Date().toLocaleString(getLocale()) })}
          entryCount={viewEngine.windowRows.length} markerCount={markers.length} truncated={snapshotTruncated} />}
        markerControls={<LogMarkers portalDialog returnFocus={returnToSessions} disabled={sourceTransitionBusy || Boolean(close.request)} markers={markers} onChange={setMarkers} draft={markerDraft} onDismissDraft={() => setMarkerDraft(null)} isDark={isDark} onLocate={locateMarker} />}
        text={filterTextInput} onText={changeText} smartQuery={smartSearchQuery} onSmartQuery={setSmartSearchQuery}
        onSmartSearch={onSmartSearch} onSmartStop={() => onSmartSearchStop().catch(failure => { setNote(failure.message); setNoteType('error'); })}
        smartSearching={smartSearching} smartResult={smartSearchResult} onSmartClear={onSmartSearchClear} isVip={canUseLogAi || smartSearching}
        onAnalyze={() => onAiAnalyze()} onStopAnalyze={() => onAiStop().catch(failure => setAiError(failure.message))}
        analysisPending={analysisBlocked} historyReadOnly={aiHistoryReadOnly}
        panelOpen={aiPanelOpen} onPanelToggle={() => toggleSidePanel('analysis')}
        analysisStatus={analysisStates.at(-1)?.status === 'awaiting-confirmation' ? tr('等待发送确认') : ''}
        filterOpen={visiblePanel === 'filters'} onFilterToggle={() => toggleSidePanel('filters')} filterCount={filterCount}
        issuesOpen={visiblePanel === 'issues'} issuesCount={viewEngine.issues.length} onIssuesToggle={() => { incidentDesk.selectTab('issues'); toggleSidePanel('issues'); }}
        queryPending={queryBlocked}
        advancedControls={<>
          <button type="button" role="switch" aria-checked={autoDiagnoseEnabled} onClick={onToggleAutoDiagnose} className="log-settings-toggle">
            {tr('自动诊断')}<i className="li-switch"/>
          </button>
          <button type="button" data-log-settings-dismiss="" onClick={() => setRuleLibraryOpen(true)} className="wb-btn"><BookOpen/>{tr('规则库')}</button>
          <button type="button" data-log-settings-dismiss="" onClick={onToggleMcp} className="wb-btn"><Cable/>{tr('MCP 配置与使用说明')}</button>
          {diagnosticError && <p className="log-vault-feedback" role="alert">{tr(diagnosticError)}</p>}
        </>} />
      </div>
      {!idle && <LogDisplayInfo expanded={!focusMode && viewPreferences.view.infoExpanded} onExpandedChange={() => focusMode ? setViewField('focusMode', false) : setViewField('infoExpanded', value => !value)} isDark={isDark}
        sourceIdentity={[restoredSessionName, source === 'file' ? sourceLabel : captureDeviceId || sourceLabel].filter(Boolean).join(' · ') || tr('尚未加载日志')}
        captureState={source === 'realtime' ? running ? 'running' : 'stopped' : undefined} paused={paused}
        entriesCount={viewEngine.windowRows.length} shownCount={filtered.length} truncated={snapshotTruncated} hasUnsaved={hasUnsaved}
        atLiveLimit={source === 'realtime' && running && !smartSearching && !smartSearchResult && viewEngine.windowRows.length === LOG_VIEW_LIMIT}
        archiveNotice={archiveNotice} archiveWarning={Boolean(archiveState?.partial)}
        diagnosticIssue={Boolean(diagnosticError)} sourceMismatch={Boolean(captureDeviceId && deviceId && captureDeviceId !== deviceId)}
        notice={note && noteType !== 'error' && note !== tr('已停止抓取') ? note : undefined}
        timeWarningCount={viewEngine.timeWarnings.length} filterCount={filterCount}
        title={smartSearching && smartSearchIncremental.length > 0
          ? <span className="flex min-w-0 items-center gap-2"><Loader2 size={14} className="shrink-0 animate-spin text-violet-500" />{tr('搜索中…已匹配 ')}{smartSearchIncremental.length}{tr(' 条')}</span>
          : smartSearchResult && !smartSearching
            ? <span className="flex min-w-0 items-center gap-2"><Brain size={14} className="shrink-0 text-violet-500" /><span className="truncate">{tr('搜索结果："')}{smartSearchResult.query}"（{smartSearchResult.matchedCount}{tr(' 条）')}</span></span>
            : restoredSessionName ? tr('历史会话') : source === 'realtime' ? tr('实时日志') : tr('文件日志')}
        controls={!focusMode && <>
          {running && !paused && <button type="button" title={tr('暂停查看')} aria-label={tr('暂停查看')} className="wb-icon-btn wb-ghost wb-compact" onClick={togglePause}><Pause size={14}/></button>}
          {(paused || viewEngine.pendingCount > 0) && <button type="button" className={compactButton} onClick={latest}>{viewEngine.pendingCount ? tr('回到最新（新增 {0} 条）', { 0: viewEngine.pendingCount }) : tr('跟随最新')}</button>}
          <LogFocusToolbar onToggle={() => setViewField('focusMode', true)} theme={logTheme} />
        </>}>
        <p className="break-all">{tr('当前显示来源：{0}', { 0: [sourceLabel || tr('尚未加载日志'), captureDeviceId].filter(Boolean).join(' · ') })}</p>
        {captureDeviceId && deviceId && captureDeviceId !== deviceId && <p className="text-amber-500">{tr('采集设备已更改，当前显示仍属于原来源；开始新抓取前会提示保存。')}</p>}
        {viewEngine.timeWarnings.map(code => <p key={code} role="status" className="text-amber-500">{logTimeWarningText(code)}</p>)}
        {diagnosticError && <p role="status" className="text-amber-500">{tr(diagnosticError)}</p>}
        {restoredSessionName && aiHistoryReadOnly && <p>{tr('历史 AI 对话只读，未自动采集或请求 AI')}</p>}
        {note && noteType !== 'error' && <p role="status" className={`break-words ${logTheme.textMuted}`}>{note}</p>}

        <p className={logTheme.textMuted}>{tr('双击日志查看原文；点击包名或 Tag 快速筛选。')}</p>
      </LogDisplayInfo>}
      {!focusMode && !idle && hasFilters && <div className="log-active-filters">
        <div className="flex flex-wrap items-center gap-2">{activeFields.map(([field, value]) => <button key={field} type="button" title={String(value)} onClick={() => removeField(field)}>
          {field === 'text' && currentScene ? currentScene.name : ({
            text: tr('关键词'), tag: 'Tag', pid: 'PID', level: tr('级别'), minLevel: tr('最小级别'), pkg: tr('应用'),
            regex: tr('正则'), excludeText: tr('排除'), domain: tr('日志域（Domain）'),
          }[field] || field) + ': ' + String(value)} ×</button>)}
          {timeRange.kind !== 'all' && <button type="button" onClick={() => setTimeRange({ kind: 'all' })} className="rounded-full border border-emerald-500/25 px-2.5 py-1">{tr('时间范围')} ×</button>}
          {tools.highlight && <button type="button" onClick={() => setVisualQuery({...tools,highlight:''})}>{tr('仅高亮')} · {tools.highlight} ×</button>}
          {tools.hideRepeats && <button type="button" onClick={() => setVisualQuery({...tools,hideRepeats:false})}>{tr('隐藏重复')} ×</button>}
          {visiblePanel !== 'filters' && <button type="button" onClick={resetFilters}>{tr('重置')}</button>}
        </div>
      </div>}
      {!focusMode && !idle && incidentDesk.timeline}
      {hydrateError && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-red-500/25 p-3 text-xs text-red-500"><span className="min-w-0 flex-1">{tr(hydrateError)}</span><button type="button" onClick={() => refreshLogStateRef.current?.()} className="underline">{tr('重试读取日志状态')}</button></div>}
      {viewPreferences.error && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 p-2 text-xs text-amber-500"><span>{tr(viewPreferences.error)}</span><button type="button" onClick={viewPreferences.retry} className="underline">{tr('重试保存偏好')}</button></div>}
      {(importState?.status === 'reading' || importState?.status === 'failed' || importState?.status === 'cancelled' || importState?.omittedLines > 0) && <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-400/20 px-4 py-2 text-xs">
        <span className="min-w-0 flex-1 break-words">{importState.status === 'reading' ? tr('正在导入 {0} · 已读取 {1}/{2} MiB · 已加载 {3} 条；原视图暂时保留。', { 0: importState.fileName || '', 1: ((importState.readBytes || 0) / 1048576).toFixed(1), 2: ((importState.totalBytes || 0) / 1048576).toFixed(1), 3: importState.keptCount || 0 }) : importState.status === 'cancelled' ? tr('已取消导入，原来的日志视图保持不变。') : importState.status === 'failed' ? importState.error || tr('导入失败，原来的日志视图保持不变。') : tr('已跳过 {0} 条超长日志，当前文件视图不完整。', { 0: importState.omittedLines })}</span>
        {importState.status === 'reading' && <button type="button" onClick={() => cancelImport().catch(failure => { setNote(failure.message); setNoteType('error'); })} className="rounded border border-current/25 px-3 py-1">{tr('取消导入')}</button>}
      </div>}
      {viewEngine.selectionPending && <p role="status" className="shrink-0 px-4 py-1 text-xs text-emerald-500">{tr('正在更新筛选范围，旧视图暂时保留。')}</p>}
      {viewEngine.error && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2 text-xs text-amber-500"><span className="min-w-0 flex-1">{viewEngine.error}</span><button type="button" onClick={viewEngine.retry} className="underline">{tr('重试')}</button></div>}
      {note && noteType === 'error' && <p role="status" className="shrink-0 break-words px-4 py-2 text-xs text-red-500">{note}</p>}

      {/* Main Content */}
      {worksetMemory.error && <div role="alert" className={`flex flex-wrap items-center gap-3 border-b px-4 py-2 text-xs ${isDark ? 'border-red-500/25 bg-red-500/10 text-red-300' : 'border-red-200 bg-red-50 text-red-700'}`}><span className="min-w-0 flex-1 break-words">{tr(worksetMemory.error)}</span><button type="button" disabled={worksetMemory.saving} onClick={worksetMemory.retry} className="inline-flex items-center gap-2 rounded border border-current px-2 py-1 disabled:opacity-40">{worksetMemory.saving && <Loader2 size={12} className="animate-spin" />}{tr('重试保存日志配置')}</button></div>}
      {pendingLogContext && <div className={`flex flex-wrap items-center gap-3 border-b px-4 py-2 text-xs ${isDark ? 'border-[#3E4145] bg-amber-500/10 text-amber-300' : 'border-amber-200 bg-amber-50 text-amber-800'}`}><span className="flex-1">{tr('工作集配置等待应用；不会切换正在采集的设备。')}</span><button type="button" disabled={running || aiAnalyzing} onClick={() => applyContext(pendingLogContext)} className="rounded border border-current px-2 py-1 disabled:opacity-40">{tr('应用待恢复配置')}</button><button type="button" onClick={() => setPendingLogContext(null)} className="rounded px-2 py-1">{tr('取消')}</button></div>}
      <div className="log-workbench-body relative flex min-h-0 flex-1 overflow-hidden">
        <div className={`min-w-0 min-h-0 flex-1 flex flex-col ${isDark ? 'bg-[#202124]' : 'bg-white'}`}>
          {!idle && <div ref={columnHeaderRef} className={`log-workbench-columns ${isDark ? 'bg-[#2A2C2F]' : 'bg-slate-50'}`}><div
            className={`grid items-center gap-2 border-b px-4 py-1.5 text-xs font-bold ${isDark ? 'border-[#3E4145] text-[#9AA0A6]' : 'border-slate-200 text-slate-500'}`}
            style={{ minWidth: columnMinimum, gridTemplateColumns: `${colWidths.ts}px ${colWidths.level}px ${colWidths.pkg}px ${colWidths.tag}px 1fr` }}
          >
            <span className="relative">{tr("时间")}<span
                onMouseDown={(e) => onColResizeStart(e, 'ts')}
                className={`absolute top-1/2 -right-1 -translate-y-1/2 w-1.5 h-4 cursor-col-resize rounded ${isDark ? 'hover:bg-cyan-500/50' : 'hover:bg-cyan-500/40'}`}
                title={tr("拖拽调整时间列宽度")}
              />
            </span>
            <span className="text-center">{tr("级别")}</span>
            <span className="relative truncate">{isHarmonyLog ? tr('应用 / 进程名') : tr("包名")}<span
                onMouseDown={(e) => onColResizeStart(e, 'pkg')}
                className={`absolute top-1/2 -right-1 -translate-y-1/2 w-1.5 h-4 cursor-col-resize rounded ${isDark ? 'hover:bg-cyan-500/50' : 'hover:bg-cyan-500/40'}`}
                title={tr("拖拽调整包名列宽度")}
              />
            </span>
            <span className="relative truncate">{tr("Tag")}<span
                onMouseDown={(e) => onColResizeStart(e, 'tag')}
                className={`absolute top-1/2 -right-1 -translate-y-1/2 w-1.5 h-4 cursor-col-resize rounded ${isDark ? 'hover:bg-cyan-500/50' : 'hover:bg-cyan-500/40'}`}
                title={tr("拖拽调整 Tag 列宽度")}
              />
            </span>
            <span>{tr("消息")}</span>
          </div></div>}

          <div
            ref={logScrollRef}
            tabIndex={-1}
            className="log-workbench-rows flex-1 overflow-auto font-mono text-xs"
            onWheel={() => { scrollIntentUntil.current = performance.now() + 500; }}
            onTouchMove={() => { scrollIntentUntil.current = performance.now() + 500; }}
            onPointerDown={() => { scrollPointerActive.current = true; }}
            onPointerUp={() => { scrollPointerActive.current = false; scrollIntentUntil.current = performance.now() + 100; }}
            onKeyDown={event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Tab', ' '].includes(event.key)) scrollIntentUntil.current = performance.now() + 500; }}
            // L1: 检测用户是否在底部，更新 autoScrollRef
            onScroll={(e) => {
              const el = e.currentTarget;
              if (columnHeaderRef.current) columnHeaderRef.current.scrollLeft = el.scrollLeft;
              const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 50;
              if (!programmaticScroll.current && (scrollPointerActive.current || performance.now() < scrollIntentUntil.current)) {
                autoScrollRef.current = atBottom; if (runningRef.current) setPaused(!atBottom);
              }
              syncLogViewport(el.scrollTop, el.clientHeight, atBottom && autoScrollRef.current);
            }}
          >
            {!initialLogStateLoaded && !hydrateError ? (
              <div className={`flex flex-col items-center justify-center h-full ${isDark ? 'text-cyan-400' : 'text-cyan-600'}`}>
                <Loader2 size={32} className="mb-3 animate-spin" />
                <p className="font-bold">{tr('正在读取日志状态…')}</p>
              </div>
            ) : idle ? (
              <LogLanding revision={historyRevision} onHistory={() => historyTrigger.current?.click()}
                device={devices.find(d => d.id === deviceId && d.status === 'device')} onStart={onStart} onOpen={onOpenFile}
                archive={viewPreferences.archive.enabled} disabled={Boolean(close.request) || !initialLogStateLoaded} onRestore={openRecent} />
            ) : smartSearching && smartSearchIncremental.length === 0 ? (
              <div className={`flex flex-col items-center justify-center h-full ${isDark ? 'text-violet-400' : 'text-violet-600'}`}>
                <Loader2 size={32} className="mb-3 animate-spin" />
                <p className="font-bold">{tr("正在智能搜索…")}</p>
                <p className="text-xs mt-1">{tr("查询：\"{0}\"", { 0: smartSearchQuery })}</p>
                {smartSearchProgress && (
                  <p className="text-xs mt-2">{tr("已搜索 ")}{smartSearchProgress.completed}/{smartSearchProgress.total}{tr(" 块")}{smartSearchProgress.matchedCount > 0 && tr("，已匹配 {0} 条", { 0: smartSearchProgress.matchedCount })}
                  </p>
                )}
                <p className="text-xs mt-3 opacity-60">{tr("AI 正在分块分析日志，结果将逐步显示…")}</p>
              </div>
            ) : filtered.length === 0 && !smartSearchResult && (running || startingCapture) && !viewSource.length ? (
              <div role="status" data-log-empty="waiting" className={`flex flex-col items-center justify-center h-full ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                <Terminal size={32} aria-hidden="true" className="mb-3 opacity-60" />
                <p>{startingCapture && !running ? tr('正在启动日志抓取…') : tr('抓取中，等待设备返回首条日志…')}</p>
                <p className="text-xs mt-1">{tr('可在设备上操作以产生日志，无需重复开始。')}</p>
              </div>
            ) : filtered.length === 0 && viewSource.length > 0 && !viewEngine.error && (paused || viewEngine.pending && !viewEngine.windowRows.length) ? (
              <div role="status" data-log-empty="processing" className={`flex flex-col items-center justify-center h-full text-sm ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                {paused ? tr('查看已暂停，可点击「跟随最新」查看新日志。') : tr('已收到日志，正在更新列表…')}
              </div>
            ) : filtered.length === 0 ? (
              <div className={`flex flex-col items-center justify-center h-full ${isDark ? 'text-[#80868B]' : 'text-slate-400'}`}>
                <Terminal size={32} className="mb-3 opacity-50" />
                <p>{viewSource.length ? tr('没有符合当前条件的日志') : smartSearchResult ? tr('本次搜索没有匹配记录') : tr('暂无日志')}</p>
                <p className="text-xs mt-1">{viewSource.length || smartSearchResult ? tr('可修改或重置筛选；原始日志没有被删除。') : tr('可点击"开始抓取"或"打开 .log"')}</p>
                {viewSource.length > 0 && hasFilters && !viewEngine.selectionPending && <button type="button"
                  className={`mt-3 ${compactButton}`} onClick={resetFilters}>{tr('清除筛选')}</button>}
              </div>
            ) : (
              <div className="relative" style={{ minWidth: columnMinimum, height: `${virtualLogRows.totalHeight}px`, transitionProperty: 'none' }}>
                <div
                  className="divide-y divide-slate-800/30"
                  style={{ transform: `translateY(${virtualLogRows.topOffset}px)`, transitionProperty: 'none' }}
                >
                  {virtualLogRows.entries.map((entry) => (
                    <LogRow
                      key={entry.id}
                      entry={entry}
                      isDark={isDark}
                      colWidths={colWidths}
                      highlight={tools.highlight}
                      highlighted={smartSearchMatchedIds.has(entry.id) ||
                        (selectedIssue?.documentId === documentId && selectedIssue.representative?.id === entry.id && selectedIssue.representative.raw === entry.raw) ||
                        (locatedMarkerIdentity && markerEntryIds.has(entry.id) && locatedMarkerIdentity === logEntryIdentity(entry, captureDeviceId)) ||
                        (locatedEvidence && locatedEvidence.evidenceScopeKey === evidenceScopeKey && sameLogEvidenceRow(entry, locatedEvidence, captureDeviceId))}
                      marked={markerEntryIds.has(entry.id) && markerIdentities.has(logEntryIdentity(entry, captureDeviceId))}
                      onMark={addMarker}
                      onDetail={showDetail}
                      onFilter={rowFilter}
                      disabled={queryBlocked}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        {visiblePanel && !aiFullscreen && <button type="button" tabIndex={-1} aria-label={tr('关闭')} className="log-workbench-panel-backdrop" onClick={() => closeSidePanel()} />}
        <aside id="log-workbench-side-panel" tabIndex={-1} hidden={!visiblePanel}
          aria-label={visiblePanel === 'filters' ? tr('过滤') : visiblePanel === 'issues' ? tr('问题列表') : tr('日志对话')}
          className={`log-workbench-side-panel ${aiPanelOpen && aiFullscreen ? 'log-workbench-side-fullscreen' : ''} ${isDark ? 'border-[#3E4145] bg-[#202124]' : 'border-slate-200 bg-white'}`}
          style={{ '--log-side-width': aiPanelOpen ? `${analysisWidth}px` : '390px' }}>
          {visiblePanel && !aiPanelOpen && <header className="flex shrink-0 items-center gap-2 border-b border-current/15 px-4 py-2.5">
            <h2 className="text-sm font-semibold">{visiblePanel === 'filters' ? tr('过滤') : tr('问题列表')}</h2>
            {visiblePanel === 'filters' && <>
              <span className="log-filter-badge" aria-label={tr('筛选条件')}>{filterCount}</span>
              <button type="button" onClick={resetFilters} className="wb-btn wb-compact wb-ghost ms-auto">{tr('重置')}</button>
            </>}
            {visiblePanel === 'issues' && <>
              <span className="log-filter-badge">{viewEngine.issues.length}</span>
              {incidentDesk.tab === 'issues' && <button type="button" role="switch" aria-checked={incidentMode}
                title={tr('合并重复日志并精简 AI 输入')} aria-label={tr('合并重复日志并精简 AI 输入')}
                className="wb-btn wb-compact wb-ghost ms-auto" onClick={() => { setIncidentMode(!incidentMode); setIncidentView({}); }}>
                <i className="li-switch"/>{tr('合并重复')}
              </button>}
            </>}
            <button type="button" aria-label={tr('关闭')} className={`wb-icon-btn wb-compact wb-ghost ${visiblePanel === 'issues' && incidentDesk.tab !== 'issues' ? 'ms-auto' : ''}`} onClick={() => closeSidePanel()}><X size={14} /></button>
          </header>}
          {visiblePanel === 'issues' && <LogIssueInbox desk={incidentDesk} key={queryScopeKey} groups={viewEngine.issues} selectedId={selectedIssue?.id} busy={analysisBlocked || aiAnalyzing || aiHistoryReadOnly}
            rows={filtered} chainRows={entries} sourceLines={sourceLines.current} windowCount={viewEngine.windowRows.length} truncated={snapshotTruncated}
            mode={incidentMode} page={currentIncidentView?.page} split={currentIncidentView?.split} pending={viewEngine.pending} onCancel={viewEngine.cancel}
            onPage={page => setIncidentView({ ...currentIncidentView, scope: queryScopeKey, page })}
            onSplit={signature => setIncidentView({ scope: queryScopeKey, split: signature ? [...(currentIncidentView?.split || []), signature] : [] })}
            onInspect={showDetail}
            ungroupedIssueCount={viewEngine.ungroupedIssueCount}
            onSelect={group => { setSelectedIssue({ ...group, documentId }); setDetailEntry({ entry: group.representative, context: group.context, label: sourceLabel, documentId }); }}
            onLocate={group => locateIssue(group, documentId)} onMark={markIssue} onAnalyze={group => onAiAnalyze(tr('请核对所选问题的原始日志，区分事实、推测与验证步骤。'), group.context, documentId)} />}
          {visiblePanel === 'filters' && <div key={documentId + ':' + filterReset} className="log-filter-scroll min-h-0 flex-1 overflow-y-auto">
            <LogWorkbenchFilters filter={filter} onFilter={setFilter}
              filterText={filterTextInput} source={source} filterDevice={filterDevice} sourceIdentity={sourceIdentity}
              timeRange={timeRange} onTimeRange={setTimeRange} buffers={buffers} onApplyPreset={applyFilterPreset}
              levels={levels} counts={counts} harmony={isHarmonyLog} theme={logTheme} isDark={isDark}
              running={running} tools={tools} changeTools={updateTools}>
              <LogSceneFilters value={filterTextInput} onScene={changeScene} groups={viewEngine.issues} />
            </LogWorkbenchFilters>
          </div>}
          <div hidden={!aiPanelOpen} className="log-workbench-analysis min-h-0 flex-1 [container-type:size]">
          {/* 全屏遮罩 */}
            {!aiFullscreen && <div onMouseDown={onResizeStart} className="log-analysis-resize" aria-hidden="true" />}

            {/* AI Panel Header */}
            <header className="log-chat-head">
              <div className="log-chat-meta">
                <span className="log-chat-mark"><Sparkles size={17}/></span>
                <div>
                  <h3>{tr('日志对话')}
                    {contextUsage?.percent > 0 && <small title={tr('已用 {0} / {1} tokens',{0:contextUsage.usedTokens,1:contextUsage.maxTokens})}>{contextUsage.percent}%</small>}
                  </h3>
                  {aiSource && <p data-error={!!aiSource.unavailable} title={modelLabel}>{modelLabel}</p>}
                </div>
              </div>
              <div className="log-chat-tools wb-compact">
                {aiTurns.length > 0 && <>
                  <button type="button" className="wb-icon-btn wb-ghost" title={tr('搜索当前对话')} aria-label={tr('搜索当前对话')} onClick={()=>findChat.current?.()}><Search size={15}/></button>
                  <button type="button" className="wb-icon-btn wb-ghost" title={tr('导出')} aria-label={tr('导出')} disabled={aiAnalyzing} onClick={onAiExport}><FileDown size={15}/></button>
                  <button type="button" className="wb-icon-btn wb-ghost" title={tr('清空')} aria-label={tr('清空')} disabled={aiAnalyzing} onClick={onAiClear}><Trash2 size={15}/></button>
                </>}
                <button type="button" className="wb-icon-btn wb-ghost" title={aiFullscreen ? tr('退出全屏') : tr('全屏查看')} aria-label={aiFullscreen ? tr('退出全屏') : tr('全屏查看')} onClick={onToggleFullscreen}>
                  {aiFullscreen ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
                </button>
                <button type="button" className="wb-icon-btn wb-ghost" aria-label={tr('收起分析')} title={tr('收起分析')} onClick={()=>closeSidePanel()}><X size={16}/></button>
              </div>
            </header>
            {/* AI Content Area */}
                {aiAnalyzing && (
                  <span className="log-chat-progress">
                    <Loader2 size={12} className="animate-spin" />
                    {analysisStates.at(-1)?.status === 'awaiting-confirmation' ? tr('等待发送确认')
                      : analysisStates.at(-1)?.status === 'preparing' ? tr('正在准备本次分析')
                        : analysisStates.at(-1)?.status === 'stopping' ? tr('正在停止本次分析')
                          : mapReduceProgress
                      ? mapReduceProgress.phase === 'map'
                        ? tr("分块分析 {0}/{1}{2}", { 0: mapReduceProgress.current, 1: mapReduceProgress.total, 2: mapReduceProgress.lineRange ? tr("（第 {0} 行）", { 0: mapReduceProgress.lineRange }) : '' })
                        : mapReduceProgress.phase === 'compress'
                          ? tr("正在压缩上下文…")
                          : tr("汇总分析中…")
                      : analysisStates.at(-1)?.status === 'responding' ? tr('正在接收分析内容')
                        : analysisStates.at(-1)?.status === 'sending' ? tr('已确认，等待 AI 回复') : tr('正在准备本次分析')}
                  </span>
                )}
            <LogThread findRef={findChat} key={documentId} active={aiPanelOpen} revision={aiRevision} onMatch={setMatchedTurn}
              initialQuery={historyOrigin?.documentId === documentId ? historyOrigin.query : ''}>
              <div className="px-4 py-3">
              {analysisScope && <div className="mb-3"><LogInlineAnalysisScope scope={analysisScope} isDark={isDark} expanded={viewPreferences.view.scopeExpanded} onExpandedChange={value => setViewField('scopeExpanded', value)} /></div>}
              {aiError && (!conversationReady || !analysisStates.some(state => state?.error === aiError)) && (
                <div className={`text-sm ${isDark ? 'text-red-400' : 'text-red-600'}`}>
                  <span className="font-bold">{tr("错误：")}</span>{tr(aiError)}
                  {!conversationReady && <button type="button" onClick={resetBackendConversation} className="ml-2 rounded border border-current px-2 py-1 text-xs">{tr('重试重置分析上下文')}</button>}
                </div>
              )}
              {aiTurns.length > 0 ? (
                <div className="space-y-4">
                  {aiTurns.map((turn, idx) => {
                    const isLastTurn = idx === aiTurns.length - 1;
                    const showThinking = isLastTurn && aiAnalyzing && analysisStates[idx]?.status === 'responding';
                    return (
                    <div key={idx} data-log-turn={idx}>
                        {/* 轮次标题 */}
                        <div className={`text-xs font-bold mb-2 ${isDark ? 'text-purple-400' : 'text-purple-600'}`}>
                          {turn.header}
                        </div>
                        <LogAnalysisStatus state={analysisStates[idx]} busy={isLastTurn && aiAnalyzing} hasAnswer={isLogAnalysisAnswer(turn.content)} hasReasoning={Boolean(turn.reasoning)}
                          readOnly={aiHistoryReadOnly} isDark={isDark} onRetry={isLastTurn && frozenScope ? retryLogAnalysis : undefined} retryDisabled={aiAnalyzing || analysisBlocked}
                          retryLabel={tr('用原材料重新核对')} />
                        {/* 本轮思考面板 */}
                        {turn.reasoning && (
                          <div className={`mb-2 rounded-lg border overflow-hidden ${isDark ? 'border-[#3E4145] bg-[#1A1B1D]' : 'border-slate-200 bg-slate-50'}`}>
                            <button
                              onClick={() => {
                                const turns = [...aiTurns];
                                turns[idx].reasoningExpanded = !turns[idx].reasoningExpanded;
                                setAiTurns(turns);
                              }}
                              className={`flex items-center gap-2 w-full px-3 py-1.5 text-xs font-medium transition-colors ${isDark ? 'text-[#9AA0A6] hover:text-[#E8EAED]' : 'text-slate-500 hover:text-slate-700'}`}
                            >
                              {showThinking ? (
                                <Loader2 size={12} className="animate-spin text-purple-400" />
                              ) : (
                                <span className="text-purple-400">&#128294;</span>
                              )}
                              <span>{showThinking ? tr("思考中…") : tr("已完成思考")}</span>
                              <span className={`ml-auto transition-transform ${turn.reasoningExpanded ? 'rotate-180' : ''}`}>
                                <ChevronDown size={12} />
                              </span>
                            </button>
                            {turn.reasoningExpanded && (
                              <div className={`px-3 pb-2 text-xs leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto ${isDark ? 'text-[#9AA0A6]' : 'text-slate-500'}`}>
                                {turn.reasoning}
                                {showThinking && <span className="inline-block w-1.5 h-3 ml-0.5 bg-purple-400/60 animate-pulse align-middle" />}
                              </div>
                            )}
                          </div>
                        )}
                        {/* 本轮回答内容 */}
                        {turn.content ? (
                          <div className={`text-sm leading-relaxed ${isDark ? 'text-[#E8EAED]' : 'text-slate-700'}`}>
                            <LogInlineAnalysisResult content={turn.content} allowedRefs={turn.evidenceRefs} evidence={evidenceByRef} isDark={isDark} onLocateEvidence={locateEvidence} renderMarkdown={content => <AiMarkdownRender allowedRefs={turn.evidenceRefs} content={content} isDark={isDark} />} />
                  {isLastTurn && !aiAnalyzing && <LogBridgeActions key={turn.analysisId || documentId}
                    rows={frozenScope?.rows || turn.evidenceRefs.map(ref => evidenceByRef.get(ref)).filter(Boolean)}
                    deviceId={captureDeviceId} sessionId={historyOrigin?.documentId === documentId ? historyOrigin.id : undefined}
                    sourceLabel={sourceLabel} answer={turn.content} question={frozenScope?.prompt || ''}
                    theme={logTheme} partial={frozenScope?.partial ?? snapshotTruncated} />}
                            {showThinking && (
                              <span className="inline-block w-2 h-4 ml-0.5 bg-purple-400 animate-pulse align-middle" />
                            )}
                          </div>
                        ) : showThinking && !turn.reasoning ? (
                          <div className={`flex items-center gap-2 text-sm ${isDark ? 'text-[#80868B]' : 'text-slate-400'}`}>
                            <Loader2 size={14} className="animate-spin text-purple-400" />{tr("AI 正在分析日志…")}</div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : aiAnalyzing ? (
                <div className={`flex flex-col items-center justify-center h-full ${isDark ? 'text-[#80868B]' : 'text-slate-400'}`}>
                  <Loader2 size={32} className="mb-3 animate-spin text-purple-400" />
                  <p className="text-sm">{tr("AI 正在分析日志，请稍候…")}</p>
                </div>
              ) : (
                <div className={`flex flex-col items-center justify-center h-full ${isDark ? 'text-[#80868B]' : 'text-slate-400'}`}>
                  <Sparkles size={28} className="mb-2 opacity-50" />
                  <p className="text-sm">{tr('点击“分析当前筛选”，检查完整发送预览后再开始。')}</p>
                  <p className="text-xs mt-1">{tr("将基于当前 {0} 条过滤后日志进行分析", { 0: filtered.length.toLocaleString(getLocale()) })}</p>
                </div>
              )}
              </div>
            </LogThread>

            {/* AI Input Bar */}
            {aiHistoryReadOnly && <div className="log-branch wb-actions wb-compact p-3">
              <button type="button" disabled={!hasAnalysisAnswer} className="wb-btn wb-primary" onClick={branchHistory}>{tr('沿用证据追问')}</button>
              <button type="button" className="wb-btn" onClick={onAiClear}>{tr('开始新的分析')}</button>
            </div>}
            {!aiHistoryReadOnly && <>
              {frozenScope && <div className="log-follow-range wb-actions wb-compact px-4 py-1.5">
                {[['evidence', tr('本次证据')], ['new', tr('新增日志 +{0}', { 0: deltaCount })], ['current', tr('当前筛选')]].map(([id,label]) =>
                  <button type="button" key={id} className="wb-btn wb-ghost" aria-pressed={followRange === id}
                    disabled={aiAnalyzing || (id === 'new' && !deltaCount)} onClick={() => setFollowRange(id)}>{label}</button>)}
              </div>}
              <LogAnalysisComposer value={aiCustomPrompt} onPromptChange={setAiCustomPrompt} thinking={aiThinkingMode} onThinkingChange={setAiThinkingMode}
                handoff={aiPanelOpen && <LogFilterHandoff compact rows={frozenScope?.rows ?? filtered} deviceId={frozenScope?.deviceId ?? captureDeviceId}
                  sourceTruncated={frozenScope?.partial ?? snapshotTruncated} isDark={isDark} disabled={!frozenScope && queryBlocked} label={tr('带到 AI 中心')} />}
                busy={aiAnalyzing} state={analysisStates.at(-1)} hasAnswer={hasAnalysisAnswer}
                disabled={frozenScope && followRange === 'evidence' ? !conversationReady : analysisBlocked || (followRange === 'new' ? !deltaCount : !filtered.length)}
                onSubmit={submitFollowup} onStop={() => onAiStop().catch(failure => setAiError(failure.message))}
                theme={logTheme} isDark={isDark} />
            </>}

            <div ref={setUsageTarget} className="flex min-h-0 max-h-[40%] flex-col overflow-hidden px-4 pb-2 empty:hidden" />
          </div>
        </aside>
      </div>


      {/* 日志诊断规则库弹窗 */}
      {detailEntry?.temporary && detailEntry.documentId === documentId && detailEntry.sourceIdentity === sourceIdentity && <LogEntryDetail
        key={detailEntry.documentId + ':temporary:' + detailEntry.entry.id} entry={detailEntry.entry} context={detailEntry.context} theme={logTheme}
        temporary onClose={() => setDetailEntry(null)} />}
      {detailEntry && !detailEntry.temporary && <LogEntryDetail key={detailEntry.documentId + ':' + detailEntry.entry.id} entry={detailEntry.entry} context={detailEntry.context} scopeLabel={detailEntry.label} theme={logTheme}
        bridgeRows={detailEntry.bridgeRows || detailEntry.context} deviceId={captureDeviceId}
        wrap={viewPreferences.view.detailWrap} onWrapChange={value => viewPreferences.setField('detailWrap', value)}
        onClose={() => setDetailEntry(null)} onFilter={rowFilter} onTimeWindow={aroundEntry} busy={analysisBlocked || aiAnalyzing || aiHistoryReadOnly}
        onAnalyze={rows => { const expected = detailEntry.documentId; setDetailEntry(null); void onAiAnalyze(tr('请核对所选上下文中的日志事实与待验证线索。'), rows, expected); }}
        onMark={entry => { if (detailEntry.documentId === latestDocument.current?.documentId) markIssue({ representative: entry, context: detailEntry.context }); }} />}
      <LogExportDialog open={Boolean(exportOpen)} initialFormat={exportOpen === 'md' ? 'md' : undefined}
        initialNotes={{model:filterDevice?.model,steps:incidentDesk.events?.map(event=>event.title||event.note).filter(Boolean).join('\n')}}
        isDark={isDark} onClose={() => setExportOpen(false)} onMessage={setNote} getSnapshot={getSnapshot}
        scopes={[{ id: 'filtered', label: tr('当前筛选（{0} 条）', { 0: filtered.length }), count: filtered.length }, { id: 'loaded', label: tr('已加载窗口（{0} 条）', { 0: viewEngine.windowRows.length }), count: viewEngine.windowRows.length },
          ...(selectedIssue?.context?.length ? [{ id: 'issue', label: tr('所选问题上下文（{0} 条）', { 0: selectedIssue.context.length }), count: selectedIssue.context.length }] : [])]} />
      {close.request && <LogClosePrompt key={close.request.requestId} request={close.request} onSave={close.save} onResolve={close.resolve} approved={close.approved} isDark={isDark} />}
      <AppMessageDialogHost theme={logTheme} isDark={isDark} />
      <DiagnosticRuleLibrary
        theme={t}
        open={ruleLibraryOpen}
        onClose={() => { setRuleLibraryOpen(false); void refreshRules(); }}
        isVip={canUseMembershipFeature(vipStatus, 'log-rules')}
        onVipRequired={feature => showVipBlock(feature, 'log-rules')}
      />

      {membershipOrigin && <MembershipDialog feature={membershipOrigin.feature} capability={membershipOrigin.capability} theme={logTheme} status={vipStatus}
        onRetry={refreshVipStatus} onReturn={returnFromMembership}
        showToast={message => { setNoteType('info'); setNote(message); }}
        onActivated={activateMembership} />}
      <AiOutboundPreviewHost logScope={aiAnalyzing ? frozenScope : null} isDark={isDark} usageTarget={usageTarget} usagePlacement="inline" usageHidden={!aiPanelOpen} usageExpanded={viewPreferences.view.usageExpanded} onUsageExpandedChange={value => setViewField('usageExpanded', value)} />
    </div>
  );
}

// H5: 使用 React.memo 避免不必要的重渲染（仅当 props 变化时才重新渲染）
const LogRow = memo(function LogRow({ entry, isDark, colWidths, highlighted, highlight, marked, onMark, onDetail, onFilter, disabled }) {
  useLocale();
  const level = entry.level || 'V', pkg = entry.pkg || entry.processName || '', tag = entry.domain ? entry.domain + '/' + (entry.tag || '') : entry.tag || '';
  const rawPreview = logListPreview(entry.raw), message = logListPreview(entry.message ?? entry.raw), packagePreview = logListPreview(pkg), tagPreview = logListPreview(tag);
  const sourceTime = logEntryTimestamp(entry), time = sourceTime.value !== null ? fmtTs(sourceTime.value) : Number.isFinite(entry.receivedAt) ? tr('接收 {0}', { 0: fmtTs(entry.receivedAt) }) : '--';
  const shortTime = time === '--' ? time : time.split(' ').at(-1);
  const grid = colWidths ? colWidths.ts + 'px ' + colWidths.level + 'px ' + colWidths.pkg + 'px ' + colWidths.tag + 'px minmax(0,1fr)' : '140px 28px 100px 100px minmax(0,1fr)';
  const detailHint = tr('双击查看完整原文');
  return <div data-log-id={String(entry.id)} className={`grid gap-2 select-text border-l-2 px-4 py-1.5 ${highlighted ? isDark ? 'border-violet-400 bg-violet-500/10' : 'border-violet-500 bg-violet-50' : isDark ? 'border-transparent border-b border-white/5 hover:bg-white/5' : 'border-transparent border-b border-slate-100 hover:bg-slate-50'}`}
    style={{ gridTemplateColumns: grid, height: LOG_ROW_HEIGHT }} title={rawPreview.text + '\n' + detailHint} onDoubleClick={event => {
      if (!event.target.closest('button:not([data-log-detail])')) onDetail(entry);
    }}>
    <span className={`flex min-w-0 items-center gap-1 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
      <button type="button" disabled={disabled} aria-label={tr('标记日志 {0}', { 0: time })} title={marked ? tr('已标记，可添加另一条备注') : tr('标记问题发生的位置')} onClick={event => { event.stopPropagation(); onMark(entry); }} className={`shrink-0 rounded p-0.5 disabled:opacity-40 hover:bg-emerald-500/15 ${marked ? 'text-emerald-500' : ''}`}><BookmarkPlus size={12} /></button><span className="truncate" title={time}>{shortTime}</span>
    </span>
    <span className={`rounded px-1 text-center text-xs font-bold ${levelBgColors[level]} ${levelColors[level]}`}>{level}</span>
    <button type="button" disabled={disabled || !pkg} className={`min-w-0 truncate text-left disabled:cursor-default ${isDark ? 'text-emerald-400/80' : 'text-emerald-600'}`} title={packagePreview.text} onClick={event => { event.stopPropagation(); onFilter({ field: 'pkg', value: pkg, mode: 'include' }); }}>{packagePreview.text}</button>
    <button type="button" disabled={disabled || !entry.tag} className={`min-w-0 truncate text-left disabled:cursor-default ${isDark ? 'text-cyan-400/80' : 'text-cyan-600'}`} title={tagPreview.text} onClick={event => { event.stopPropagation(); onFilter({ field: 'tag', value: entry.tag, mode: 'include' }); }}>{tagPreview.text}</button>
    <button type="button" data-log-detail="" className={`min-w-0 select-text truncate text-left ${isDark ? 'text-slate-200' : 'text-slate-700'}`} aria-label={tr('查看日志详情 {0}', { 0: message.text.slice(0, 80) })} title={message.text + '\n' + detailHint}
      onClick={event => { if (event.detail === 0) onDetail(entry); }}>
      {entry.fileName && <span className="log-row-file" title={entry.fileName}>{entry.fileName.split(/[\\/]/).at(-1)}:{entry.lineNumber}</span>}
      {highlight ? highlightParts(message.text, highlight).map((part,i)=>i%2 ? <mark key={i}>{part}</mark> : part) : message.text}
    </button>
  </div>;
});

// 轻量 Markdown 渲染组件（用于 AI 分析结果展示）
// 使用增量解析 + useDeferredValue 避免长文本时 UI 卡死
const AiMarkdownRender = memo(function AiMarkdownRender({ content, isDark, allowedRefs }) {
  const locale = useLocale();
  // useDeferredValue: 让 React 在空闲时才渲染 Markdown，不阻塞用户交互
  const deferredContent = useDeferredValue(content);
  // M10: parseMarkdown 缓存优化 - useMemo 本身已提供基于 deferredContent 的 memoization，
  // 内容相同时不会重新解析；useDeferredValue 进一步确保只在空闲时更新。
  // 注：不使用 ref 缓存，因为 React 19 不允许在 render 阶段（useMemo 内）访问 refs。
  const blocks = useMemo(() => { void locale; return parseMarkdown(deferredContent); }, [deferredContent, locale]);
  const isStale = content !== deferredContent;
  const trusted = useMemo(() => new Set(allowedRefs), [allowedRefs]);
  function inline(text) {
    return renderInline(text,isDark).replace(/\[(L[1-9]\d*)\]/g, (token,id) => trusted.has(id)
      ? '<button type="button" class="log-inline-ref" data-log-reference="'+id+'">'+token+'</button>' : token);
  }
  function jump(event) {
    const id = event.target.closest('[data-log-reference]')?.dataset.logReference;
    if (id && trusted.has(id)) event.currentTarget.closest('[data-log-turn]')?.querySelector('[data-log-target="'+id+'"]')?.click();
  }

  return (
    <div onClick={jump} className={`space-y-2 transition-opacity ${isStale ? 'opacity-60' : 'opacity-100'}`}>
      {blocks.map((block, i) => {
        if (block.type === 'heading') {
          const sizes = { 1: 'text-xl', 2: 'text-lg', 3: 'text-base', 4: 'text-sm', 5: 'text-sm', 6: 'text-xs' };
          const colors = { 1: isDark ? 'text-purple-200' : 'text-purple-900', 2: isDark ? 'text-purple-300' : 'text-purple-800', 3: isDark ? 'text-purple-400' : 'text-purple-700', 4: isDark ? 'text-purple-400' : 'text-purple-600', 5: isDark ? 'text-purple-500' : 'text-purple-500', 6: isDark ? 'text-purple-500' : 'text-purple-500' };
          const borders = { 1: 'border-b border-purple-500/40 pb-1', 2: 'border-b border-purple-500/30 pb-1', 3: 'border-b border-purple-500/20 pb-0.5' };
          return (
            <div key={i} className={`${sizes[block.level] || 'text-xs'} font-bold ${colors[block.level]} ${borders[block.level] || ''}`}
              dangerouslySetInnerHTML={{ __html: inline(block.text) }} />
          );
        }
        if (block.type === 'hr') {
          return (
            <hr key={i} className={`border-t ${isDark ? 'border-[#3E4145]' : 'border-slate-200'}`} />
          );
        }
        if (block.type === 'quote') {
          return (
            <blockquote key={i} className={`pl-3 py-1 border-l-2 text-xs ${isDark ? 'border-purple-600 bg-[#2A2C2F] text-[#9AA0A6]' : 'border-purple-400 bg-slate-50 text-slate-500'}`}
              dangerouslySetInnerHTML={{ __html: inline(block.text) }} />
          );
        }
        if (block.type === 'table') {
          return (
            <div key={i} className="overflow-x-auto">
              <table className={`w-full text-xs border-collapse ${isDark ? 'border-[#3E4145]' : 'border-slate-200'}`}>
                <thead>
                  <tr className={isDark ? 'bg-[#2D2F33]' : 'bg-slate-100'}>
                    {block.headers.map((h, j) => (
                      <th key={j} className={`px-3 py-2 text-left font-bold border ${isDark ? 'border-[#3E4145] text-purple-300' : 'border-slate-200 text-purple-700'}`}
                        dangerouslySetInnerHTML={{ __html: inline(h) }} />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={ri} className={isDark ? (ri % 2 ? 'bg-slate-800/30' : '') : (ri % 2 ? 'bg-slate-50' : '')}>
                      {row.map((cell, ci) => (
                        <td key={ci} className={`px-3 py-2 border ${isDark ? 'border-[#3E4145] text-[#E8EAED]' : 'border-slate-200 text-slate-600'}`}
                          dangerouslySetInnerHTML={{ __html: inline(cell) }} />
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.type === 'code') {
          return (
            <pre key={i} className={`text-xs p-3 rounded-lg overflow-x-auto font-mono ${isDark ? 'bg-[#2D2F33] text-emerald-300 border border-[#3E4145]' : 'bg-slate-100 text-emerald-700 border border-slate-200'}`}>
              {block.text}
            </pre>
          );
        }
        if (block.type === 'list') {
          return (
            <ul key={i} className="space-y-1 pl-1">
              {block.items.map((item, j) => (
                <li key={j} className="flex gap-2">
                  <span className={isDark ? 'text-purple-400' : 'text-purple-500'}>•</span>
                  <span className="flex-1" dangerouslySetInnerHTML={{ __html: inline(item) }} />
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ordered') {
          const start = block.start || 1;
          return (
            <ol key={i} className="space-y-1 pl-1">
              {block.items.map((item, j) => (
                <li key={j} className="flex gap-2">
                  <span className={`font-bold ${isDark ? 'text-purple-400' : 'text-purple-500'} w-6 text-right shrink-0`}>{start + j}.</span>
                  <span className="flex-1" dangerouslySetInnerHTML={{ __html: inline(item) }} />
                </li>
              ))}
            </ol>
          );
        }
        // paragraph
        return (
          <p key={i} dangerouslySetInnerHTML={{ __html: inline(block.text) }} />
        );
      })}

    </div>
  );
});

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderInline(text, isDark) {
  let html = escapeHtml(text);
  // bold
  html = html.replace(/\*\*(.+?)\*\*/g, `<strong class="${isDark ? 'text-purple-300' : 'text-purple-700'}">$1</strong>`);
  // inline code
  html = html.replace(/`([^`]+)`/g, `<code class="px-1 py-0.5 rounded text-xs font-mono ${isDark ? 'bg-[#3E4145] text-emerald-300' : 'bg-slate-100 text-emerald-700'}">$1</code>`);
  return html;
}

// 预编译正则表达式，避免循环中反复创建
const RE_HEADING = /^(#{1,6})\s+(.+)$/;
const RE_HR_DASH = /^---+\s*$/;
const RE_HR_STAR = /^\*\*\*+\s*$/;
const RE_HR_UNDER = /^___+\s*$/;
const RE_TABLE_SEP = /^\|?[\s:]*-{2,}[\s:|-]*\|/;
const RE_UL = /^[-*]\s+/;
const RE_OL = /^(\d+)\.\s+/;
const RE_QUOTE = /^>\s*/;

function parseMarkdown(content) {
  const lines = content.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // code block
    if (line.trim().startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      blocks.push({ type: 'code', text: codeLines.join('\n') });
      continue;
    }

    // heading
    const headingMatch = line.match(RE_HEADING);
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2] });
      i++;
      continue;
    }

    // horizontal rule
    const trimmedLine = line.trim();
    if (RE_HR_DASH.test(trimmedLine) || RE_HR_STAR.test(trimmedLine) || RE_HR_UNDER.test(trimmedLine)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // table: 表头行 | --- | 分隔行 | 数据行
    if (line.includes('|') && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1].trim())) {
      const tableLines = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        tableLines.push(lines[i].trim());
        i++;
      }
      // 解析表格
      const rows = tableLines.map(l => {
        let cleaned = l.trim();
        if (cleaned.startsWith('|')) cleaned = cleaned.slice(1);
        if (cleaned.endsWith('|')) cleaned = cleaned.slice(0, -1);
        return cleaned.split('|').map(c => c.trim());
      });
      // 第一行是表头，第二行是分隔符（跳过），其余是数据
      if (rows.length >= 2) {
        blocks.push({ type: 'table', headers: rows[0], rows: rows.slice(2) });
      }
      continue;
    }

    // unordered list
    if (RE_UL.test(trimmedLine)) {
      const items = [];
      while (i < lines.length && RE_UL.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(RE_UL, ''));
        i++;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // ordered list
    if (RE_OL.test(trimmedLine)) {
      const items = [];
      let start = 1;
      const firstMatch = trimmedLine.match(RE_OL);
      if (firstMatch) {
        const parsed = parseInt(firstMatch[1], 10);
        if (!isNaN(parsed)) start = parsed;
      }
      while (i < lines.length && RE_OL.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(RE_OL, ''));
        i++;
      }
      blocks.push({ type: 'ordered', items, start });
      continue;
    }

    // blockquote
    if (RE_QUOTE.test(line.trim())) {
      const quoteLines = [];
      while (i < lines.length && RE_QUOTE.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(RE_QUOTE, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: quoteLines.join(' ') });
      continue;
    }

    // skip empty lines
    if (line.trim() === '') {
      i++;
      continue;
    }

    // paragraph - collect consecutive non-empty lines
    const paraLines = [];
    while (i < lines.length && lines[i].trim() !== '' && !lines[i].trim().startsWith('```') && !RE_HEADING.test(lines[i]) && !RE_UL.test(lines[i].trim()) && !RE_OL.test(lines[i].trim()) && !RE_QUOTE.test(lines[i].trim()) && !(lines[i].includes('|') && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1].trim()))) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}
