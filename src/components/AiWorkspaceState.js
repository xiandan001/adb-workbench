import { validAiSelectionDeviceId } from '../shared/aiSelectionDraft.js';
import { batchedSource } from '../shared/aiMaterialBudget.js';

export const AI_WORKSPACE_MODES = ['diagnose', 'analysis', 'task'];
export const AI_WORKSPACE_TURN_LIMIT = 6;
export const workspaceSelection = () => ({ keywords: '', from: '', to: '', contextLines: 3 });
export const workspaceRequirements = () => ({ application: '', preconditions: '', target: '', expectedResult: '' });
export const workspaceCaseReview = () => ({ status: 'unverified', rootCause: '', solution: '', verification: '', packageName: '', version: '', tags: [] });

export function createWorkspaceCase(mode, deviceId, caseId) {
  return { mode, caseId, revision: 0, pristine: true, preparing: true, question: '', deviceId: deviceId || '', checks: mode === 'diagnose' ? ['device_info', 'logcat_snapshot'] : [], sourceIds: [], text: '',
    plan: null, planUsage: null, preview: null, result: null, draft: null, draftEdits: null, savedTask: null, usage: null, cached: false, error: '', errorCode: '', busy: '',
    selection: workspaceSelection(), selectionChanged: false, requirements: workspaceRequirements(), turns: [], reportView: null,
    contextRef: null, context: null, findingIndex: null, baseline: '', diagnostic: { packageName: '', symptom: '' },
    handoffId: '', handoff: null, basketRevision: null, basketItems: [], basketItemIds: [], frozenBasketRequest: null, targetSelection: { tokens: [] }, targets: [] };
}

export function selectedWorkspaceBasketItems(current) {
  const items = current.basketItems || [];
  return Array.isArray(current.basketItemIds) ? items.filter(item => current.basketItemIds.includes(item.id)) : items;
}

export function appendWorkspaceBasket(current, basket, metadata) {
  if (current.busy || current.basketRevision !== null && basket.revision <= current.basketRevision) return current;
  const availableIds = new Set(basket.items.map(item => item.id));
  const invalidatePreview = current.preview?.basketRevision !== undefined;
  return { ...current, basketRevision: basket.revision, basketItems: basket.items,
    basketItemIds: Array.isArray(current.basketItemIds) ? current.basketItemIds.filter(id => availableIds.has(id)) : null,
    question: current.question.trim() ? current.question : metadata?.question || metadata?.title || '',
    ...(invalidatePreview || !current.preview ? { pristine: false, preparing: true, revision: current.revision + 1, preview: null, frozenBasketRequest: null, cached: false, error: '', errorCode: '' } : {}) };
}

export function completeWorkspaceTurn(current, response) {
  if (!response.turn?.id) return { ...current, preparing: false, result: response.result, usage: response.usage, cached: response.cached === true };
  let turn = response.turn;
  const parent = current.reportView?.report;
  if (parent && current.followUpPreview && current.followUpPreview === current.preview?.id && parent.id !== turn.id && !turn.conversation) {
    // Older hosts return only the last turn. Never truncate the transcript to the session cache size.
    const prior = { id: parent.turnId || parent.id, question: parent.preview?.question, summary: parent.result?.summary,
      createdAt: parent.createdAt, nextSteps: parent.result?.nextSteps, result: parent.result, usage: parent.usage };
    turn = { ...turn, conversationId: parent.conversationId || prior.id, conversation: [...(parent.conversation || []), prior] };
  }
  const turns = [turn, ...current.turns.filter(item => item.id !== turn.id)].slice(0, AI_WORKSPACE_TURN_LIMIT);
  return { ...current, turns, followUpPreview: null, editBase: null, preparing: false, result: response.result, usage: response.usage, cached: response.cached === true,
    reportView: { report: turn, reportRef: { caseId: current.caseId, turnId: turn.id }, cached: response.cached === true,
      ...(current.liveOutput?.reading?.current && { reading: current.liveOutput.reading }) } };
}

export function prepareWorkspaceContext(current, reportView, kind, findingIndex = null) {
  const { report, reportRef } = reportView;
  const finding = Number.isInteger(findingIndex) ? report.result?.findings?.[findingIndex] : null;
  return editWorkspaceCase(current, { question: '', sourceIds: [], checks: [], text: '', selection: workspaceSelection(), selectionChanged: false,
    contextRef: { ...reportRef }, context: { question: report.preview?.question || '', summary: report.result?.summary || '', ...(finding ? { finding } : {}),
      ...(kind === 'task' && report.preview?.deviceId ? { deviceId: report.preview.deviceId } : {}),
      ...(report.review ? { caseReview: report.review, caseName: report.name } : {}) },
    findingIndex: finding ? findingIndex : null, requirements: workspaceRequirements(),
    handoffId: '', handoff: null, basketItemIds: [], targetSelection: { tokens: [] }, targets: [],
    reportView: kind === 'task' ? null : reportView });
}

export function prepareWorkspaceHandoff(current, metadata) {
  const targets = metadata.taskTargets || [];
  const deviceId = [metadata.deviceId, targets[0]?.deviceId, current.deviceId].find(id => id && validAiSelectionDeviceId(id)) || '';
  const prepared = editWorkspaceCase(current, { question: metadata.question || metadata.title || '', deviceId, contextRef: null, context: null, sourceIds: [], text: '',
    preview: null, reportView: null, handoffId: metadata.id || metadata.handoffId, handoff: metadata, basketItemIds: [],
    selection: workspaceSelection(), selectionChanged: false,
    targetSelection: { tokens: targets.map(target => target.token) }, targets, findingIndex: null });
  return current.busy ? current : { ...prepared, targetSelection: { tokens: targets.map(target => target.token) }, targets };
}

// A recent row represents the whole thread, including its earlier in-memory
// answers. Never group independent conversations by question or timestamp.
export function sessionConversations(cases, recent) {
  const seen = new Set(recent.map(row => row.conversationId || row.turnId));
  return cases.flatMap(current => current.turns.flatMap(turn => {
    const key = turn.conversationId || turn.id;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ turn, caseId: current.caseId, title: turn.conversation?.[0]?.question || turn.preview?.question }];
  }));
}

export function workspaceReportKey(reportRef) {
  return reportRef?.casebookId ? `casebook:${reportRef.casebookId}` : reportRef?.historyId ? `history:${reportRef.historyId}` : reportRef?.turnId ? `turn:${reportRef.caseId}:${reportRef.turnId}` : '';
}

export function workspaceReportRef(key) {
  if (typeof key !== 'string') return null;
  const parts = key.split(':');
  if (parts[0] === 'history' && parts.length === 2 && parts[1]) return { historyId: parts[1] };
  if (parts[0] === 'casebook' && parts.length === 2 && parts[1]) return { casebookId: parts[1] };
  if (parts[0] === 'turn' && parts.length === 3 && parts[1] && parts[2]) return { caseId: parts[1], turnId: parts[2] };
  return null;
}

// A batched entry holds an index, not the evidence lines. Only trust the
// line count on a bound snapshot, never on text pasted into the workspace.
export function workspaceMaterialInfo(entry) {
  if (!batchedSource(entry) || typeof entry.text !== 'string' || !entry.text.startsWith('[L1] ')) return null;
  const end = entry.text.indexOf('\n');
  if (end < 0 || end > 1024) return null;
  try {
    const meta = JSON.parse(entry.text.slice(5, end));
    if (meta?.scope !== 'workspace-batches' || ![meta.lines, meta.parts, meta.bytes].every(n => Number.isSafeInteger(n) && n > 0)
      || meta.lines > meta.bytes || meta.parts > meta.bytes || !/^[0-9a-f]{64}$/.test(meta.sha256)) return null;
    return { binding: entry.provenance.binding, parts: meta.parts, lines: meta.lines, bytes: meta.bytes };
  } catch { return null; }
}

export function workspaceCitation(preview, citation) {
  const entry = preview?.entries?.find(item => item.id === citation?.evidenceId);
  const count = entry?.provenance?.origin === 'workspace-batches' ? workspaceMaterialInfo(entry)?.lines ?? 0
    : entry?.text ? entry.text.split('\n').length : 0;
  if (!entry || !Number.isInteger(citation.startLine) || !Number.isInteger(citation.endLine)
    || citation.startLine < 1 || citation.endLine < citation.startLine || citation.endLine > count) return null;
  return { evidenceId: entry.id, startLine: citation.startLine, endLine: citation.endLine };
}

export function workspaceLinePage(total, requested, size = 80) {
  const count = Math.max(1, Math.ceil(total / size));
  const page = Math.max(0, Math.min(count - 1, Number.isInteger(requested) ? requested : 0));
  return { page, count, start: page * size, end: Math.min(total, (page + 1) * size) };
}

export function editWorkspaceCase(current, changes) {
  if (current.busy) return current;
  const changedDevice = Object.hasOwn(changes, 'deviceId') && changes.deviceId !== current.deviceId;
  const clearInheritedApp = changedDevice && !Object.hasOwn(changes, 'requirements') && current.diagnostic.packageName
    && current.requirements.application === current.diagnostic.packageName;
  return { ...current, ...changes, pristine: false, preparing: true, ...(changedDevice ? { diagnostic: { packageName: '', symptom: '' }, targets: [], targetSelection: { tokens: [] } } : {}),
    ...(clearInheritedApp ? { requirements: { ...current.requirements, application: '' } } : {}), revision: current.revision + 1, preview: null, result: null, draft: null, draftEdits: null, savedTask: null, usage: null,
    cached: false, error: '', errorCode: '', frozenBasketRequest: null, ...(Object.hasOwn(changes, 'selection') ? { selectionChanged: changes.selectionChanged ?? true } : {}),
    ...(Object.hasOwn(changes, 'question') || Object.hasOwn(changes, 'deviceId') ? { plan: null, planUsage: null } : {}) };
}

export function workspaceRequestCurrent(current, token) {
  return Boolean(current && token && current.caseId === token.caseId && current.revision === token.revision && current.busy === token.operation);
}

export function toggleWorkspaceSelection(values, value) {
  return values.includes(value) ? values.filter(item => item !== value) : [...values, value];
}

export function workspaceDeviceOnline(devices, id) {
  return Boolean(id && devices.some(device => device.id === id && device.status === 'device'));
}

export function workspacePreviewFresh(preview, now = Date.now()) {
  const expiresAt = typeof preview?.expiresAt === 'string' ? Date.parse(preview.expiresAt) : preview?.expiresAt;
  return Boolean(preview?.id && Number.isFinite(expiresAt) && expiresAt > now);
}
