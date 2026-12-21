const { randomUUID, createHash } = require('node:crypto');
const { tr, getLocale, withLocale } = require('./localization.cjs');
const { canUseMembershipFeature } = require('./membership-entitlements.cjs');
const { sanitize, checks } = require('./ai-workspace-evidence.cjs');
const { normalizeSelection } = require('./ai-workspace-selection.cjs');
const { APP_CHECKS, normalizeDiagnostic, diagnosticPresets } = require('./ai-workspace-diagnostics.cjs');
const { computeWorkspaceJob } = require('./ai-workspace-compute.cjs');
const { parsePlan, parseTask, promptForPlatform } = require('./ai-workspace-schema.cjs');
const { isHarmonyDevice, devicePlatform } = require('./device-platform.cjs');
const { UUID, conversationMessage } = require('./ai-workspace-history.cjs');
const { createWorkspaceStream } = require('./ai-workspace-stream.cjs');
const { requirements, validateInteractions } = require('./ai-workspace-task.cjs');
const limits = require('./ai-workspace-limits.cjs');
const { residentBudget } = require('./ai-context-budget.cjs');
const { PLAN_REQUESTS, REDUCE_LEVELS, validatePlannedCitations } = require('./ai-workspace-request-plan.cjs');
const { perfettoPlan, inferPerfetto, BATCH } = require('./ai-perfetto-batches.cjs');
const { materialPlan, materialInfo, inferMaterials, materialPart, refilterMaterial } = require('./ai-material-batches.cjs');
const { discardMaterial } = require('./ai-material-freeze.cjs');

const { createContinuation, bindingOf, invalid: invalidContinuation } = require('./ai-analysis-continuation.cjs');

const { sampleAnalysis, analysisEstimate } = require('./ai-analysis-scope.cjs');

const TTL = 15 * 60 * 1000;
const RECOVERY_TTL = 15 * 60 * 1000;
let activeAi = 0;
const fail = (code, message) => Object.assign(new Error(message), { code, safe: true });
const clone = value => structuredClone(value);
const deviceKey = value => createHash('sha256').update(`device:${value}`).digest('hex').slice(0, 24);
const materialUnavailable = () => fail('AI_MATERIAL_UNAVAILABLE', tr('本次材料已不在可恢复范围内，请重新选择材料或采集。'));
function selectedBasketIds(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 8 || value.some(id => typeof id !== 'string' || !UUID.test(id))
    || new Set(value).size !== value.length) throw fail('AI_BASKET_SELECTION', tr('证据材料选择无效，请重新选择并核对证据篮。'));
  return [...value];
}
function shortText(value, max = 4000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw fail('AI_INPUT', tr('请输入问题或目标，最多 4000 字。'));
  return sanitize(value.trim());
}
function targetKey(entries, deviceId) {
  const keys = entries.map(entry => entry.targetKey).filter(Boolean);
  if (deviceId && entries.every(entry => entry.targetKey === deviceKey(deviceId))) return deviceKey(deviceId);
  return keys.length === entries.length && new Set(keys).size === 1 ? keys[0] : null;
}
function createAiWorkspaceService({ client, batchClient, withAnalysis = ({ onApproved }, run) => { onApproved(); return run(); }, evidence, membership, saveTask, confirmSave, history, recent, casebook,
  processor = computeWorkspaceJob, resolveHandoff, resolveBasket, resolveTaskTargets, linkedSources, activity, getExternalModelSelection = () => null,
  onMaterialBudget = () => {}, onStream, onProgress, reviews, checkpoints, checkpointModel, chooseBrief, teamChannel,
  confirmDelete = async () => false, exportReport = async () => ({ cancelled: true }), now = Date.now }) {
  const cases = new Map(), resuming = new Set();
  const lifetime = new AbortController();
  const process = (command, args, signal) => processor(command, args, { signal: signal || lifetime.signal, locale: getLocale() });
  let disposed = false;
  const retained = new Map();
  const materialFiles = new Map(), openedReports = new Map();
  function rememberReport(report) {
    for (const entry of report.preview.entries) if (materialInfo(entry)) {
      const key = entry.provenance.binding;
      materialFiles.delete(key);
      openedReports.set(key, entry);
    }
    return report;
  }
  function rememberDraft(entry) {
    if (materialInfo(entry)) materialFiles.set(entry.provenance.binding, entry);
    return entry;
  }
  async function historyStore(id) {
    if (recent) {
      try {
        if ((await recent.list({}, { signal: lifetime.signal })).some(item => item.id === id)) return recent;
      } catch (error) {
        assertLive();
        if (!history) throw error;
      }
    }
    if (!history) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
    return history;
  }
  // Files backing a large analysis can also belong to an open conversation,
  // a named report or a case. Only reclaim unreferenced workspace snapshots.
  async function releaseRetired(bindings) {
    if (!bindings?.length) return;
    const stores = [recent, history, casebook, checkpoints].filter(Boolean);
    if (stores.some(store => !store.retainedBindings)) return;
    const references = await Promise.all(stores.map(store => store.retainedBindings()));
    if (references.some(items => !items)) return;
    const held = new Set(references.flat());
    for (const binding of bindings) {
      if (held.has(binding)) continue;
      const entry = openedReports.get(binding) || { provenance: { origin: 'workspace-batches', binding } };
      openedReports.delete(binding);
      materialFiles.set(binding, entry);
    }
    releaseUnused();
  }
  function releaseUnused() {
    const live = new Set([...cases.values()].flatMap(state => [state.preview, ...state.turns.map(turn => turn.preview)]).filter(Boolean));
    for (const [preview, release] of retained) if (!live.has(preview)) { release(); retained.delete(preview); }
    if (!materialFiles.size || [...cases.values()].some(state=>state.operation)) return;
    const used = new Set([...live].flatMap(preview=>preview.entries.map(entry=>entry.provenance?.binding)));
    for (const [key,entry] of materialFiles) if (!used.has(key)) {
      materialFiles.delete(key);
      void discardMaterial(entry).catch(()=>{});
    }
  }
  const assertLive = () => { if (disposed) throw fail('CANCELLED', tr('操作已取消')); };
  function getCase(id, existingOnly = false) {
    assertLive();
    if (!UUID.test(id || '')) throw fail('AI_CASE', tr('分析会话无效，请重新打开 AI 工作区。'));
    for (const [key, value] of cases) if (!value.operation && now() - value.touched > TTL
      && !(value.preview && now() < value.previewRecoveryUntil)) cases.delete(key);
    releaseUnused();
    if (!cases.has(id)) {
      if (existingOnly) throw materialUnavailable();
      if (cases.size >= 12) throw fail('AI_CASE_LIMIT', tr('分析会话过多，请关闭不用的分析后重试。'));
      cases.set(id, { touched: now(), turns: [] });
    }
    const state = cases.get(id); state.touched = now(); return state;
  }
  async function resolveReport(ref, allowPreview = false) {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
    if (Object.keys(ref).length === 1 && UUID.test(ref.historyId || '')) {
      const store = await historyStore(ref.historyId);
      return store.load(ref.historyId, { signal: lifetime.signal });
    }
    if (Object.keys(ref).length === 1 && UUID.test(ref.casebookId || '') && casebook) return casebook.load(ref.casebookId, { signal: lifetime.signal });
    const state = cases.get(ref.caseId);
    if (!UUID.test(ref.caseId || '') || !state || now() - state.touched > TTL || Object.keys(ref).length !== 2) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
    if (allowPreview && ref.previewId === state.preview?.id && now() < Date.parse(state.preview.expiresAt)) {
      return { id: ref.previewId, preview: state.preview, name: state.preview.question, kind: 'analysis' };
    }
    const turn = state.turns.find(turn => turn.id === ref.turnId);
    if (!turn) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
    return turn;
  }
  async function entitled() {
    const status = await membership();
    if (!canUseMembershipFeature(status, 'ai-workspace')) throw fail('AI_MEMBERSHIP', tr('此功能使用现有会员权益，请先在会员中心激活。'));
  }
  async function selectedModel({ forDisplay = false } = {}) {
    const choice = await getExternalModelSelection();
    if (choice?.unavailable) {
      if (forDisplay) return { unavailable: true };
      throw fail('AI_TOOLS_APP_MODEL_UNAVAILABLE', tr('应用内模型不可用，请在模型供应商中重新选择，或恢复内置模型'));
    }
    if (!choice || !['api', 'chatgpt'].includes(choice.source)
      || typeof choice.providerId !== 'string' || !choice.providerId || typeof choice.model !== 'string' || !choice.model) return null;
    return { source: choice.source, providerId: choice.providerId, model: choice.model,
      ...(choice.revision && { revision: choice.revision }), ...(choice.label && { label: choice.label }) };
  }
  const modelKey = choice => choice ? JSON.stringify([choice.source, choice.providerId, choice.model, choice.revision]) : null;
  async function verifyModel(expected, assertCurrent) {
    const actual = await selectedModel();
    assertCurrent();
    if (modelKey(actual) !== modelKey(expected)) throw fail('AI_SEND_CHANGED', tr('AI 请求已发生变化，请重新核对后发送。'));
  }
  async function operate(args, action, { existingOnly = false, stage, operation } = {}) {
    const state = getCase(args.caseId, existingOnly);
    if (state.operation) throw fail('AI_BUSY', tr('当前会话仍在处理中，请等待或取消。'));
    const controller = new AbortController(); state.operation = controller;
    let activityId, stream;
    const assertCurrent = () => {
      assertLive();
      if (controller.signal.aborted || cases.get(args.caseId) !== state) throw fail('CANCELLED', tr('操作已取消'));
    };
    try {
      activityId = activity?.begin({ id: randomUUID(), kind: 'ai', title: tr('AI 工作区'), deviceId: args.deviceId || '',
        stage: stage || (args.goal ? tr('正在生成测试任务草案…') : args.draftId ? tr('正在确认并保存任务…') : args.previewId ? tr('正在进行 AI 分析…') : tr('正在本机采集并脱敏…')),
        target: { page: 'ai-workspace', id: args.caseId }, cancel: () => controller.abort() });
      if (operation && onStream && typeof args.streamId === 'string' && UUID.test(args.streamId)) {
        const { caseId, streamId } = args;
        stream = createWorkspaceStream(operation, controller.signal, (text, details) =>
          onStream({ caseId, streamId, operation, text, ...(details && { details }) }));
      }
      const result = await action(state, controller.signal, assertCurrent, stream?.onDelta, activityId);
      if (activityId) activity.finish(activityId, { status: result?.cancelled ? 'cancelled' : 'completed',
        ...(result?.preview && { transient: true }),
        ...(result?.turn?.id && { turnId: result.turn.id }) });
      return result;
    }
    catch (error) { if (activityId) activity.finish(activityId, { status: error.code === 'CANCELLED' || controller.signal.aborted ? 'cancelled' : 'failed', detail: error.safe ? error.message : tr('AI 本机后台操作未完成，请重试。') }); throw error; }
    finally {
      if (state.activeCheckpoint) {
        resuming.delete(state.activeCheckpoint);
        state.activeCheckpoint = null;
      }
      stream?.dispose(); if (state.operation === controller) state.operation = null; state.touched = now(); releaseUnused();
    }
  }
  async function infer(prompt, payload, signal, assertCurrent, onDelta, prepared, selected) {
    const externalModel = selected === undefined ? await selectedModel() : selected;
    if (selected === undefined && !externalModel) await entitled();
    assertCurrent();
    if (activeAi >= 2) throw fail('AI_CONCURRENCY', tr('已有两个 AI 请求正在运行，请稍后重试。'));
    const request = prepared || await process('request', { prompt, payload, locale: getLocale() }, signal);
    assertCurrent();
    if (activeAi >= 2) throw fail('AI_CONCURRENCY', tr('已有两个 AI 请求正在运行，请稍后重试。'));
    activeAi++;
    try {
      const result = await client({ systemPrompt: prompt, userContent: request.content, signal, maxTokens: 3000, externalModel, ...(prepared?.estimate && { estimate: prepared.estimate }), ...(onDelta && { onDelta }) });
      assertCurrent();
      if (!result.ok) throw fail(result.code === 'cancelled' ? 'CANCELLED' : result.code || 'AI_REQUEST', result.error || tr('AI 请求未完成，请稍后手动重试。'));
      if (selected === undefined) await verifyModel(externalModel, assertCurrent);
      return result;
    } finally { activeAi--; }
  }
  function installPreview(state, frozen, recoveryUntil) {
    releaseUnused();
    const spool=perfettoPlan(frozen.preview.entries), batched=materialPlan(frozen.preview.entries);
    const preview = frozen.preview, release = residentBudget.reserve(frozen.bytes);
    retained.set(preview, release);
    state.preview = preview; state.cache = null; state.repeatTurn = null; state.previewRecoveryUntil = recoveryUntil;
    return { preview, materialBudget: { localBytes: frozen.bytes, limitBytes: limits.evidenceBytes, complete: true,
      ...(spool&&{perfetto:{bytes:spool.bytes,parts:spool.parts,total:spool.total}}), ...(batched&&{batched}) } };
  }
  async function freezePreview(state, value, signal, parent) {
    const expiresAt = now() + TTL;
    const frozen = await process('freeze-preview', { value: { ...value, id: randomUUID(), expiresAt: new Date(expiresAt).toISOString() } }, signal);
    assertLive();
    if (signal?.aborted) throw fail('CANCELLED', tr('操作已取消'));
    const installed = installPreview(state, frozen, expiresAt + RECOVERY_TTL);
    state.resumeId = null;
    // Retain display context only, never a previous consent or a second copy
    // of the parent evidence. Do not include these messages in the wire body.
    state.conversationId = parent ? parent.conversationId || parent.turnId || parent.id : undefined;
    state.conversation = parent ? [...(parent.conversation || []), conversationMessage(parent)] : undefined;
    return installed;
  }
  async function selectedBasket(revision, itemIds, signal) {
    if (!resolveBasket || !Number.isSafeInteger(revision) || revision < 0) throw fail('AI_BASKET_SELECTION', tr('证据材料选择无效，请重新选择并核对证据篮。'));
    const basket = await resolveBasket(revision, { ...(itemIds === undefined ? {} : { itemIds }), signal });
    if (!basket || basket.revision !== revision) throw fail('AI_BASKET_CHANGED', tr('证据篮已变化，请重新采集并核对预览。'));
    if (itemIds !== undefined && (!Array.isArray(basket.items) || basket.items.length !== itemIds.length
      || basket.items.some(item => !itemIds.includes(item.id)) || new Set(basket.items.map(item => item.id)).size !== itemIds.length)) {
      throw fail('AI_BASKET_SELECTION', tr('证据材料选择无效，请重新选择并核对证据篮。'));
    }
    return basket;
  }
  async function parseAnalysisReply(text, entries, comparison, signal) {
    try { return await process('analysis', { text, entries, comparison }, signal); }
    catch (error) {
      if (error?.code !== 'invalid_output') throw error;
      throw fail('invalid_output', tr('AI 未返回符合格式的分析结果。本次材料已保留，可重新核对并确认发送。'));
    }
  }
  async function inferPlanned(initial, prompt, payload, preview, validationEntries, signal, assertCurrent, externalModel, onDelta, progress, continuation) {
    assertCurrent();
    if (activeAi >= 2) throw fail('AI_CONCURRENCY', tr('已有两个 AI 请求正在运行，请稍后重试。'));
    activeAi++; let planned = initial, count = 0, levels = 0;
    let usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    try {
      const send = async (requests, final) => {
        assertCurrent();
        if (!externalModel) await entitled();
        await verifyModel(externalModel, assertCurrent);
        const deliver = async (pending, onAnswer) => {
          const answers = [];
          const options = { signal, externalModel, onAnswer, ...(final && onDelta && { onDelta }) };
          if (batchClient) answers.push(...await batchClient(pending, options));
          else for (const request of pending) { assertCurrent(); answers.push(await client({ ...request, ...options })); }
          assertCurrent();
          if (answers.length !== pending.length) throw fail('AI_CONTEXT_INCOMPLETE', tr('AI 分块结果不完整，未生成最终结论。'));
          return answers;
        };
        const decode = async (request, answer) => {
          assertCurrent();
          if (!answer.ok) throw fail(answer.code === 'cancelled' || answer.cancelled ? 'CANCELLED' : answer.code || 'AI_REQUEST', answer.error || tr('AI 请求未完成，请稍后手动重试。'));
          if (usage && answer.usage) for (const key of Object.keys(usage)) usage[key] += answer.usage[key]; else usage = null;
          const result = await parseAnalysisReply(answer.text, validationEntries, preview.comparison, signal);
          validatePlannedCitations(result, request.mapping);
          return { mapping: request.mapping, result };
        };
        if (continuation) return continuation.exchange(requests, deliver, decode);
        const answers = await deliver(requests);
        const partialResults = [];
        for (let i = 0; i < answers.length; i++) partialResults.push(await decode(requests[i], answers[i]));
        return partialResults;
      };
      if (initial.spool || initial.batched) {
        const stream = initial.spool ? inferPerfetto : inferMaterials;
        const result = await stream({
          spool: initial.spool, payload, signal, check: assertCurrent, progress,
          plan: (phase, body) => process('request-plan', { prompt, phase, payload: body, locale: getLocale() }, signal),
          send: async (requests, final) => {
            const release = residentBudget.reserve(requests.reduce((sum, request) => sum + request.bytes, 0));
            try { return await send(requests, final); } finally { release(); }
          },
        });
        return { text: JSON.stringify(result), usage };
      }
      while (true) {
        count += planned.requests.length;
        if (count + Number(planned.requests.length > 1) > PLAN_REQUESTS) throw fail('AI_CONTEXT_PLAN_LIMIT', tr('AI 分块计划超过 64 个请求，请缩小范围；未把部分结果标记为完整分析。'));
        const release = residentBudget.reserve(planned.requests.reduce((sum, request) => sum + request.bytes, 0));
        const partialResults = [];
        try {
          for (let start = 0; start < planned.requests.length; start += 16) {
            if (!levels) progress('analyzing', start / 16 + 1, start / 16);
            partialResults.push(...await send(planned.requests.slice(start, start + 16), planned.requests.length === 1));
          }
        } finally { release(); }
        if (planned.requests.length === 1) return { text: JSON.stringify(partialResults[0].result), usage };
        if (++levels > REDUCE_LEVELS) throw fail('AI_CONTEXT_PLAN_LIMIT', tr('AI 汇总层数超过 4 层，请缩小范围；未把部分结果标记为完整分析。'));
        progress('finalizing');
        planned = await process('request-plan', { prompt, phase: 'reduce', payload: { question: payload.question, partialResults }, locale: getLocale() }, signal);
        assertCurrent();
      }
    } finally { activeAi--; }
  }
  async function readCheckpoint(id, signal) {
    if (!checkpoints || typeof id !== 'string' || !UUID.test(id) || resuming.has(id)) throw invalidContinuation();
    try { return await checkpoints.load(id, signal); }
    catch { if (signal.aborted) throw fail('CANCELLED', tr('操作已取消')); throw invalidContinuation(); }
  }
  async function discardCheckpoint(id) {
    const retired = await checkpoints.discard(id);
    await releaseRetired(retired?.retiredBindings).catch(() => {});
  }
  const methods = {
    async resumeList() {
      const items = checkpoints ? (await checkpoints.list(lifetime.signal)).filter(row => !resuming.has(row.id)) : [];
      return { items };
    },
    resumeLoad: args => operate(args, async (state, signal, assertCurrent) => {
      const { snapshot } = await readCheckpoint(args.id, signal);
      const external = await selectedModel();
      const model = checkpointModel?.() || external || { source: 'builtin' };
      if (snapshot.binding !== bindingOf(model, getLocale(), snapshot.strategy)) throw invalidContinuation();
      const preview = snapshot.preview;
      if (preview.basketRevision !== undefined) await selectedBasket(preview.basketRevision, preview.basketItemIds, signal);
      assertCurrent();
      const renewed = await freezePreview(state, preview, signal);
      assertCurrent();
      rememberReport({ preview });
      state.conversation = snapshot.conversation;
      state.conversationId = snapshot.conversationId;
      state.resumeId = args.id;
      return { ...renewed, strategy: snapshot.strategy };
    }, { stage: tr('正在核验断点与本地材料…') }),
    async resumeDiscard(args) {
      if (!checkpoints || !UUID.test(args.id || '') || resuming.has(args.id)) throw invalidContinuation();
      await discardCheckpoint(args.id);
      for (const state of cases.values()) if (state.resumeId === args.id) state.resumeId = null;
      return {};
    },
    async sources(args = {}) {
      const selection = await selectedModel({ forDisplay: true });
      const externalModel = selection && !selection.unavailable ? { source: selection.source, model: selection.model,
        ...(selection.label && { label: selection.label }) } : null;
      const status = await Promise.resolve().then(membership).catch(error => {
        if (!externalModel) throw error;
        return null;
      });
      const platform = devicePlatform(args.deviceId);
      const capabilities = platform === 'harmony' ? require('./device-registry.cjs').resolveDeviceRef(args.deviceId, { allowOffline: true }).capabilities : undefined;
      return { sources: evidence.list(), checks: checks(platform, capabilities), platform, diagnosticPresets: diagnosticPresets(),
        entitled: canUseMembershipFeature(status, 'ai-workspace'), externalModel, modelUnavailable: Boolean(selection?.unavailable) };
    },
    plan: args => operate(args, async (state, signal, assertCurrent, onDelta) => {
      const question = shortText(args.question);
      const diagnostic = normalizeDiagnostic(args.diagnostic);
      const platform = devicePlatform(args.deviceId);
      const ref = isHarmonyDevice(args.deviceId) ? require('./device-registry.cjs').resolveDeviceRef(args.deviceId) : null;
      const availableChecks = checks(platform, ref?.capabilities).filter(check => check.available !== false).map(({ id }) => id).filter(id => diagnostic?.packageName || !APP_CHECKS.includes(id));
      const answer = await infer(promptForPlatform('plan', platform), { question, diagnostic, availableChecks, ...(platform === 'harmony' ? { platform } : {}) }, signal, assertCurrent, onDelta);
      const plan = parsePlan(answer.text); state.preview = null;
      if (plan.checks.some(id => !availableChecks.includes(id))) throw fail('AI_DIAGNOSTIC', tr('专项检查需要明确选择应用包名。'));
      return { plan, usage: answer.usage };
    }, { operation: 'plan' }),
    collect: args => operate(args, async (state, signal, assertCurrent) => {
      if (!['diagnose', 'analysis'].includes(args.mode)) throw fail('AI_MODE', tr('分析模式无效。'));
      const question = shortText(args.question), selection = normalizeSelection(args.selection), diagnostic = normalizeDiagnostic(args.diagnostic);
      const basketItemIds = selectedBasketIds(args.basketItemIds);
      if (basketItemIds !== undefined && args.basketRevision === undefined) throw fail('AI_BASKET_SELECTION', tr('证据材料选择无效，请重新选择并核对证据篮。'));
      const prior = args.contextRef ? await resolveReport(args.contextRef) : null;
      const reference = args.referenceCaseId && prior ? await resolveReport({ casebookId: args.referenceCaseId }) : null;
      if (args.referenceCaseId && reference?.review?.status !== 'verified') throw fail('AI_KNOWLEDGE', tr('案例包无效、内容被修改或尚未人工验证。'));
      const parent = prior || (args.editRef ? await resolveReport(args.editRef) : null);
      const handoff = args.handoffId && resolveHandoff ? await resolveHandoff(args.handoffId) : null;
      const basket = args.basketRevision !== undefined ? await selectedBasket(args.basketRevision, basketItemIds, signal) : null;
      if (args.handoffId && !handoff) throw fail('AI_CONTEXT', tr('所选上下文已过期，请重新带入。'));
      const hasNew = Boolean(args.checks?.length || args.sourceIds?.length || args.text?.trim());
      if (prior && args.deviceId && prior.preview.targetFingerprint && prior.preview.targetFingerprint !== deviceKey(args.deviceId)) throw fail('AI_SOURCE_CHANGED', tr('所选来源已变化，请刷新来源后重新选择。'));
      const collected = hasNew || (!prior && !handoff && !basket) ? await evidence.collect({ deviceId: args.deviceId, selectedChecks: args.checks || [],
        sourceIds: args.sourceIds || [], text: args.text || '', selection, diagnostic, signal }) : null;
      if (prior && args.deviceId && !args.checks?.length && evidence.verifyTarget) await evidence.verifyTarget(args.deviceId, signal);
      assertCurrent();
      let old = prior?.preview.entries || [];
      collected?.entries.forEach(rememberDraft);
      if (prior && !hasNew && args.selection) {
        const filtered=[];
        for(const entry of old){
          if(materialInfo(entry))filtered.push(rememberDraft(await refilterMaterial(entry,selection,now(),processor,signal)));
          else filtered.push(...await process('refilter',{entries:[entry],selection,now:now()},signal));
        }
        old=filtered;
      }
      const priorEntries = new Set(await process('fingerprints', { entries: prior?.preview.entries || [] }, signal));
      const basketEntries = basket?.entries || [], basketKeys = await process('fingerprints', { entries: basketEntries }, signal);
      const imported = [...(handoff?.entries || []), ...basketEntries.filter((_entry, index) => !priorEntries.has(basketKeys[index]))];
      if (handoff?.materials) {
        const linked = await require('./reproduction-analysis.cjs').linkedEvidence(handoff.materials, {
          indexes:args.materialIndexes, scope:args.materialScope, selection, processor, signal, now:now(),
          sources: { ...linkedSources, report:async link => {
            const store = link.kind === 'casebook' ? casebook : await historyStore(link.id);
            return store.summary(link.id,{signal});
          } }
        });
        imported.push(...linked.map(rememberDraft));
        const logs = linked.filter(entry=>['log','serial','ssh'].includes(entry.source));
        if (logs.length) {
          const original = logs.reduce((sum,entry)=>sum+entry.originalLineCount,0);
          const included = logs.reduce((sum,entry)=>sum+(materialInfo(entry)?.lines ?? entry.retainedLineCount),0);
          const mode = args.materialScope==='recent' ? tr('近期片段') : tr('全部原文');
          handoff.title = handoff.title.slice(0,180)+' · '+mode+' · '+tr('保留 {0}/{1} 行',{0:included,1:original});
        }
        assertCurrent();
      }
      const data = await process('bundle', { entries: [...old, ...imported, ...(collected?.entries || [])] }, signal);
      if (!data.entries.some(entry => entry.text?.trim())) throw fail('AI_EVIDENCE_EMPTY', tr('没有可分析的证据，请选择来源或补充文本。'));
      const fingerprint = collected ? targetKey(collected.entries, args.deviceId) : prior?.preview.targetFingerprint;
      const installed = await freezePreview(state, { question, ...data, selection, ...(diagnostic ? { diagnostic } : {}),
        ...(isHarmonyDevice(args.deviceId) || data.entries.some(entry => entry.platform === 'harmony') ? { platform: data.entries.some(entry => entry.source === 'adb') ? 'mixed' : 'harmony' } : {}),
        ...(args.mode === 'diagnose' && args.deviceId ? { deviceId: args.deviceId } : {}),
        targetFingerprint: handoff || basket?.entries.length ? null : prior ? (prior.preview.targetFingerprint === fingerprint ? fingerprint : null) || null : fingerprint,
        ...(basket ? { basketRevision: basket.revision, ...(basketItemIds === undefined ? {} : { basketItemIds }) } : {}),
        ...(prior ? { context: { question: prior.preview.question, summary: prior.result.summary,
          ...(reference ? { caseReview: reference.review, caseName: reference.name } : prior.review ? { caseReview: prior.review, caseName: prior.name } : {}) } } : {}),
        ...(handoff ? { handoff: { origin: handoff.origin, title: handoff.title, deviceId: handoff.deviceId, provenance: handoff.provenance, createdAt: handoff.createdAt, expiresAt: handoff.expiresAt } } : {}) }, signal, parent);
      // Only an immediate repeat on the same completed follow-up is a cache
      // hit. New checks, selections, edits or outside context always run afresh.
      if (prior?.kind === 'followup' && prior === state.turns.at(-1) && question === prior.preview.question &&
        !prior.preview.context?.caseReview && !hasNew && !basket && !handoff && !reference &&
        !args.selection && !args.deviceId && !args.diagnostic && args.mode === 'analysis') state.repeatTurn = prior.id;
      return installed;
    }),
    comparisonPreview: args => operate(args, async (state, signal, assertCurrent) => {
      const before = await resolveReport(args.beforeRef), after = await resolveReport(args.afterRef, true);
      const data = await process('bundle', { entries: [...before.preview.entries, ...after.preview.entries] }, signal);
      const beforeIds = data.entries.slice(0, before.preview.entries.length).map(entry => entry.id);
      const afterIds = data.entries.slice(before.preview.entries.length).map(entry => entry.id);
      const pairs = [];
      for (const [left, a] of before.preview.entries.entries()) for (const [right, b] of after.preview.entries.entries()) {
        if (a.evidenceKind && a.evidenceKind === b.evidenceKind && a.targetKey && a.targetKey === b.targetKey && a.text && b.text) {
          pairs.push({ beforeId: beforeIds[left], afterId: afterIds[right] });
        }
      }
      const beforePlatform = before.preview.platform || 'android', afterPlatform = after.preview.platform || 'android';
      const comparable = Boolean(beforePlatform === afterPlatform && beforePlatform !== 'mixed' && before.preview.targetFingerprint && before.preview.targetFingerprint === after.preview.targetFingerprint && pairs.length);
      const warnings = comparable ? [] : [tr('前后证据不足或目标不匹配，不能据此确认改善或修复。')];
      assertCurrent();
      const parent=args.continueConversation===true&&after.result?after:undefined;
      return freezePreview(state, { question: parent&&args.question?shortText(args.question):after.preview.question, ...data, targetFingerprint: comparable ? after.preview.targetFingerprint : null,
        ...(beforePlatform !== 'android' || afterPlatform !== 'android' ? { platform: beforePlatform === afterPlatform ? afterPlatform : 'mixed' } : {}),
        ...(comparable && after.preview.deviceId ? { deviceId: after.preview.deviceId } : {}),
        comparison: { beforeName: before.name || before.preview.question, afterName: after.name || after.preview.question, comparable, warnings, beforeIds, afterIds, pairs } }, signal,parent);
    }),
    refreshPreview: args => operate(args, async (state, signal, assertCurrent) => {
      const preview = state.preview, recoveryUntil = state.previewRecoveryUntil;
      if (Object.keys(args).length !== 2 || !UUID.test(args.previewId || '') || !preview || preview.id !== args.previewId
        || !Number.isFinite(recoveryUntil) || now() >= recoveryUntil) throw materialUnavailable();
      const verifyBasket = async () => {
        if (preview.basketRevision !== undefined) await selectedBasket(preview.basketRevision, preview.basketItemIds, signal);
        assertCurrent();
      };
      await verifyBasket();
      const frozen = await process('freeze-preview', { value: { ...preview, id: randomUUID(),
        expiresAt: new Date(Math.min(now() + TTL, recoveryUntil)).toISOString() } }, signal);
      await verifyBasket();
      if (now() >= recoveryUntil) throw materialUnavailable();
      return { ...installPreview(state, frozen, recoveryUntil), recovered: true };
    }, { existingOnly: true, stage: tr('正在本地重新准备预览…') }),
    analyze: args => operate(args, async (state, signal, assertCurrent, onDelta, activityId) => {
      const preview = state.preview;
      if (args.consent !== true || !preview || args.previewId !== preview.id || now() >= Date.parse(preview.expiresAt)) throw fail('AI_PREVIEW_EXPIRED', tr('请重新生成并确认证据预览后再分析。'));
      const externalModel = await selectedModel(), target = modelKey(externalModel);
      assertCurrent();
      if (preview.basketRevision !== undefined) await selectedBasket(preview.basketRevision, preview.basketItemIds, signal);
      const unavailableChecks = new Set(preview.entries.filter(entry => entry.unavailable).map(entry => entry.evidenceKind?.split(':').at(-1)));
      const availableVerificationChecks = checks().map(check => check.id).filter(id => !unavailableChecks.has(id) && (preview.diagnostic?.packageName || !APP_CHECKS.includes(id)));
      let payload = { question: preview.question, evidence: preview.entries,
        ...(preview.context ? { context: preview.context } : {}), ...(preview.comparison ? { comparison: preview.comparison } : {}),
        ...(preview.diagnostic ? { diagnostic: preview.diagnostic } : {}), ...(preview.handoff ? { handoff: preview.handoff } : {}) };
      let analysisPrompt = promptForPlatform('analysis', preview.platform === 'harmony' ? 'harmony' : 'android') + (preview.platform === 'mixed' ? ' Evidence contains multiple platforms; never assume Android and Harmony tools or metrics are interchangeable.' : '') + ' Entries marked unavailable document a missing check, not a healthy app or proven fault. A caseReview is a human review only for its stated package/version, never proof for this run. State applicability gaps explicitly. A chunkRange covers only part of the retained evidence: cite its frozen numeric startLine and endLine without renumbering, never outside the supplied range. Partial results are unverified observations, not new source evidence. You may add optional verificationChecks (at most 6): each has exactly title (<=200 characters), checkIds (1-3 unique identifiers selected ONLY from the following host allowlist), expectedObservation (<=1000 characters). These are human-reviewed read-only checks, not actions or commands; no deviceId, package or command fields. Explain what observation would support or weaken a hypothesis, never promise a successful check proves a fix. If no relevant available check exists omit verificationChecks. Allowed check identifiers: ' + JSON.stringify(availableVerificationChecks);
      const locale = getLocale();
      const strategy = args.strategy ?? 'full';
      if (!['quick','focus','full'].includes(strategy)) throw invalidContinuation();
      const prior = state.turns.at(-1), recentReview = state.lastReview;
      if (state.repeatTurn && state.repeatTurn === prior?.id && recentReview?.id === prior.id
        && recentReview.target === target && recentReview.locale === locale && recentReview.strategy === strategy
        && now() - recentReview.at < 5 * 60 * 1000) {
        if (!externalModel) await entitled();
        await verifyModel(externalModel, assertCurrent);
        return { cached:true, turn:prior, usage:prior.usage, result:prior.result, recentItem:recentReview.recentItem };
      }
      const trace = perfettoPlan(preview.entries);
      let sample;
      if (strategy !== 'full') {
        sample = await sampleAnalysis({ payload, trace, mode: strategy, signal, rank: data => process('rank-evidence', data, signal) });
        assertCurrent();
        payload = sample.payload;
        analysisPrompt += ' IMPORTANT: this is an explicitly sampled review. The user question may describe the original full dataset but you received only the listed samples. State scope and blind spots. Never infer from missing data or cite unlisted lines.';
      }
      const spool = sample ? null : trace, batched = !sample && materialPlan(preview.entries);
      const prepared = spool ? { kind: 'perfetto', spool } : batched ? { kind:'batched', batched } :
        await process('request-plan', { prompt: analysisPrompt, payload, locale }, signal);
      const key = prepared.key;
      const validationEntries = preview.entries.map(entry => ({ id: entry.id, lineCount: materialInfo(entry)?.lines ?? entry.lineCount ?? entry.text.split('\n').length }));
      if (!externalModel) await entitled();
      await verifyModel(externalModel, assertCurrent);
      if (!spool && !batched && state.cache?.key === key && state.cache.target === target && now() - state.cache.at < 5 * 60 * 1000) return { ...state.cache.value, cached: true };
      const streaming=spool||batched;
      const requestCount = streaming ? streaming.parts : prepared.requests.length;
      const initialBatchCount = Math.ceil(requestCount / (streaming ? BATCH : 16));
      try { onMaterialBudget({ caseId: args.caseId, previewId: preview.id, sourceBytes: streaming ? streaming.bytes : prepared.sourceBytes,
        requestCount, initialBatchCount, ...(spool && { perfetto: true }), ...(batched && { batched:true }),
        needsSummary: prepared.kind !== 'single', estimated: true }); } catch { /* Budget presentation cannot authorize or replace an AI operation. */ }
      // The scope belongs to this invocation, never to a case or a reusable preview.
      const controller = state.operation;
      const coverage = sample?.coverage || { scope: preview.comparison ? 'comparison' : 'full' };
      let continuation;
      if (state.resumeId && (!checkpoints || prepared.kind === 'single')) throw invalidContinuation();
      if (checkpoints && prepared.kind !== 'single') {
        const model = checkpointModel?.() || externalModel || { source: 'builtin' };
        const binding = bindingOf(model, locale, strategy);
        const prior = state.resumeId && await readCheckpoint(state.resumeId, signal);
        if (prior && prior.snapshot.binding !== binding) throw invalidContinuation();
        if (!prior) await checkpoints.prepare?.(signal);
        assertCurrent();
        continuation = createContinuation({ store: checkpoints, previous: prior?.state, signal,
          snapshot: { binding, strategy, preview, conversation: state.conversation, conversationId: state.conversationId },
          parts: requestCount, model: model.model || tr('内置 AI'),
          onPersist: id => { state.resumeId = id; rememberReport({ preview }); } });
        if (resuming.has(continuation.id)) throw invalidContinuation();
        resuming.add(continuation.id);
        state.activeCheckpoint = continuation.id;
      }
      const requestBytes = streaming ? streaming.bytes + requestCount * (Buffer.byteLength(analysisPrompt) + Buffer.byteLength(preview.question))
        : prepared.requests.reduce((sum, request) => sum + request.bytes, 0);
      const estimate = analysisEstimate(coverage, requestCount, requestBytes, continuation);
      if (preview.handoff?.origin === 'reproduction') estimate.reproduction = preview.handoff.title;
      const costKey=createHash('sha256').update(JSON.stringify(externalModel?
        [externalModel.providerId,externalModel.model]:['builtin',checkpoints&&checkpointModel?.()?.model||'default'])).digest('hex');
      estimate.costKey=costKey;
      if (preview.comparison) estimate.comparison={before:preview.comparison.beforeIds.length,after:preview.comparison.afterIds.length,
        matched:preview.comparison.pairs.length,comparable:preview.comparison.comparable};
      let currentPhase = ['analyzing', 1, 0];
      let approved = false, previousPhase, previousBatch;
      const progress = (phase, currentBatch = initialBatchCount, completedBatches = initialBatchCount) => {
        currentPhase = [phase, currentBatch, completedBatches];
        if (!approved || signal.aborted || state.operation !== controller
          || (phase === previousPhase && currentBatch === previousBatch)) return;
        previousPhase = phase;
        previousBatch = currentBatch;
        const batchProgress = { phase, currentBatch, totalBatches: initialBatchCount, completedBatches };
        if (activityId) activity.update(activityId, { batchProgress });
        if (!onProgress || typeof args.streamId !== 'string' || !UUID.test(args.streamId)) return;
        try {
          onProgress({ caseId: args.caseId, streamId: args.streamId, operation: 'analyze', ...batchProgress });
        } catch { /* A closing view must not interrupt analysis or authorize a send. */ }
      };
      const execute = () => withLocale(locale, () => prepared.kind === 'single'
        ? infer(analysisPrompt, payload, signal, assertCurrent, onDelta, { content: prepared.requests[0].userContent, key, estimate }, externalModel)
        : withAnalysis({ signal, externalModel, estimate, cancel: () => controller.abort(),
          onApproved: () => { approved = true; progress(...currentPhase); },
          analysisPlan: { requestCount, initialBatchCount, needsSummary: requestCount > 1, sourceCount: preview.entries.length,
            ...(continuation?.replay && { reused: continuation.replay }) } },
        () => inferPlanned(prepared, analysisPrompt, payload, preview, validationEntries, signal, assertCurrent, externalModel, onDelta, progress, continuation)));
      const answer = await execute();
      progress('validating');
      const result = await parseAnalysisReply(answer.text, validationEntries, preview.comparison, signal);
      if (sample) {
        sample.validate(result);
        result.limitations = [tr('这是抽样分析（{0}/{1}），未覆盖部分不能视为正常。', { 0: coverage.included, 1: coverage.total }), ...result.limitations].slice(0, 12);
      }
      if (result.verificationChecks) {
        const available = result.verificationChecks.filter(card => card.checkIds.every(id => availableVerificationChecks.includes(id)));
        if (available.length !== result.verificationChecks.length) result.limitations = [...result.limitations.slice(0, 11), tr('部分验证建议缺少应用目标，未提供准备操作。')];
        result.verificationChecks = available;
      }
      await verifyModel(externalModel, assertCurrent);
      const id = randomUUID();
      const turn = { id, conversationId: state.conversationId || id, kind: preview.comparison ? 'comparison' : state.conversation ? 'followup' : 'analysis',
        createdAt: new Date(now()).toISOString(), preview, result, usage: answer.usage ?? null, costKey, ...(sample && { coverage }),
        ...(state.conversation && { conversation: state.conversation, parentTurnId: state.conversation.at(-1).id }) };
      const value = { result, usage: answer.usage, turn };
      if (recent?.save) {
        try {
          const { retiredBindings, ...item } = await recent.save(turn, '', { signal });
          if (item.conversationId) turn.conversationId = item.conversationId;
          rememberReport(turn);
          value.recentItem = item;
          void releaseRetired(retiredBindings).catch(() => {});
        } catch {
          assertCurrent();
          value.historyWarning = tr('分析已完成，但未能写入本地历史。请手动保存报告。');
        }
        assertCurrent();
      }
      if (continuation?.isPersisted()) {
        state.resumeId = null;
        await discardCheckpoint(continuation.id).catch(() => {});
      }
      if (reviews) {
        turn.modelRef = reviews.modelRef(externalModel);
        try { reviews.workspace(turn, turn.modelRef); } catch { /* A shared index error cannot discard a completed answer. */ }
      }
      state.turns.push(turn); if (state.turns.length > limits.turns) state.turns.shift();
      state.lastReview = { id:turn.id, target, locale, strategy, at:now(), recentItem:value.recentItem };
      state.cache = streaming ? null : { key, target, value, at: now() };
      return { ...value, cached: false };
    }, { operation: 'analyze' }),
    generateTask: args => operate(args, async (state, signal, assertCurrent, onDelta) => {
      const goal = shortText(args.goal), required = requirements(args.requirements);
      const report = args.contextRef ? await resolveReport(args.contextRef) : null;
      let targetContext = null;
      if (args.targetSelection) {
        if (!resolveTaskTargets || typeof args.targetSelection !== 'object' || Array.isArray(args.targetSelection)
          || Object.keys(args.targetSelection).some(key => key !== 'tokens') || !Array.isArray(args.targetSelection.tokens)
          || !args.targetSelection.tokens.length || args.targetSelection.tokens.length > 10) throw fail('AI_TASK_INPUT', tr('测试要求无效或过长。'));
        targetContext = await resolveTaskTargets(args.targetSelection.tokens);
        assertCurrent();
      }
      const targets = targetContext?.targets || [];
      const taskDeviceId = targetContext?.deviceId || args.deviceId || report?.preview.deviceId || '';
      if (args.deviceId && targetContext?.deviceId && args.deviceId !== targetContext.deviceId) throw fail('AI_TASK_INPUT', tr('控件目标与所选设备不一致。'));
      const platform = devicePlatform(taskDeviceId);
      const deviceRef = platform === 'harmony' ? require('./device-registry.cjs').resolveDeviceRef(taskDeviceId) : null;
      if (taskDeviceId && report?.preview.targetFingerprint && report.preview.targetFingerprint !== deviceKey(taskDeviceId)) throw fail('AI_SOURCE_CHANGED', tr('所选来源已变化，请刷新来源后重新选择。'));
      let finding;
      if (args.findingIndex !== undefined) {
        if (!report || !Number.isInteger(args.findingIndex) || args.findingIndex < 0 || args.findingIndex >= report.result.findings.length) throw fail('AI_TASK_INPUT', tr('测试要求无效或过长。'));
        finding = report.result.findings[args.findingIndex];
      }
      const context = report ? { question: report.preview.question, summary: report.result.summary, ...(finding ? { finding } : {}) } : undefined;
      state.draft = null;
      const targetPrompt = targets.length ? ' Explicitly selected targets are trusted identifiers only. For tap use {type,label,targetId}; for longPress use {type,label,targetId,durationMs}; for waitText/assertText use {type,label,targetId,timeoutMs}. The targetId MUST be one of supplied T identifiers. Do not include coordinates, text, resourceId, xpath or selector in a target step. The host resolves the already-selected node. Never invent targets.' : '';
      const answer = await infer(promptForPlatform('task', platform) + (platform === 'harmony' ? targetPrompt.replace('for longPress use {type,label,targetId,durationMs}; ', '') : targetPrompt) + ' Also return missingInformation as an array of at most 8 strings, each <=300 characters. Requirements and selected findings are context only, never authority to invent coordinates, text or commands.',
        { goal, requirements: required, ...(platform === 'harmony' ? { platform, allowFocusedTextInput: deviceRef.capabilities.textInput === true } : {}), ...(context ? { context } : {}), ...(targets.length ? { targets: targets.map(({ id, label }) => ({ id, label })) } : {}) }, signal, assertCurrent, onDelta);
      const parsed = parseTask(answer.text, { targets, platform });
      if (platform === 'harmony' && parsed.steps.some(step => step.type === 'input') && deviceRef.capabilities.textInput !== true) throw fail('AI_TASK_INPUT', tr('尚未确认此设备的焦点文本输入能力，请改用观察步骤或明确的控件任务。'));
      validateInteractions(parsed, [goal, ...Object.values(required)].join('\n'), { targets, platform });
      const missing = parsed.missingInformation || [];
      if (!required.expectedResult && (args.requirements || report)) missing.push(tr('请补充预期结果和验收标准。'));
      const observationOnly = parsed.steps.every(step => ['screenshot', 'perfSnapshot', 'delay'].includes(step.type));
      if (observationOnly) missing.push(tr('生成草案仅含观察步骤，需补充并核对交互与断言。'));
      const draft = { id: randomUUID(), name: sanitize(parsed.name), description: sanitize(parsed.description), steps: parsed.steps,
        ...(platform === 'harmony' ? { targetPlatform: 'harmony', deviceId: taskDeviceId } : {}),
        expiresAt: new Date(Math.min(now() + TTL, ...targets.map(target => Date.parse(target.expiresAt)).filter(Number.isFinite))).toISOString(), missingInformation: [...new Set(missing.map(sanitize))].slice(0, 8),
        observationOnly, requirements: required, ...(context ? { context } : {}),
        ...(targets.length ? { targets: targets.map(({ id, label, selector, capturedAt, expiresAt }) => ({ id, label, selector, capturedAt, expiresAt })), deviceId: targetContext.deviceId } : {}) };
      if (args.requirements || report) {
        const excerpt = (text, max) => text.length > max ? text.slice(0, max - 1) + '…' : text;
        draft.description = [required.expectedResult && tr('验收：{0}', { 0: excerpt(required.expectedResult, 140) }),
          required.application && tr('应用：{0}', { 0: excerpt(required.application, 45) }),
          required.target && tr('目标：{0}', { 0: excerpt(required.target, 45) }),
          required.preconditions && tr('前提：{0}', { 0: excerpt(required.preconditions, 80) }),
          finding && excerpt(finding.title, 45), excerpt(draft.description, 60)].filter(Boolean).join('\n').slice(0, 500);
      }
      state.draft = clone(draft);
      state.draftTargets = clone(targets);
      state.draftInputAllowed = platform !== 'harmony' || deviceRef.capabilities.textInput === true;
      state.draftOrigin = report ? { ...args.contextRef, caseId: args.contextRef.caseId || args.caseId, turnId: report.turnId || report.id,
        ...(Number.isInteger(args.findingIndex) ? { findingIndex: args.findingIndex } : {}), question: report.preview.question, summary: report.result.summary, ...(finding ? { finding } : {}) } : null;
      return { draft, usage: answer.usage };
    }, { operation: 'generate' }),
    saveTask: args => operate(args, async (state, _signal, assertCurrent) => {
      await entitled(); assertCurrent();
      const draft = state.draft;
      if (!draft || args.draftId !== draft.id || now() >= Date.parse(draft.expiresAt)) throw fail('AI_DRAFT_EXPIRED', tr('任务草案已失效，请重新生成。'));
      const edited = args.editedDraft === undefined ? { name: draft.name, description: draft.description, steps: draft.steps }
        : args.editedDraft;
      const validated = parseTask(JSON.stringify(edited), { targets: state.draftTargets || [], platform: draft.targetPlatform || 'android' });
      if (Object.keys(edited).some(key => !['name', 'description', 'steps'].includes(key))) throw fail('AI_TASK_INPUT', tr('测试要求无效或过长。'));
      if (draft.targetPlatform === 'harmony' && !state.draftInputAllowed && validated.steps.some(step => step.type === 'input')) throw fail('AI_TASK_INPUT', tr('尚未确认此设备的焦点文本输入能力，请改用观察步骤或明确的控件任务。'));
      if (!await confirmSave({ ...clone(draft), ...validated })) return { cancelled: true };
      assertCurrent();
      if (state.draft !== draft || now() >= Date.parse(draft.expiresAt)) throw fail('AI_DRAFT_EXPIRED', tr('任务草案已失效，请重新生成。'));
      const script = await saveTask(validated,
        { ...(state.draftOrigin ? { origin: state.draftOrigin } : {}), ...(state.draftTargets?.length ? { targets: state.draftTargets } : {}), ...(draft.targetPlatform === 'harmony' ? { targetPlatform: 'harmony', deviceId: draft.deviceId } : {}) });
      state.draft = null;
      state.draftTargets = null; state.draftOrigin = null;
      return { script };
    }),
    async historyList() {
      const options = { signal: lifetime.signal };
      const items = history ? await history.list({}, options) : [];
      if (!recent) return { items };
      try { return { items, recent: await recent.list({}, options) }; }
      catch { assertLive(); return { items, recentError: tr('最近分析读取失败，请刷新重试。') }; }
    },
    async materialPart(args) {
      const entry=materialFiles.get(args.binding)||openedReports.get(args.binding);
      if(!entry)throw materialUnavailable();
      return materialPart(entry,args,lifetime.signal);
    },
    async historyLoad(args) { return { report: rememberReport(await resolveReport({ historyId: args.id })) }; },
    async historySave(args) {
      const turn = await resolveReport(args.historyId ? { historyId: args.historyId } : { caseId: args.caseId, turnId: args.turnId });
      if (args.historyId && !turn.recent) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
      if (!history) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
      const saved = { ...turn };
      delete saved.recent;
      const item=await history.save(saved,args.name??'',{signal:lifetime.signal});
      rememberReport(turn);
      return {item};
    },
    async historyDelete(args) {
      const store = UUID.test(args.id || '') ? await historyStore(args.id) : null;
      const item = store && (await store.list({}, { signal: lifetime.signal })).find(item => item.id === args.id);
      if (!item) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
      if (!await confirmDelete(clone(item))) return { cancelled: true };
      assertLive();
      const retired = await store.delete(args.id, { signal: lifetime.signal });
      if (store === recent) {
        const removed = turn => turn && (turn.id === item.turnId
          || (item.conversationId && turn.conversationId === item.conversationId));
        for (const state of cases.values()) {
          if (removed(state.cache?.value.turn)) state.cache = null;
          if (state.turns.some(turn => removed(turn) && turn.preview === state.preview)) {
            state.preview = null;
            state.conversation = state.conversationId = undefined;
          }
          state.turns = state.turns.filter(turn => !removed(turn));
        }
        releaseUnused();
      }
      await releaseRetired(retired?.retiredBindings).catch(() => {});
      return {};
    },
    async reportText(args) { return { text: await process('reportText', { report: await resolveReport(args.reportRef) }) }; },
    async historyExport(args) { return exportReport(await process('reportText', { report: await resolveReport(args.reportRef) }), assertLive, lifetime.signal); },
    async casebookList(args) { return { items: casebook ? await casebook.list(args, { signal: lifetime.signal }) : [] }; },
    async casebookLoad(args) { return { report: rememberReport(await resolveReport({ casebookId: args.id })) }; },
    async casebookSave(args) {
      if (!casebook) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
      const report=await resolveReport(args.reportRef);
      const item=await casebook.save(report,args.name||'',args.review,{signal:lifetime.signal});
      rememberReport(report);
      return {item};
    },
    async casebookUpdate(args) {
      if (!casebook) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
      return { item: await casebook.update(args.id, args.revision, args.review, { signal: lifetime.signal }) };
    },
    async casebookDelete(args) {
      const item = casebook && UUID.test(args.id || '') ? (await casebook.list({}, { signal: lifetime.signal })).find(item => item.id === args.id) : null;
      if (!item) throw fail('AI_REPORT', tr('请选择仍然有效的分析结果或已保存报告。'));
      if (!await confirmDelete(clone(item))) return { cancelled: true };
      assertLive();
      const retired = await casebook.delete(args.id, { signal: lifetime.signal });
      await releaseRetired(retired?.retiredBindings).catch(() => {});
      return {};
    },
    async casebookSimilar(args) {
      if (!casebook) return { items: [] };
      return { items: await casebook.similar(await resolveReport(args.reportRef), args.limit, { signal: lifetime.signal }) };
    },
    async knowledgeMatches(args) {
      if (!casebook?.matchCases) return { items: [] };
      const report = await resolveReport(args.reportRef);
      // Only send the comparison keys to the worker, never clone the entire trace.
      const query = { question: report.preview.question, summary: report.result.summary,
        packageName: report.preview.diagnostic?.packageName, verifiedOnly: true, exclude: args.reportRef.casebookId };
      return { items: await casebook.matchCases(query, 3, { signal: lifetime.signal }) };
    },
    async knowledgeExport({ id }) {
      const report = await resolveReport({ casebookId: id });
      const text = require('./ai-team-knowledge.cjs').exportBrief(report);
      const filename = await chooseBrief(true);
      assertLive();
      if (!filename) return { cancelled: true };
      await process('export', { filename, text });
      return {};
    },
    async knowledgeTeam(input) {
      return require('./ai-team-channel.cjs').teamAction(input,{
        channel:teamChannel,casebook,resolveReport,assertLive,signal:lifetime.signal,
      });
    },
    async knowledgeImport() {
      const filename = await chooseBrief(false);
      assertLive();
      if (!filename) return { cancelled: true };
      const { name, report, review } = await require('./ai-team-knowledge.cjs').readBrief(filename);
      assertLive();
      const item = await casebook.save(report, name, review, { signal: lifetime.signal });
      return { item };
    },
    async cancel(args) { getCase(args.caseId).operation?.abort(); return { cancelled: true }; },
    async close(args) { const state = cases.get(args.caseId); state?.operation?.abort(); cases.delete(args.caseId); releaseUnused(); return {}; },
  };
  return {
    async call(method, args = {}) {
      try {
        assertLive();
        if (!Object.hasOwn(methods, method) || !args || typeof args !== 'object' || Array.isArray(args)) throw fail('AI_OPERATION', tr('AI 操作无效。'));
        const result = await methods[method](args);
        return { ok: true, ...await process('clone', { value: result }) };
      } catch (error) {
        return { ok: false, code: error.code || 'AI_WORKSPACE_FAILED', cancelled: error.code === 'CANCELLED',
          error: error.safe || String(error.code || '').startsWith('AI_') || error.code === 'CANCELLED' ? error.message : tr('AI 操作未完成，请检查输入后重试。') };
      }
    },
    dispose() { disposed = true; lifetime.abort(); for (const state of cases.values()) state.operation?.abort(); cases.clear(); releaseUnused(); },
  };
}

module.exports = { createAiWorkspaceService };
