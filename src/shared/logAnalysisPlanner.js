import { tr } from './i18n.js';

// Send bounded pages so serializing a full log window never monopolizes one frame.
export async function planLargeLogAnalysis(rows, options, signal) {
  const worker = new Worker(new URL('../workers/log-analysis-worker.js', import.meta.url), { type: 'module' });
  const {previousEvidence, ...rest} = options;
  try {
    return await new Promise((resolve,reject) => {
      signal.onabort = () => reject(signal.reason);
      worker.onmessage = ({data}) => {
        if (data.error) { reject(new Error(tr(data.error))); return; }
        const result = data.result;
        result.fingerprint = data.fingerprint;
        result.evidence = previousEvidence.concat(result.evidence);
        resolve(result);
      };
      worker.onerror = () => reject(new Error(tr('分析材料准备失败，请缩小范围后重试。')));
      let offset = 0;
      const next = () => {
        if (signal.aborted) return;
        try {
          if (offset < rows.length) worker.postMessage({rows:rows.slice(offset,offset+1000)});
          else {
            const from = offset - rows.length;
            if (from >= previousEvidence.length) { worker.postMessage({options:rest}); return; }
            worker.postMessage({evidence:previousEvidence.slice(from, from+1000)});
          }
          offset = offset < rows.length ? Math.min(rows.length,offset+1000) : offset + 1000;
          setTimeout(next,0);
        } catch (error) { reject(error); }
      };
      next();
    });
  } finally { signal.onabort = null; worker.terminate(); }
}
