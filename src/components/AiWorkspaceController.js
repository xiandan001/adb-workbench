import { useCallback, useEffect, useRef, useState } from 'react';
import { tr, useLocale } from '../shared/i18n';
import { AI_WORKSPACE_MODES, appendWorkspaceBasket, completeWorkspaceTurn, createWorkspaceCase, editWorkspaceCase, prepareWorkspaceContext, prepareWorkspaceHandoff, selectedWorkspaceBasketItems, toggleWorkspaceSelection, workspaceDeviceOnline, workspacePreviewFresh, workspaceReportRef, workspaceRequestCurrent } from './AiWorkspaceState';
import { adoptWorkspaceDefaults, normalizeWorkspaceReportRequest, prepareWorkspaceVerification, aiSelectionDraft, readAiSelectionDraft, saveAiSelectionDraft, restoreAiSelectionDraft, collectedPreviewCanReview } from './AiWorkspaceFlow';
import { editableTask } from './AiWorkspaceTaskEditing';
import { batchedSource, perfettoBudget, perfettoSource, validateLocalMaterialBudget, validateMaterialPlan } from '../shared/aiMaterialBudget.js';
import { createWorkspaceStream } from '../shared/aiWorkspaceStream.js';

const newCase = (mode, deviceId = '') => createWorkspaceCase(mode, deviceId, crypto.randomUUID());
const api = () => window.electronAPI;

export default function useAiWorkspace({ active, devices = [], activeDeviceId, applicationContext, incomingHandoffId, incomingReportRef, modeRequest, onModeChange, onOpenTasks, showToast, membershipActive }) {
  const locale = useLocale();
  const [restoration] = useState(() => {
    try { return { ...restoreAiSelectionDraft(readAiSelectionDraft(window.localStorage), newCase), error: '' }; }
    catch (error) { return { error: error.message }; }
  });
  const [mode, setSelectedMode] = useState(restoration.mode || 'analysis');
  const modeRef = useRef(mode), activeRef = useRef(active);
  const setMode = useCallback(value => { if (AI_WORKSPACE_MODES.includes(value)) { modeRef.current = value; setSelectedMode(value); } }, []);
  const [cases, setCases] = useState(() => restoration.cases || Object.fromEntries(AI_WORKSPACE_MODES.map(item => [item, newCase(item, activeDeviceId)])));
  const [draftPersistenceError, setDraftPersistenceError] = useState(restoration.error);
  const [draftNotice, setDraftNotice] = useState(Boolean(restoration.cases && Object.values(restoration.cases).some(value => value.restoredSelection)));
  const [sources, setSources] = useState({ sources: [], checks: [], entitled: false });
  const memberEntitled = (membershipActive ?? sources.entitled) === true;
  const entitled = Boolean(sources.externalModel) || memberEntitled;
  const [loading, setLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [history, setHistory] = useState([]);
  const [recent, setRecent] = useState([]);
  const [checkpoints, setCheckpoints] = useState([]);
  const historyRevision = useRef(0);
  const [casebook, setCasebook] = useState([]);
  const [pendingHandoff, setPendingHandoff] = useState(null);
  const [pendingBasket, setPendingBasket] = useState(false);
  const [pendingReport, setPendingReport] = useState(null);
  const [reportBusy, setReportBusy] = useState('');
  const [reportError, setReportError] = useState('');
  const [materialBudgets, setMaterialBudgets] = useState({});
  const casesRef = useRef(cases); const alive = useRef(true); const refreshTicket = useRef(0); const reportLock = useRef(false);
  const incomingHandled = useRef('');
  const reportRequestHandled = useRef('');
  const basketRefreshTicket = useRef(0), handoffTicket = useRef(0);
  const collecting = useRef(new Map());
  const update = useCallback((key, change) => {
    const next = { ...casesRef.current, [key]: change(casesRef.current[key]) };
    casesRef.current = next;
    if (alive.current) setCases(next);
  }, []);

  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => {
    if (!modeRequest) return;
    const target = modeRequest.caseId
      ? AI_WORKSPACE_MODES.find(key => casesRef.current[key].caseId === modeRequest.caseId)
      : modeRequest.mode;
    if (target) setMode(target);
  }, [modeRequest, setMode]);
  useEffect(() => { onModeChange?.(mode); }, [mode, onModeChange]);
  useEffect(() => api()?.onAiWorkspaceMaterialBudget?.(payload => {
    const plan = validateMaterialPlan(payload);
    if (!plan || !alive.current || !activeRef.current) return;
    const key = Object.keys(casesRef.current).find(key => casesRef.current[key].caseId === plan.caseId);
    const current = casesRef.current[key];
    if (key !== modeRef.current || current?.preview?.id !== plan.previewId || current.busy !== 'analyze') return;
    if (Boolean(plan.perfetto) !== current.preview.entries.some(perfettoSource)
      || Boolean(plan.batched) !== current.preview.entries.some(batchedSource)) return;
    setMaterialBudgets(previous => ({ ...previous, [key]: { ...(previous[key]?.previewId === plan.previewId ? previous[key] : {}),
      caseId: current.caseId, revision: current.revision, previewId: plan.previewId, plan } }));
  }), []);

  useEffect(() => {
    if (reportLock.current) return;
    for (const key of AI_WORKSPACE_MODES) {
      const current = casesRef.current[key], next = adoptWorkspaceDefaults(current, devices, activeDeviceId, applicationContext);
      if (next !== current) update(key, () => next);
    }
  }, [devices, activeDeviceId, applicationContext, update]);
  useEffect(() => {
    if (!window.localStorage) return;
    try { saveAiSelectionDraft(aiSelectionDraft(mode, cases), window.localStorage); setDraftPersistenceError(''); }
    catch (error) { setDraftPersistenceError(error.message); }
  }, [mode, cases]);
  const retryDraftPersistence = () => {
    try { saveAiSelectionDraft(aiSelectionDraft(mode, casesRef.current), window.localStorage); setDraftPersistenceError(''); }
    catch (error) { setDraftPersistenceError(error.message); }
  };

  const openRequestedReport = useCallback(async request => {
    const { focusTurn, ...source } = request || {};
    const ref = normalizeWorkspaceReportRequest(source);
    if (!ref) { setReportError(tr('分析报告引用无效。')); return; }
    if (reportLock.current || Object.values(casesRef.current).some(value => value.busy)) { setPendingReport(request); return; }
    const key = ref.caseId ? AI_WORKSPACE_MODES.find(mode => casesRef.current[mode].caseId === ref.caseId) : 'analysis';
    if (!key) { setReportError(tr('原分析已不在当前会话中，请打开已保存的历史或案例。')); return; }
    const token = { caseId: casesRef.current[key].caseId, revision: casesRef.current[key].revision };
    reportLock.current = true; setReportBusy('load'); setReportError(''); setPendingReport(null);
    try {
      let report;
      if (ref.historyId || ref.casebookId) {
        const response = ref.historyId ? await api().aiWorkspaceHistoryLoad({ id: ref.historyId }) : await api().aiWorkspaceCasebookLoad({ id: ref.casebookId });
        if (!response?.ok) throw new Error(response?.error || tr('报告操作未完成，请重试。'));
        report = response.report;
      } else report = casesRef.current[key].turns.find(turn => turn.id === ref.turnId);
      if (!report) throw new Error(tr('原分析已不在当前会话中，请打开已保存的历史或案例。'));
      const current = casesRef.current[key];
      if (alive.current && current.caseId === token.caseId && current.revision === token.revision && !current.busy) {
        const point = focusTurn && report.conversation?.some(turn=>turn.id===focusTurn)
          ? { focusTurn,reading:{current:{turnId:focusTurn,offset:10,top:0}} } : {};
        update(key, value => ({ ...value, preparing: false, reportView: { report, reportRef: ref, ...point } })); setMode(key);
      }
    } catch (error) { if (alive.current) setReportError(error.message); }
    finally { reportLock.current = false; if (alive.current) setReportBusy(''); }
  }, [setMode, update]);
  useEffect(() => {
    if (!incomingReportRef?.requestId || reportRequestHandled.current === incomingReportRef.requestId) return;
    reportRequestHandled.current = incomingReportRef.requestId;
    void openRequestedReport(incomingReportRef);
  }, [incomingReportRef, openRequestedReport]);

  const refreshCheckpoints = useCallback(async () => {
    if (!api()?.aiWorkspaceResumeList) return;
    const result = await api().aiWorkspaceResumeList().catch(() => null);
    if (alive.current && result?.ok) setCheckpoints(result.items);
  }, []);
  const refreshHistory = useCallback(async () => {
    void refreshCheckpoints();
    const revision = historyRevision.current;
    const result = await api()?.aiWorkspaceHistoryList?.();
    if (!result?.ok) throw new Error(result?.error || tr('无法读取本地分析历史。'));
    if (alive.current) setHistory(result.items || []);
    if (alive.current && revision === historyRevision.current) {
      if (result.recentError) setReportError(result.recentError);
      else setRecent(result.recent || []);
    }
    const stored = await api()?.aiWorkspaceCasebookList?.({});
    if (stored?.ok && alive.current) setCasebook(stored.items || []);
  }, [refreshCheckpoints]);
  const refreshBasket = useCallback(async metadata => {
    if (!api()?.aiHandoffList) return;
    const ticket = ++basketRefreshTicket.current;
    let response;
    try { response = await api().aiHandoffList(); }
    catch (error) { if (!alive.current || ticket !== basketRefreshTicket.current) return false; throw error; }
    if (!alive.current || ticket !== basketRefreshTicket.current) return false;
    if (!response?.ok) throw new Error(response?.error || tr('无法读取本地证据篮。'));
    const current = casesRef.current.analysis;
    if (current.basketRevision !== null && response.basket.revision < current.basketRevision) return false;
    if (current.basketRevision === response.basket.revision) { setPendingBasket(false); return true; }
    if (current.busy || reportLock.current) { setPendingBasket(true); return false; }
    const retainedMetadata = response.basket.items.some(item => item.id === metadata?.id) ? metadata : undefined;
    update('analysis', value => appendWorkspaceBasket(value, response.basket, retainedMetadata));
    setPendingBasket(false);
    return true;
  }, [update]);
  const sourceDeviceId = mode === 'analysis' ? '' : cases[mode].deviceId;
  const refresh = useCallback(async () => {
    const ticket = ++refreshTicket.current;
    setLoading(true); setSourceError('');
    try {
      const result = await api()?.aiWorkspaceSources?.({ deviceId: sourceDeviceId });
      if (!result?.ok) throw new Error(result?.error || tr('无法读取 AI 工作区状态，请刷新后重试。'));
      if (alive.current && ticket === refreshTicket.current) setSources(result);
      await refreshHistory();
      if (alive.current && ticket === refreshTicket.current) await refreshBasket();
    } catch (error) {
      if (alive.current && ticket === refreshTicket.current) setSourceError(error.message);
    } finally { if (alive.current && ticket === refreshTicket.current) setLoading(false); }
  }, [refreshBasket, refreshHistory, sourceDeviceId]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const value of Object.values(casesRef.current)) {
        value.liveOutput?.close();
        void api()?.aiWorkspaceClose?.({ caseId: value.caseId }).catch(() => {});
      }
    };
  }, []);
  useEffect(() => { if (active) void refresh(); }, [active, locale, refresh]);
  useEffect(() => {
    if (active) return api()?.onAiOutboundSourceChanged?.(() => void refresh());
  }, [active, refresh]);
  const acceptHandoff = useCallback(async (metadata, force = false) => {
    const ticket = ++handoffTicket.current;
    if (metadata.basketItem) {
      const existing = casesRef.current.analysis;
      const hasDraft = value => value.question.trim() || value.text.trim() || value.sourceIds.length || value.contextRef || value.preview || value.reportView;
      if (existing.busy || reportLock.current || (!force && hasDraft(existing))) { setPendingHandoff(metadata); setMode('analysis'); return; }
      const synced = await refreshBasket();
      if (!alive.current || ticket !== handoffTicket.current) return;
      const current = casesRef.current.analysis;
      if (!current.basketItems.some(item => item.id === metadata.id)) {
        setPendingHandoff(synced ? null : metadata);
        if (synced) setSourceError(tr('所选上下文已过期，请重新带入。'));
        setMode('analysis'); return;
      }
      if (current.busy || reportLock.current || (!force && hasDraft(current))) { setPendingHandoff(metadata); setMode('analysis'); return; }
      update('analysis', value => ({ ...prepareWorkspaceHandoff(value, metadata), handoffId: '', handoff: null, basketItemIds: [metadata.id] }));
      setPendingHandoff(null); setMode('analysis'); return;
    }
    const targets = metadata.taskTargets || [];
    const key = targets.length ? 'task' : 'analysis';
    const current = casesRef.current[key];
    if (current.busy || reportLock.current || (!force && (current.question.trim() || current.draft ||
        (metadata.materials && (current.preview || current.reportView || current.text.trim() || current.sourceIds.length))))) {
      setPendingHandoff(metadata); setMode(key); return;
    }
    update(key, value => prepareWorkspaceHandoff(value, metadata));
    setPendingHandoff(null); setMode(key);
  }, [refreshBasket, setMode, update]);
  useEffect(() => {
    if (!incomingHandoffId || incomingHandled.current === incomingHandoffId) return;
    let valid = true;
    void api()?.aiHandoffGet?.({ handoffId: incomingHandoffId }).then(response => {
      if (!valid || !alive.current) return;
      if (!response?.ok) throw new Error(response?.error || tr('所选上下文已过期，请重新带入。'));
      incomingHandled.current = incomingHandoffId;
      return acceptHandoff(response.handoff);
    }).catch(error => { if (valid && alive.current) setSourceError(error.message); });
    return () => { valid = false; };
  }, [incomingHandoffId, acceptHandoff]);

  const run = async (operation, invoke, accept, keepReport = false) => {
    const key = mode; const current = casesRef.current[key];
    if (current.busy || reportLock.current) return;
    const token = { caseId: current.caseId, revision: current.revision, operation };
    const liveOutput = ['analyze','plan','generate'].includes(operation) && api()?.onAiWorkspaceStream
      ? createWorkspaceStream(api(), current.caseId, operation) : null;
    update(key, value => ({ ...value, liveOutput, busy: operation, error: '', errorCode: '',
      ...(operation === 'generate' ? { draft: null, draftEdits: null, savedTask: null, usage: null } : {}),
    }));
    const isCurrent = () => alive.current && workspaceRequestCurrent(casesRef.current[key], token);
    try {
      const request = invoke(current, liveOutput ? { streamId: liveOutput.id } : {});
      if (operation === 'collect') collecting.current.set(current.caseId, request);
      const response = await request;
      if (!isCurrent() || response?.cancelled || response?.code === 'CANCELLED') return;
      if (!response?.ok) throw Object.assign(new Error(response?.error || tr('操作未完成，请重试。')), { code: response?.code });
      if (operation === 'analyze' && response.recentItem && !response.cached) {
        const item = response.recentItem;
        historyRevision.current++;
        setRecent(items => [item, ...items.filter(row => row.id !== item.id &&
          (!item.conversationId || row.conversationId !== item.conversationId))].slice(0, 50));
      }
      if (response.historyWarning) setReportError(response.historyWarning);
      const local = response.preview?.id && validateLocalMaterialBudget(response.materialBudget, response.preview);
      if (local) {
        setMaterialBudgets(previous => ({ ...previous, [key]: { caseId: current.caseId, revision: current.revision, previewId: response.preview.id, local } }));
      }
      update(key, value => ({ ...accept(value, response), error: '', errorCode: '',
        ...(!keepReport && ['collect', 'compare', 'refresh'].includes(operation) ? { reportView: null } : {}),
        ...(operation === 'save' && response.script?.id ? { savedTask: { id: response.script.id, name: response.script.name || '' } } : {}),
      }));
      if (operation === 'save' && response.script?.id) {
        showToast?.(tr('测试任务已保存，尚未执行。'));
      }
      return response;
    } catch (error) {
      if (isCurrent()) update(key, value => ({ ...value, error: error.message || tr('操作未完成，请重试。'),
        errorCode: typeof error.code === 'string' ? error.code : '' }));
    } finally {
      if (operation === 'collect') collecting.current.delete(current.caseId);
      liveOutput?.close();
      if (operation === 'analyze') void refreshCheckpoints();
      if (isCurrent()) update(key, value => ({ ...value, busy: '', liveOutput: null }));
    }
  };
  const edit = changes => update(mode, current => editWorkspaceCase(current, changes));
  const editReport = () => update(mode, current => {
    const view = current.reportView;
    if (!view || current.busy || reportLock.current) return current;
    if (current.editBase?.reportView === view) return current;
    const original = current.preview?.id === view.report.preview.id && !view.report.conversation?.length;
    const question = view.report.preview.question;
    const draft = original ? editWorkspaceCase(current, { question })
      : prepareWorkspaceContext(current, view, 'followup');
    return { ...draft, question, editBase: { ...current, editBase: null } };
  });
  const cancelEdit = () => update(mode, current => current.busy || !current.editBase || current.editBase.reportView !== current.reportView
    ? current : { ...current.editBase, revision: current.revision + 1 });
  const cancel = async () => {
    const key = mode; const current = casesRef.current[key];
    if (!current.busy || current.busy === 'cancelling') return;
    current.liveOutput?.close();
    const pending = collecting.current.get(current.caseId);
    update(key, value => ({ ...value, liveOutput:null, revision: value.revision + 1, busy: 'cancelling', error: '' }));
    try {
      const response = await api()?.aiWorkspaceCancel?.({ caseId: current.caseId });
      if (alive.current && casesRef.current[key].caseId === current.caseId && response?.ok === false) {
        update(key, value => ({ ...value, error: response.error || tr('取消未完成，请稍后重试。') }));
      }
    } catch {
      if (alive.current && casesRef.current[key].caseId === current.caseId) update(key, value => ({ ...value, error: tr('取消未完成，请稍后重试。') }));
    } finally {
      // Acknowledgement can precede the worker releasing its case. Keep
      // submission locked until the interrupted collection has settled.
      const unlock = () => {
        if (alive.current && casesRef.current[key].caseId === current.caseId && casesRef.current[key].busy === 'cancelling')
          update(key, value => ({ ...value, busy:'' }));
      };
      if (pending) void Promise.resolve(pending).then(unlock,unlock);
      else unlock();
    }
  };
  const reset = () => {
    if (casesRef.current[mode].busy || reportLock.current) return;
    update(mode, current => current.busy ? current : {
      ...adoptWorkspaceDefaults(createWorkspaceCase(mode, current.deviceId, current.caseId), devices, activeDeviceId, applicationContext),
      revision: current.revision + 1, turns: current.turns,
      ...(mode === 'analysis' ? { basketRevision: current.basketRevision, basketItems: current.basketItems, basketItemIds: [] } : {}),
    });
  };
  const toggleBasketItem = id => update('analysis', current => current.basketItems.some(item => item.id === id)
    ? editWorkspaceCase(current, { basketItemIds: toggleWorkspaceSelection(selectedWorkspaceBasketItems(current).map(item => item.id), id) }) : current);
  const changeBasket = async id => {
    if (casesRef.current.analysis.busy || reportLock.current) return;
    basketRefreshTicket.current++; handoffTicket.current++;
    reportLock.current = true; setReportBusy('basket');
    try {
      const response = id ? await api().aiHandoffRemove({ id }) : await api().aiHandoffClear();
      if (!response?.ok) throw new Error(response?.error || tr('无法读取本地证据篮。'));
      if (!alive.current) return;
      update('analysis', current => appendWorkspaceBasket(current, response.basket));
      setPendingHandoff(current => current?.basketItem && !response.basket.items.some(item => item.id === current.id) ? null : current);
    } catch (error) { update('analysis', current => ({ ...current, error: error.message })); }
    finally { reportLock.current = false; if (alive.current) setReportBusy(''); }
  };
  const plan = () => run('plan', (value, stream) => api().aiWorkspacePlan({ ...stream, caseId: value.caseId, question: value.question, deviceId: value.deviceId, diagnostic: value.diagnostic }), (value, response) => ({
    ...value, plan: response.plan, checks: response.plan.checks, preview: null, result: null, planUsage: response.usage, usage: null, cached: false,
  }));
  const collectRequest = value => {
    const basketItemIds = mode === 'analysis' ? selectedWorkspaceBasketItems(value).map(item => item.id) : [];
    return { caseId: value.caseId, mode, deviceId: mode === 'diagnose' ? value.deviceId : '',
      checks: mode === 'diagnose' ? value.checks : [], sourceIds: mode === 'analysis' ? value.sourceIds : [], text: mode === 'analysis' ? value.text : '',
      question: value.question, ...(!value.contextRef || value.selectionChanged ? { selection: value.selection } : {}),
      ...(value.contextRef ? { contextRef: value.contextRef } : {}),
      ...(!value.contextRef && value.editBase?.reportView && { editRef: value.editBase.reportView.reportRef }),
      ...(mode === 'diagnose' ? { diagnostic: value.diagnostic } : {}), ...(value.handoffId ? { handoffId: value.handoffId } : {}),
      ...(value.handoffId && value.handoff?.materials && {
        materialIndexes:value.handoff.materials.flatMap((row,index)=>row.selected?[index]:[]),
        materialScope:value.handoff.scope || 'full',
      }),
      ...(basketItemIds.length && value.basketRevision !== null ? { basketRevision: value.basketRevision, basketItemIds } : {}),
    };
  };
  const acceptPreview = (value, response) => ({ ...value, preparing: false, preview: response.preview, result: null, usage: null, cached: false });
  const collect = () => run('collect', value => api().aiWorkspaceCollect(collectRequest(value)), (value, response) => {
    const request = collectRequest(value);
    const basketOnly = request.basketItemIds?.length && !request.sourceIds.length && !request.text.trim() && !request.contextRef && !request.handoffId;
    return { ...acceptPreview(value, response), frozenBasketRequest: basketOnly ? request : null,
      ...(value.editBase && { followUpPreview: response.preview.id }) };
  }, Boolean(casesRef.current[mode].editBase));
  const analyze = () => run('analyze', (value, stream) => api().aiWorkspaceAnalyze({ ...stream, caseId: value.caseId,
    previewId: value.preview.id, consent: true, ...(value.strategy && { strategy: value.strategy }) }), completeWorkspaceTurn);
  const prepareAndReview = async prepare => {
    const key = mode, current = casesRef.current[key], token = { caseId: current.caseId, revision: current.revision };
    const response = await prepare(token);
    // Preparing a preview never authorizes sending. The outbound dialog owns that decision.
    if (response?.preview && entitled && activeRef.current && modeRef.current === key
      && collectedPreviewCanReview(casesRef.current[key], token, response.preview.id)) return analyze();
  };
  const collectAndReview = () => prepareAndReview(async token=>{
    const comparing=casesRef.current[mode].strategy==='comparison';
    if(comparing&&!casesRef.current[mode].baseline)return;
    const response=await collect();
    if(!comparing)return response;
    if(response?.preview&&activeRef.current&&modeRef.current===mode&&
      collectedPreviewCanReview(casesRef.current[mode],token,response.preview.id)) return compare('',true);
  });
  const resumeAnalysis = id => prepareAndReview(() => run('resume', value =>
    api().aiWorkspaceResumeLoad({ id, caseId: value.caseId }), (value, response) => ({
      ...acceptPreview(value, response), question: response.preview.question, reportView: null, editBase: null,
      strategy: response.strategy, frozenBasketRequest: null, followUpPreview: null,
    })));
  const discardAnalysis = async id => {
    const response = await api().aiWorkspaceResumeDiscard({ id }).catch(() => null);
    if (!response?.ok) setReportError(response?.error || tr('分析断点不可用，请重新准备材料。'));
    await refreshCheckpoints();
  };
  // Keep the exchange visible during local preparation and the existing send
  // review. A follow-up uses the selected report, never a fresh device read.
  const followUp = (question, parent) => {
    const current = casesRef.current[mode];
    const text = question.trim();
    if (!text || text.length > 4000 || !entitled || current.busy || reportLock.current ||
        !parent || current.reportView !== parent || mode === 'task') return;
    return prepareAndReview(() => run('collect', value => api().aiWorkspaceCollect({
      caseId: value.caseId, mode: 'analysis', question: text, contextRef: parent.reportRef,
      deviceId: '', checks: [], sourceIds: [], text: '',
    }), (value, response) => ({
      ...acceptPreview(value, response), frozenBasketRequest: null, followUpPreview: response.preview.id
    }), true));
  };
  const retryOriginal = () => prepareAndReview(token => run('refresh', async value => {
    if (!value.preview || !api()?.aiWorkspaceRefreshPreview) return { ok: false, code: 'AI_MATERIAL_UNAVAILABLE' };
    const response = await api().aiWorkspaceRefreshPreview({ caseId: value.caseId, previewId: value.preview.id });
    const request = value.frozenBasketRequest;
    if (response?.code === 'AI_MATERIAL_UNAVAILABLE' && request && value.basketRevision === request.basketRevision
      && workspaceRequestCurrent(casesRef.current[mode], { ...token, operation: 'refresh' })) {
      return api().aiWorkspaceCollect(request);
    }
    return response;
  }, acceptPreview));
  const generate = () => run('generate', (value, stream) => api().aiWorkspaceGenerateTask({ ...stream, caseId: value.caseId, deviceId: value.deviceId, goal: value.question, requirements: value.requirements,
    ...(value.contextRef ? { contextRef: value.contextRef } : {}), ...(Number.isInteger(value.findingIndex) ? { findingIndex: value.findingIndex } : {}),
    ...(value.targetSelection.tokens.length ? { targetSelection: value.targetSelection } : {}), ...(value.handoffId ? { handoffId: value.handoffId } : {}),
  }), (value, response) => ({ ...value, preparing: false, draft: response.draft, draftEdits: editableTask(response.draft), usage: response.usage }));
  const save = editedDraft => run('save', value => api().aiWorkspaceSaveTask({ caseId: value.caseId, draftId: value.draft.id, editedDraft }), value => ({ ...value, draft: null, draftEdits: null }));
  const compare = (question, fresh=false, inChat=false) => run('compare', value => api().aiWorkspaceComparisonPreview({ caseId: value.caseId,
    beforeRef: workspaceReportRef(value.baseline), afterRef: (!fresh&&value.reportView?.reportRef) || { caseId: value.caseId, previewId: value.preview?.id },
    ...(inChat&&{continueConversation:true,question:question.trim()}),
  }), (value, response) => ({ ...acceptPreview(value, response),frozenBasketRequest:null,strategy:'full',
    ...(inChat&&{followUpPreview:response.preview.id}) }),inChat);
  const compareAndReview=question=>prepareAndReview(()=>compare(question,false,true));
  const selectTurn = (id, searchHit) => update(mode, current => {
    const report = current.turns.find(turn => turn.id === id);
    return report && !current.busy ? { ...current, preparing: false, reportView: { report, reportRef: { caseId: current.caseId, turnId: id }, ...historyPoint(report,searchHit) } } : current;
  });
  const useContext = (kind, findingIndex = null) => {
    const view = casesRef.current[mode].reportView;
    const target = kind === 'task' ? 'task' : 'analysis';
    if (!view || casesRef.current[target].busy) return;
    update(target, current => prepareWorkspaceContext(current, view, kind, findingIndex));
    setMode(target);
    showToast?.(tr('已带入上下文，请补充目标后手动继续；尚未调用 AI。'));
  };
  const prepareVerification = index => {
    if (reportLock.current || Object.values(casesRef.current).some(value => value.busy)) return;
    const view = casesRef.current[mode].reportView;
    const prepared = prepareWorkspaceVerification(casesRef.current.diagnose, view, view?.report.result.verificationChecks?.[index], sources.checks);
    if (prepared.reason) {
      setReportError(prepared.reason === 'package' ? tr('专项检查需要明确选择应用包名。') : tr('无法准备此验证，请重新选择有效的检查建议。')); return;
    }
    setReportError(''); update('diagnose', () => prepared.state); setMode('diagnose');
    showToast?.(tr('验证检查已准备，请核对后采集；尚未读取设备或发送 AI。'));
  };
  const verificationTarget = (index, selected = cases) => {
    const view = selected[mode].reportView;
    const card = view?.report.result?.verificationChecks?.[index];
    if (!card || !view.report.preview?.targetFingerprint) return null;
    const { state: next, reason } = prepareWorkspaceVerification(selected.diagnose, view, card, sources.checks);
    if (reason || !next?.deviceId || !workspaceDeviceOnline(devices, next.deviceId)) return null;
    return { deviceId: next.deviceId, checks: next.checks, diagnostic: next.diagnostic, card, view };
  };
  const supplement = index => {
    const target = verificationTarget(index, casesRef.current);
    if (!target || reportLock.current || Object.values(casesRef.current).some(value => value.busy)) return;
    const { deviceId, checks, diagnostic, card, view } = target;
    const question = tr('结合刚补充的只读检查，验证：{0}。预期现象：{1}。请区分新增事实与尚未证实的推测。', {
      0: card.title, 1: card.expectedObservation,
    });
    return prepareAndReview(() => run('collect', value => api().aiWorkspaceCollect({
      caseId: value.caseId, mode: 'diagnose', contextRef: view.reportRef, deviceId, diagnostic, checks,
      question, sourceIds: [], text: '',
    }), (value, response) => ({
      ...acceptPreview(value, response), frozenBasketRequest: null, followUpPreview: response.preview.id,
    }), true));
  };
  const reportAction = async (operation, action) => {
    if (reportLock.current || Object.values(casesRef.current).some(value => value.busy)) return;
    reportLock.current = true; setReportBusy(operation); setReportError('');
    try { await action(); }
    catch (error) { if (alive.current) setReportError(error.message || tr('报告操作未完成，请重试。')); }
    finally { reportLock.current = false; if (alive.current) setReportBusy(''); }
  };
  const checked = response => {
    if (!response?.ok) throw new Error(response?.error || tr('报告操作未完成，请重试。'));
    return response;
  };
  function historyPoint(report,searchHit) {
    if (!searchHit) return {};
    const turnId=searchHit.turnId;
    if (turnId!==(report.turnId||report.id)&&!report.conversation?.some(turn=>turn.id===turnId)) return {};
    return {focusTurn:turnId,searchHit,focusRequest:crypto.randomUUID(),reading:{current:{turnId,offset:10,top:0}}};
  }
  const loadHistory = (id, searchHit) => {
    const key = mode === 'task' ? 'analysis' : mode;
    const token = { caseId: casesRef.current[key].caseId, revision: casesRef.current[key].revision };
    return reportAction('load', async () => {
      const response = checked(await api().aiWorkspaceHistoryLoad({ id }));
      if (alive.current && casesRef.current[key].caseId === token.caseId && casesRef.current[key].revision === token.revision && !casesRef.current[key].busy) {
        const point=historyPoint(response.report,searchHit);
        update(key, current => ({ ...current, preparing: false, editBase: null, reportView: { report: response.report, reportRef: { historyId: id }, ...point } }));
        setMode(key);
      }
    });
  };
  const saveReport = name => {
    const ref = casesRef.current[mode].reportView?.reportRef;
    if (!ref?.turnId && !(ref?.historyId && casesRef.current[mode].reportView.report.recent)) return;
    return reportAction('save', async () => {
      checked(await api().aiWorkspaceHistorySave({ ...ref, name })); await refreshHistory();
      showToast?.(tr('脱敏报告已保存到本地历史。'));
    });
  };
  const deleteHistory = id => reportAction('delete', async () => {
    const item = recent.find(row => row.id === id);
    const response = checked(await api().aiWorkspaceHistoryDelete({ id }));
    if (!response.cancelled) {
      historyRevision.current++;
      setRecent(items => items.filter(item => item.id !== id));
      for (const key of AI_WORKSPACE_MODES) update(key, value => {
        const removed = value.turns.filter(turn => item && (turn.id === item.turnId
          || (item.conversationId && turn.conversationId === item.conversationId)));
        const matches = ref => ref?.historyId === id || removed.some(turn => turn.id === ref?.turnId);
        const previewRemoved = removed.some(turn => turn.preview.id === value.preview?.id);
        return { ...value,
          ...(removed.length && { turns: value.turns.filter(turn => !removed.includes(turn)) }),
          ...(previewRemoved && { preview: null, result: null, usage: null, cached: false }),
          ...(matches(value.reportView?.reportRef) && { reportView: null, editBase: null, preparing: true }),
          ...(matches(value.contextRef) && { contextRef: null, context: null, findingIndex: null }),
          ...(value.baseline === `history:${id}` && { baseline: '' }),
        };
      });
      await refreshHistory();
    }
  });
  const exportReport = (copy = false) => {
    const reportRef = casesRef.current[mode].reportView?.reportRef;
    if (!reportRef) return;
    return reportAction(copy ? 'copy' : 'export', async () => {
      if (copy) {
        const response = checked(await api().aiWorkspaceReportText({ reportRef }));
        await navigator.clipboard.writeText(response.text); showToast?.(tr('已复制脱敏报告。'));
      } else {
        const response = checked(await api().aiWorkspaceHistoryExport({ reportRef }));
        if (!response.cancelled) showToast?.(tr('脱敏报告已导出。'));
      }
    });
  };
  const searchCasebook = filters => reportAction('casebook', async () => {
    const response = checked(await api().aiWorkspaceCasebookList(filters)); if (alive.current) setCasebook(response.items || []);
  });
  const similarCases = () => {
    const reportRef = casesRef.current[mode].reportView?.reportRef; if (!reportRef) return;
    return reportAction('casebook', async () => { const response = checked(await api().aiWorkspaceCasebookSimilar({ reportRef, limit: 5 })); if (alive.current) setCasebook(response.items || []); });
  };
  const transferCase = id => reportAction('casebook', async () => {
    const result = checked(await (id ? api().aiWorkspaceKnowledgeExport({ id }) : api().aiWorkspaceKnowledgeImport()));
    if (result.cancelled) return;
    if (!id) await refreshHistory();
    showToast?.(id ? tr('已导出团队案例，不含原始材料。') : tr('已导入为待验证案例，人工确认后才可关联分析。'));
  });
  const compareCase = id => {
    const view = casesRef.current[mode].reportView;
    if (!view || reportLock.current || Object.values(casesRef.current).some(value => value.busy)) return;
    const question = tr('将本次证据与已验证案例对照，区分事实、历史经验与推测，列出差异和验证步骤。');
    return prepareAndReview(() => run('collect', value => api().aiWorkspaceCollect({
      caseId: value.caseId, mode: 'analysis', contextRef: view.reportRef, referenceCaseId: id,
      question, deviceId: '', checks: [], sourceIds: [], text: '',
    }), (value, response) => ({
      ...acceptPreview(value, response), frozenBasketRequest: null, followUpPreview: response.preview.id,
    }), true));
  };
  const loadCase = id => {
    const key = mode, revision = casesRef.current[key].revision;
    return reportAction('casebook', async () => {
      const response = checked(await api().aiWorkspaceCasebookLoad({ id }));
      if (alive.current) update(key, current => current.revision === revision && !current.busy ? { ...current, preparing: false, reportView: { report: response.report, reportRef: { casebookId: id } } } : current);
    });
  };
  const saveCase = (name, review) => {
    const view = casesRef.current[mode].reportView; if (!view) return;
    return reportAction('casebook', async () => {
      if (view.reportRef.casebookId) {
        checked(await api().aiWorkspaceCasebookUpdate({ id: view.reportRef.casebookId, revision: view.report.revision, review }));
        const response = checked(await api().aiWorkspaceCasebookLoad({ id: view.reportRef.casebookId }));
        update(mode, current => ({ ...current, reportView: { report: response.report, reportRef: view.reportRef } }));
      } else checked(await api().aiWorkspaceCasebookSave({ reportRef: view.reportRef, name, review }));
      await refreshHistory(); showToast?.(tr('案例已保存；验证状态由你确认，不会自动调用 AI。'));
    });
  };
  const deleteCase = id => reportAction('casebook', async () => {
    const response = checked(await api().aiWorkspaceCasebookDelete({ id }));
    if (!response.cancelled) {
      await refreshHistory();
      for (const key of AI_WORKSPACE_MODES) update(key, value => ({ ...value,
        ...(value.reportView?.reportRef.casebookId === id ? { reportView: null } : {}),
        ...(value.contextRef?.casebookId === id ? { contextRef: null, context: null, findingIndex: null } : {}),
        ...(value.baseline === `casebook:${id}` ? { baseline: '' } : {}),
      }));
    }
  });
  const materialBudget = materialBudgets[mode];
  const currentBudget = materialBudget?.caseId === cases[mode].caseId && materialBudget.revision === cases[mode].revision && materialBudget.previewId === cases[mode].preview?.id ? materialBudget : null;
  const basket = mode === 'analysis' ? selectedWorkspaceBasketItems(cases[mode]) : [];
  const trace = basket.find(perfettoSource);
  const traceBudget = currentBudget?.local?.perfetto || perfettoBudget(trace?.perfetto);
  const traceConflict = Boolean(trace && (basket.length > 1 || cases[mode].sourceIds.length || cases[mode].text.trim() || cases[mode].contextRef));
  return { mode, setMode, cases, current: cases[mode], materialBudget: currentBudget, sources, entitled, memberEntitled, loading, sourceError, refresh, edit, editReport, cancelEdit, cancel, reset, plan, collect, collectAndReview, retryOriginal, analyze, generate, save,
    draftPersistenceError, draftNotice, retryDraftPersistence, dismissDraftNotice: () => setDraftNotice(false),
    openSavedTask: () => { const task = casesRef.current[mode].savedTask; if (task?.id) onOpenTasks?.(task.id); },
    editDraft: draftEdits => update('task', value => value.busy || !value.draft ? value : { ...value, draftEdits }),
    checkpoints, resumeAnalysis, discardAnalysis, verificationTarget, supplement, setStrategy: strategy => update(mode, value => value.busy ? value : { ...value, strategy }),
    history, recent, reportBusy, reportError, selectTurn, loadHistory, saveReport, deleteHistory, exportReport, useContext, followUp, compare, compareAndReview, prepareVerification, traceBudget, traceConflict,
    pendingPreview: Boolean(cases[mode].preview && !cases[mode].result && !cases[mode].editBase && workspacePreviewFresh(cases[mode].preview)
      && !cases[mode].turns.some(turn => turn.preview.id === cases[mode].preview.id)),
    casebook, searchCasebook, similarCases, loadCase, saveCase, deleteCase, transferCase, compareCase, pendingHandoff,
    acceptPendingHandoff: () => pendingHandoff && acceptHandoff(pendingHandoff, true).catch(error => setSourceError(error.message)),
    pendingBasket, refreshBasket: () => refreshBasket().catch(error => setSourceError(error.message)), toggleBasketItem, removeBasketItem: changeBasket, clearBasket: () => changeBasket(),
    pendingReport, acceptPendingReport: () => pendingReport && openRequestedReport(pendingReport), openRequestedReport,
    setBaseline: baseline => update(mode, value => ({ ...value, baseline })),
    showPreview: () => update(mode, value => ({ ...value, reportView: null })),
  };
}
