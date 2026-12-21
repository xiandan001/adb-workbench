const { sanitize } = require('./ai-workspace-evidence.cjs');

const MAX_BYTES = 64 * 1024;
const INTERVAL_MS = 60;

// Close only the unfinished string and its containers in a disposable copy.
// JSON.parse still determines field boundaries. Never use this for the result.
function partialObject(input, operation) {
  let source = input.trimStart();
  if (operation === 'analyze') source = source.replace(/^<think>[\s\S]*?<\/think>\s*/, '');
  if (source.startsWith('```')) source = source.replace(/^```(?:json)?\s*\n/i, '').replace(/\n```\s*$/, '').trimStart();
  if (!source.startsWith('{')) return null;
  const stack = [];
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted && char === '\\') {
      if (i + 1 === source.length || (source[i + 1] === 'u' && i + 6 > source.length)) {
        source = source.slice(0, i);
        break;
      }
      i++;
    } else if (char === '"') quoted = !quoted;
    else if (!quoted) {
      if (char === '{' || char === '[') stack.push(char === '{' ? '}' : ']');
      if ((char === '}' || char === ']') && stack.pop() !== char) return null;
      if (stack.length > 16) return null;
    }
  }
  const depth = stack.length;
  const snapshot = (quoted ? source + '"' : source.replace(/,\s*$/, '')) + stack.reverse().join('');
  try { return { value: JSON.parse(snapshot), depth, quoted, receivedChars: source.length }; } catch { return null; }
}

function display(value, max) {
  if (typeof value !== 'string' || value.length > max || /<\s*\/?\s*think|^\s*[\[{]/i.test(value)) return '';
  return sanitize(value.replace(/[\uD800-\uDBFF]$/, '')).trim();
}

function previewText(input, operation) {
  return textFrom(partialObject(input, operation)?.value, operation);
}

function textFrom(value, operation) {
  if (!value) return '';
  if (operation === 'analyze') return display(value.summary, 4000);
  if (operation === 'plan') return display(value.reason, 2000);
  if (operation !== 'generate') return '';
  const lines = [display(value.name, 80), display(value.description, 500)];
  if (Array.isArray(value.steps)) {
    value.steps.slice(0, 20).forEach((step, i) => {
      const label = display(step?.label, 80);
      if (label) lines.push((i + 1) + '. ' + label);
    });
  }
  return lines.filter(Boolean).join('\n');
}

const sections = ['findings', 'nextSteps', 'hypotheses', 'limitations', 'verificationChecks'];
function analysisDetails({ value, depth, quoted, receivedChars }) {
  const current = Object.keys(value).at(-1);
  if (depth && !sections.includes(current)) return;
  const counts = {};
  for (const key of sections) {
    if (value[key] === undefined) { counts[key] = 0; continue; }
    if (!Array.isArray(value[key]) || value[key].length > (key === 'verificationChecks' ? 6 : 12)) return;
    // An object or string closed by the preview parser hasn't arrived yet.
    const partial = current === key && (depth > 2 || (depth === 2 && quoted));
    counts[key] = value[key].length - Number(partial);
  }
  // Never preview an unfinished suggestion: credentials may span chunks.
  const nextSteps = (value.nextSteps || []).slice(0, Math.min(2, counts.nextSteps))
    .map(step => display(step, 1500))
    .filter(step => step && !/\b(?:[EL]\d+|citations?|evidenceIds?|startLine|endLine)\b|[{}`]|<\s*\/?\s*think/i.test(step));
  return { section: depth ? current : 'validating', nextSteps, counts, receivedChars };
}

function createWorkspaceStream(operation, signal, emit) {
  let input = '', last = '', bytes = 0, pending, closed = false, previous, lastSent = 0;
  function dispose() {
    closed = true;
    clearTimeout(pending);
    input = last = '';
    previous = undefined;
    signal.removeEventListener('abort', dispose);
  }
  function flush() {
    pending = undefined;
    if (closed || signal.aborted) return;
    try {
      const snapshot = partialObject(input, operation);
      if (!snapshot) return;
      const text = textFrom(snapshot.value, operation);
      const details = operation === 'analyze' ? analysisDetails(snapshot) : undefined;
      if (!details) {
        if (text && text !== last) { last = text; emit(text); }
        return;
      }
      const now = Date.now();
      if (text === last && previous?.section === details.section
        && sections.every(key => previous.counts[key] === details.counts[key])
        && (details.receivedChars === previous.receivedChars || now - lastSent < 300)) return;
      last = text;
      previous = details;
      lastSent = now;
      emit(text, details);
    } catch { dispose(); } // A preview or renderer failure must not invalidate a complete reply.
  }
  function onDelta(delta) {
    if (closed || signal.aborted || typeof delta !== 'string' || !delta) return;
    bytes += Buffer.byteLength(delta);
    if (bytes > MAX_BYTES) return dispose();
    input += delta;
    pending ??= setTimeout(flush, INTERVAL_MS);
  }
  signal.addEventListener('abort', dispose, { once: true });
  return { onDelta, dispose };
}

module.exports = { createWorkspaceStream, previewText };
