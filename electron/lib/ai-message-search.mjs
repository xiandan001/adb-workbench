// Only search text rendered in chat. Raw evidence, prompts, access tokens and
// internal provenance are not part of the conversation index.
function answerParts(turn) {
  const result = turn.result || turn;
  return [
    ['summary', [result.summary]],
    ['steps', result.nextSteps],
    ['findings', result.findings?.flatMap(row => [row.title, row.detail])],
    ['hypotheses', result.hypotheses],
    ['verification', result.verificationChecks?.flatMap(row => [row.title, row.expectedObservation])],
    ['limitations', result.limitations],
  ];
}

function excerpt(text, term) {
  const at = text.toLowerCase().indexOf(term);
  if (at < 0) return null;
  const start = Math.max(0, at - 28);
  const end = at + term.length + 75;
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

// Even offsets are the user's message, odd offsets the assistant's reply.
// The cursor is scoped to one stored revision, not a global result cap.
export function findMessages(report, query, start = 0, check = () => {}) {
  const term = query.trim().toLowerCase();
  const hits = [];
  if (!term) return { hits };
  const earlier = report.conversation || [];
  const question = earlier[0]?.question || report.preview.question;
  const title = (report.name || question).slice(0, 160);
  const latest = { id: report.turnId || report.id, question: report.preview.question, result: report.result };
  const end = 2 * (earlier.length + 1);
  for (let cursor = start; cursor < end; cursor++) {
    check();
    const i = Math.floor(cursor / 2);
    const turn = earlier[i] || latest;
    const parts = cursor % 2 ? answerParts(turn) : [['question', [turn.question]]];
    if (cursor === 0) parts.push(['title', [title]]);
    for (const [field, values] of parts) {
      const found = values?.find(value => typeof value === 'string' && value.toLowerCase().includes(term));
      if (found === undefined) continue;
      const snippet = field === 'title' ? turn.question.slice(0, 160) : excerpt(found, term);
      hits.push({ title, turnId: turn.id, number: i + 1, field, snippet });
      break;
    }
    if (hits.length === 64 && cursor + 1 < end) return { hits, next: cursor + 1 };
  }
  return { hits };
}

// The popup groups results per message. In the open conversation every
// occurrence is navigable, including several matches inside the same answer.
// Store cumulative counts by field instead of retaining a copy of every hit.
export async function conversationMatchIndex(report, hit, cancelled = () => false) {
  const query = hit.query.trim();
  const term = query.toLowerCase();
  if (!term) return null;
  const groups = [];
  const earlier = report.conversation || [];
  const latest = { id:report.turnId || report.id, question:report.preview.question, result:report.result };
  // Ctrl+F has no originating history row. Start at the first occurrence.
  let total = 0, initial = hit.turnId == null ? 0 : -1, slice = performance.now();
  for (let i = 0; i <= earlier.length; i++) {
    if (i % 32 === 0 && performance.now() - slice >= 5) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (cancelled()) return null;
      slice = performance.now();
    }
    const turn = earlier[i] || latest;
    const fields = [['question', [turn.question]], ...answerParts(turn)];
    // Only a separately named report can yield a title-only popup result.
    if (!i && hit.field === 'title') fields.unshift(['title', [report.name]]);
    for (const [field, values] of fields) {
      if (!values?.length) continue;
      const start = total;
      for (const value of values) {
        if (typeof value !== 'string') continue;
        const text = value.toLowerCase();
        for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) total++;
      }
      if (total === start) continue;
      if (turn.id === hit.turnId && field === hit.field) initial = start;
      groups.push({ start, turnId:turn.id, turnIndex:i, field });
    }
  }
  if (!total || initial < 0) return null;
  function at(index) {
    let low = 0, high = groups.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (groups[mid].start <= index) low = mid;
      else high = mid;
    }
    const group = groups[low];
    return { turnId:group.turnId, turnIndex:group.turnIndex, field:group.field, query, occurrence:index - group.start };
  }
  return { total, initial, at };
}
