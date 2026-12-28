import { prepareInlineLogAnalysis } from '../shared/logInlineAnalysis.js';
import { fingerprintLogLines } from '../shared/logWorkspace.js';

const rows = [], previousEvidence = [];
self.onmessage = ({data}) => {
  if (data.rows) { rows.push(...data.rows); return; }
  if (data.evidence) { previousEvidence.push(...data.evidence); return; }
  try {
    const result = prepareInlineLogAnalysis(rows, { ...data.options, previousEvidence });
    const fingerprint = fingerprintLogLines(result.lines);
    result.evidence = result.evidence.slice(previousEvidence.length);
    self.postMessage({result, fingerprint});
  } catch(error) { self.postMessage({error: error.message}); }
};
