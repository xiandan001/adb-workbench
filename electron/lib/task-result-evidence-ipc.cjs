'use strict';
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { freezeRunReview } = require('./task-agent-review-projection.cjs');

// Local navigation to the same stored evidence as the MCP tools, not a second MCP configuration.
function registerTaskResultEvidence(ipc, {getOwner, appRoot, isDev = false, loadRun, readDraft}) {
  const page = pathToFileURL(resolve(appRoot, 'dist/index.html')).href;
  function trusted(event) {
    try {
      const owner = getOwner(), frame = event.senderFrame;
      if (!owner || owner.isDestroyed() || owner.webContents !== event.sender || !frame || frame !== event.sender.mainFrame) return false;
      const url = new URL(frame.url); url.hash = '';
      return url.href === page || isDev && url.href === 'http://localhost:5173/';
    } catch { return false; }
  }
  ipc.handle('task-center:prepared-draft', (event) => {
    if (!trusted(event)) return {ok:false};
    const draft = readDraft();
    return draft ? {ok:true, ...draft} : {ok:false};
  });
  ipc.handle('task-center:result-evidence', (event, input) => {
    try {
      if (!trusted(event)) return {ok:false};
      if (!input || !/^task-\d+-[a-f\d]{1,32}$/i.test(input.taskId) ||
          Object.keys(input).some(k => k !== 'taskId' && k !== 'ref') ||
          Object.hasOwn(input, 'ref') && (typeof input.ref !== 'string' || !/^[et]-[a-f\d]{24}$/.test(input.ref))) return {ok:false};
      const run = loadRun(input.taskId);
      if (!run || run.id !== input.taskId || !run.isCurrent()) return {ok:false};
      const result = freezeRunReview(run);
      if (!input.ref) return {ok:true,...result.preview};
      const context = result.locate(input.ref);
      return context ? {ok:true,context} : {ok:false};
    } catch { return {ok:false}; }
  });
}
module.exports = {registerTaskResultEvidence};
