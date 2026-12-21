const { randomUUID, createHash } = require('node:crypto');
const { tr } = require('./localization.cjs');
const { validatePlannedCitations } = require('./ai-workspace-request-plan.cjs');

const invalid = () => Object.assign(Error(tr('模型、材料或分析方案已改变，未重发。请恢复原设置或发起新分析。')),
  { code: 'AI_CHECKPOINT_CHANGED', safe: true });
const digest = (...values) => {
  const hash = createHash('sha256');
  for (const value of values) hash.update(value).update('\0');
  return hash.digest('hex');
};
const signature = req => digest(req.systemPrompt, req.userContent, JSON.stringify([req.maxTokens, req.mapping]));
const bindingOf = (model, locale, strategy) => digest('analysis-v1', JSON.stringify(model), locale, strategy);

function createContinuation({ store, previous, snapshot, parts, model, onPersist, signal }) {
  const id = previous?.id || randomUUID();
  let offset = 0;
  let begun = Boolean(previous);
  const replay = previous?.completed || 0;
  // Only the newly sent portion contributes to this operation's token counters.
  async function exchange(requests, deliver, decode) {
    const records = offset < replay ? await store.read(id, offset, requests.length, signal) : [];
    const expected = Math.min(requests.length, Math.max(0, replay - offset));
    if (records.length !== expected) throw invalid();
    const responses = [];
    for (let i = 0; i < records.length; i++) {
      if (records[i].digest !== signature(requests[i])) throw invalid();
      validatePlannedCitations(records[i].result, requests[i].mapping);
      responses.push({ result: records[i].result, mapping: requests[i].mapping });
    }
    offset += records.length;
    const pending = requests.slice(records.length);
    if (!pending.length) return responses;

    // The transport is sequential, but completion callbacks and cancellation
    // may overlap. Save only the contiguous, locally validated prefix.
    let processed = 0, failure;
    const ready = new Map();
    let saving = Promise.resolve();
    function accept(index, answer) {
      if (index < processed || failure) return saving;
      ready.set(index, answer);
      saving = saving.then(async () => {
        while (!failure && ready.has(processed)) {
          const request = pending[processed], response = ready.get(processed);
          const reply = await decode(request, response);
          if (!begun) {
            await store.begin(id, snapshot, parts, model);
            begun = true;
            onPersist(id);
          }
          // An intermediate reduction may precede later source chunks.
          const map = !request.userContent.includes('"partialResults":');
          await store.append(id, offset, [{ result: reply.result, digest: signature(request), map, usage: response.usage || null }]);
          ready.delete(processed);
          offset++; processed++;
          responses.push(reply);
        }
      }).catch(error => { failure = error; });
      return saving;
    }
    const answers = await deliver(pending, accept);
    await saving;
    if (failure) throw failure;
    for (let i = processed; i < answers.length && !failure; i++) await accept(i, answers[i]);
    if (failure) throw failure;
    return responses;
  }
  return { id, exchange, isPersisted: () => begun, replay, reusedMaps: previous?.maps || 0 };
}
module.exports = { createContinuation, bindingOf, invalid };
