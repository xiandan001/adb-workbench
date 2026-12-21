const { tr } = require('./localization.cjs');
const { createAiWorkspaceService } = require('./ai-workspace-service.cjs');
const { createEvidenceAdapter } = require('./ai-workspace-evidence.cjs');
const { createBuiltinClient, createBuiltinBatchClient } = require('./ai-workspace-client.cjs');
const { createWorkerReportStore, runWorkspaceJob, cleanupWorkspaceProcessor, createWorkerCheckpoints } = require('./ai-workspace-processor.cjs');

const instances = new Map();
const watchedOwners = new WeakSet();
function register(ipcMain, reviews) {
  const ctx = require('./app-context.cjs');
  const ssh = require('./ssh.cjs');
  const { app, dialog, safeStorage } = require('electron');
  const path = require('node:path');
  const outbound = require('./ai-outbound-transport.cjs');
  const clientOptions = { request: outbound.request, deferTimeoutUntilAuthorized: true, requireBuiltinSlot: false,
    serializeBody: (payload, options) => runWorkspaceJob('transportBody', { payload }, options) };
  const client = createBuiltinClient(clientOptions);
  const plannedClient = createBuiltinBatchClient(clientOptions);
  const operation = (signal, expectedExternalModel) => ({
    title: tr('AI 工作区'), kind: 'summary', contentFormat: 'workspace-json', signal, allowChatGpt: true, expectedExternalModel,
  });
  const factory = (sender, frame) => createAiWorkspaceService({
    reviews,
    teamChannel:input=>require('./lab-network.cjs').knowledge(input),
    client: ({ externalModel, estimate, ...args }) => outbound.withOperation({
      ...operation(args.signal, externalModel), estimate,
    }, () => client(args), sender),
    processor: runWorkspaceJob,
    getExternalModelSelection: () => require('./ai-tools.cjs').getExternalModelSelection(),
    onMaterialBudget: value => { if (ctx.getMainWindow()?.webContents === sender && !sender.isDestroyed()) sender.send('ai-workspace:materialBudget', value); },
    onStream: value => {
      if (ctx.getMainWindow()?.webContents === sender && !sender.isDestroyed() && sender.mainFrame === frame) sender.send('ai-workspace:stream', value);
    },
    onProgress: value => {
      if (ctx.getMainWindow()?.webContents === sender && !sender.isDestroyed() && sender.mainFrame === frame) sender.send('ai-workspace:progress', value);
    },
    withAnalysis: ({ signal, externalModel, analysisPlan, estimate, cancel, onApproved }, run) => outbound.withOperation({
      ...operation(signal, externalModel), analysisPlan, estimate, onCancel: cancel, onApproved,
    }, run, sender),
    batchClient: (requests, { signal, onDelta, onAnswer }) => plannedClient(requests, {
      signal, onDelta, onAnswer, run: action => outbound.withBatch(tr('AI 工作区'), action, 1),
    }),
    checkpoints: createWorkerCheckpoints?.({ directory: path.join(app.getPath('userData'), 'ai-analysis-resume'), safeStorage }),
    checkpointModel: () => {
      const target = require('./ai-tools.cjs').getAppModelTarget();
      if (!target) return { model: require('./ai-keys.cjs').AGNES_MODEL, source: 'builtin' };
      return { source: target.source, account: target.providerId, model: target.model, protocol: target.destination.protocol,
        host: target.destination.host, base: target.provider?.baseUrl };
    },
    evidence: createEvidenceAdapter({ getLogs: require('./log-analyzer.cjs').getAnalysisSnapshots,
      getSerial: require('./serial.cjs').snapshots, getSsh: ssh.getAnalysisSources, readSsh: ssh.readAnalysisTerminal,
      runAdb: require('./adb-runtime.cjs').runAdb, processor: runWorkspaceJob }),
    membership: () => require('./vip.cjs').getStatusAsync(), saveTask: (draft, metadata) => require('./task-center.cjs').saveAiDraft(draft, metadata),
    history: createWorkerReportStore({ directory: path.join(app.getPath('userData'), 'ai-workspace-reports') }),
    recent: createWorkerReportStore({ directory: path.join(app.getPath('userData'), 'ai-workspace-reports', 'recent'), recent: true }),
    casebook: createWorkerReportStore({ directory: path.join(app.getPath('userData'), 'ai-workspace-casebook'), casebook: true }),
    chooseBrief: async save => {
      const options = { filters: [{ name: tr('团队案例'), extensions: ['json'] }] };
      const answer = save
        ? await dialog.showSaveDialog(ctx.getMainWindow(), { ...options, defaultPath: 'workbench-case.json' })
        : await dialog.showOpenDialog(ctx.getMainWindow(), { ...options, properties: ['openFile'] });
      if (answer.canceled) return null;
      return save ? answer.filePath : answer.filePaths[0];
    },
    resolveHandoff: id => require('./ai-analysis-handoff.cjs').resolveForWorkspace(id),
    linkedSources: {
      get service() { return require('./reproduction.cjs').getService(); },
      trace: id => require('./performance-monitor.cjs').readTraceSummary(id),
      task: id => require('./task-center.cjs').getRunEvidence(id),
    },
    resolveBasket: (revision, options) => require('./ai-analysis-handoff.cjs').resolveBasket(revision, options),
    resolveTaskTargets: tokens => require('./task-center.cjs').resolveAiTaskTargets(tokens, sender.id),
    activity: require('./workbench-activity.cjs'),
    confirmDelete: async report => {
      const answer = await require('./app-message-dialog.cjs').ask({ type: 'question', title: tr('删除已保存报告'),
        message: report.name, detail: tr('仅删除这份本地分析报告，不会删除原始日志或修改设备。'),
        buttons: [tr('取消'), tr('删除')], defaultId: 0, cancelId: 0, noLink: true });
      return answer.response === 1;
    },
    exportReport: async (text, assertCurrent, signal) => {
      const answer = await dialog.showSaveDialog(ctx.getMainWindow(), { title: tr('导出分析报告'), defaultPath: 'ai-report.md',
        filters: [{ name: 'Markdown', extensions: ['md'] }, { name: tr('文本文件'), extensions: ['txt'] }] });
      assertCurrent();
      if (answer.canceled || !answer.filePath) return { cancelled: true };
      await runWorkspaceJob('export', { filename: answer.filePath, text }, { signal });
      return { path: answer.filePath };
    },
    confirmSave: async draft => {
      const answer = await require('./app-message-dialog.cjs').ask({ type: 'question', title: tr('保存 AI 测试任务'),
        message: draft.name, detail: [tr('将创建包含 {0} 个步骤的新任务，不会自动执行。请在任务中心核对目标设备和操作后再运行。', { 0: draft.steps.length }),
          ...(draft.missingInformation || [])].join('\n'),
        buttons: [tr('取消'), tr('保存到任务中心')], defaultId: 0, cancelId: 0, noLink: true });
      return answer.response === 1;
    } });
  registerHandlers(ipcMain, { getOwner: ctx.getMainWindow, factory });
}

function registerHandlers(ipcMain, { getOwner, factory }) {
  for (const method of ['sources', 'plan', 'collect', 'materialPart', 'refreshPreview', 'analyze', 'generateTask', 'saveTask', 'cancel', 'close',
    'historyList', 'historyLoad', 'historySave', 'historyDelete', 'reportText', 'historyExport', 'comparisonPreview',
    'casebookList', 'casebookLoad', 'casebookSave', 'casebookUpdate', 'casebookDelete', 'casebookSimilar',
    'resumeList', 'resumeLoad', 'resumeDiscard', 'knowledgeImport', 'knowledgeExport', 'knowledgeMatches', 'knowledgeTeam']) {
    ipcMain.handle(`ai-workspace:${method}`, async (event, args) => {
      const owner = getOwner();
      if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) {
        return { ok: false, code: 'AI_OWNER', error: tr('仅允许在应用主窗口使用 AI 工作区。') };
      }
      let instance = instances.get(event.sender);
      if (!instance) {
        instance = factory(event.sender, event.senderFrame); instances.set(event.sender, instance);
        if (!watchedOwners.has(event.sender)) {
          const sender = event.sender;
          watchedOwners.add(sender);
          const discard = () => { instances.get(sender)?.dispose(); instances.delete(sender); };
          sender.once('destroyed', discard);
          sender.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => { if (isMainFrame && !inPlace) discard(); });
        }
      }
      return instance.call(method, args);
    });
  }
}
function cleanup() {
  for (const instance of instances.values()) instance.dispose();
  instances.clear();
  return Promise.allSettled([require('./ai-material-freeze.cjs').stopMaterialWorkers(), cleanupWorkspaceProcessor()]);
}
module.exports = { register, registerHandlers, cleanup };
