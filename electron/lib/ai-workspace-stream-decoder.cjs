// The provider adapter already normalizes native streams to chat-completion SSE.
// Some compatible endpoints ignore stream:true and return an ordinary JSON body.
function createWorkspaceStreamDecoder(onDelta, limits) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', json, data = [], event = '', content = '', usage;
  let bytes = 0, stopped = false, done = false;

  function accept(payload) {
    if (event === 'error' || done) throw new SyntaxError();
    if (payload === '[DONE]') { done = true; return; }
    const frame = JSON.parse(payload);
    if (frame.error || frame.success === false || !Array.isArray(frame.choices) || frame.choices.length > 1) throw new SyntaxError();
    if (frame.usage) usage = frame.usage;
    if (!frame.choices.length) return;
    const choice = frame.choices[0];
    const delta = choice.delta;
    if (choice.finish_reason === 'length') throw new RangeError();
    if (stopped || (choice.index != null && choice.index !== 0)
      || (choice.finish_reason && choice.finish_reason !== 'stop') || delta?.tool_calls?.length || delta?.function_call
      || delta?.refusal || (delta?.content != null && typeof delta.content !== 'string')) throw new SyntaxError();
    stopped = choice.finish_reason === 'stop';
    if (!delta?.content) return;
    bytes += Buffer.byteLength(delta.content);
    if (bytes > limits.outputBytes) throw new RangeError();
    content += delta.content;
    onDelta(delta.content);
  }

  function line(value) {
    if (!value) {
      const payload = data.join('\n').trim();
      if (payload || event === 'error') accept(payload);
      data = []; event = '';
    } else if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''));
    else if (value.startsWith('event:')) event = value.slice(6).trim();
  }

  function write(chunk, size) {
    const text = decoder.decode(chunk, { stream: true });
    if (json === undefined && text.trimStart()) json = text.trimStart().startsWith('{');
    if (json && size > limits.responseBytes) throw new RangeError();
    const endings = /\r\n|\n|\r/g;
    endings.lastIndex = Math.max(0, pending.length - 1);
    pending += text;
    if (json !== false) return;
    let start = 0;
    for (let match; (match = endings.exec(pending));) {
      if (match[0] === '\r' && endings.lastIndex === pending.length) break;
      line(pending.slice(start, match.index));
      start = endings.lastIndex;
    }
    pending = pending.slice(start);
  }

  function end() {
    pending += decoder.decode();
    if (json) return JSON.parse(pending);
    if (pending) line(pending.replace(/\r$/, ''));
    line('');
    if (!stopped && !done) throw new SyntaxError();
    return { choices: [{ message: { content }, finish_reason: 'stop' }], usage };
  }
  return { write, end };
}

module.exports = { createWorkspaceStreamDecoder };
