const { parentPort } = require('node:worker_threads');
const { withLocale, tr } = require('./localization.cjs');
const { computeWorkspaceJob } = require('./ai-workspace-compute.cjs');
const { createAsyncReportStore, atomicWriteAsync, cancelled } = require('./ai-workspace-store-async.cjs');

let queue = Promise.resolve();
parentPort.on('message', request => {
  queue = queue.then(() => withLocale(request.locale, async () => {
    const flag = request.cancelBuffer ? new Int32Array(request.cancelBuffer) : null;
    try {
      cancelled(flag);
      let result;
      if (request.command.startsWith('checkpoint:')) {
        result = await require('./ai-workspace-checkpoints.cjs').checkpointJob(request.command.slice('checkpoint:'.length), request.args, flag);
      } else if (request.command.startsWith('basket:')) {
        const method = request.command.slice('basket:'.length), args = request.args;
        const store = require('./ai-evidence-basket-storage.cjs').createEvidenceBasketStore({ filename: args.filename });
        if (method === 'list') result = await store.list({ flag });
        else if (method === 'append') result = await store.append(args.item, { flag });
        else if (method === 'remove') result = await store.remove(args.id, { flag });
        else if (method === 'clear') result = await store.clear({ flag });
        else if (method === 'resolve') result = await store.resolve(args.revision, { flag, itemIds: args.itemIds });
        else throw Object.assign(new Error(tr('AI 后台操作无效。')), { code: 'AI_WORKER_OPERATION', safe: true });
      } else if (request.command.startsWith('history:') || request.command.startsWith('casebook:')) {
        const [kind, method] = request.command.split(':');
        const args = request.args;
        const store = createAsyncReportStore({ directory: args.directory, casebook: kind === 'casebook', recent: args.recent === true });
        if (method === 'list') result = await store.list(args.query || {});
        else if (method === 'searchMessages') {
          const {findMessages} = await import('./ai-message-search.mjs');
          const report = await store.load(args.id);
          result = findMessages(report, args.query, args.start, () => cancelled(flag));
        }
        else if (method === 'searchTurns') {
          const report = await store.load(args.id);
          const latest = { id:report.turnId, question:report.preview.question, summary:report.result.summary };
          const turns = [...(report.conversation || []), latest];
          result = [];
          for(let i=turns.length-1;i>=0 && result.length<args.limit;i--) {
            cancelled(flag);
            const turn = turns[i];
            const text = [turn.question,turn.summary].join(' ').toLocaleLowerCase();
            if (!args.terms.every(term=>text.includes(term))) continue;
            const at = Math.max(0,text.indexOf(args.terms[0])-40);
            result.push({id:report.id,turnId:turn.id,number:i+1,title:turn.question.slice(0,140),
              snippet:[turn.question,turn.summary].join(' ').slice(at,at+165)});
          }
        }
        else if (method === 'retainedBindings') result = await store.retainedBindings();
        else if (method === 'summary') {
          const report = await store.load(args.id);
          result = { question:report.preview.question, result:report.result, review:report.review };
        }
        else if (method === 'load') result = await store.load(args.id);
        else if (method === 'save') result = await store.save(args.report, args.name, args.review, flag);
        else if (method === 'update') result = await store.update(args.id, args.revision, args.review, flag);
        else if (method === 'delete') result = await store.delete(args.id, flag);
        else if (method === 'similar') result = await store.similar(args.report, args.limit);
        else if (method === 'matchCases') result = await store.matchCases(args.query, args.limit);
        else throw Object.assign(new Error(tr('AI 后台操作无效。')), { code: 'AI_WORKER_OPERATION', safe: true });
      } else if (request.command === 'export') {
        await atomicWriteAsync(request.args.filename, request.args.text, { flag }); result = {};
      } else result = await computeWorkspaceJob(request.command, request.args, { flag });
      cancelled(flag);
      parentPort.postMessage({ id: request.id, result });
    } catch (error) {
      parentPort.postMessage({ id: request.id, error: { code: error.code || 'AI_WORKER_FAILED', message: error.safe ? error.message : tr('AI 本机后台操作未完成，请重试。') } });
    }
  })).catch(() => {});
});
