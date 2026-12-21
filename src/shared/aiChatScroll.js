const summarySelector = '[data-ai-live-answer], .ai-chat-answer > section > p, .ai-chat-summary > p';

// Called after the virtualized turn is mounted for each explicit jump.
// Use the actual matching text rectangle, not the top of a long exchange.
export function focusChatMatch(panel, hit) {
  const row=panel.querySelector('[data-ai-turn="'+CSS.escape(hit.turnId)+'"]');
  const prompt=hit.field==='question'||hit.field==='title';
  const part=row?.querySelector(prompt?'.ai-chat-bubble p':'[data-answer-field="'+CSS.escape(hit.field)+'"]');
  if(!part)return null;
  const doc=panel.ownerDocument;
  const win=doc.defaultView;
  const term=hit.query.toLowerCase();
  const walker=doc.createTreeWalker(part,win.NodeFilter.SHOW_TEXT);
  let range, remaining=hit.occurrence??0;
  for(let node=walker.nextNode();node;node=walker.nextNode()){
    if(!prompt&&hit.field!=='summary'&&!node.parentElement.closest('[data-answer-text]'))continue;
    const text=node.data.toLowerCase();
    let start=text.indexOf(term);
    while(start>=0&&remaining>0){
      remaining--;
      start=text.indexOf(term,start+term.length);
    }
    if(start<0)continue;
    range=doc.createRange();
    range.setStart(node,Math.min(start,node.length));
    range.setEnd(node,Math.min(start+term.length,node.length));
    break;
  }
  const box=(range||part).getBoundingClientRect();
  const top=panel.scrollTop+box.top-panel.getBoundingClientRect().top-Math.min(80,panel.clientHeight/4);
  const highlights=win.CSS.highlights;
  const key='ai-message-hit';
  const highlight=range&&highlights?new win.Highlight(range):null;
  if(highlight)highlights.set(key,highlight);
  else part.setAttribute('data-search-focus','');
  const clear=()=>{
    win.clearTimeout(timer);
    if(highlight&&highlights.get(key)===highlight)highlights.delete(key);
    part.removeAttribute('data-search-focus');
  };
  const timer=win.setTimeout(clear,3000);
  return {top,clear};
}

// Capture while visible: by the time a hidden workspace unmounts the live
// answer its geometry may already be zero. Never retain DOM nodes or text.
function captureReading(panel, top) {
  const rect = panel.getBoundingClientRect();
  const point = panel.ownerDocument.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 3);
  const row = point?.closest('.ai-exchange');
  if (!row || !panel.contains(row)) return { top };
  const summary = row.querySelector(summarySelector);
  return { top, turnId: row.dataset.aiTurn, summary: Boolean(summary), offset: (summary || row).offsetTop - top };
}

export function readingTop(content, saved, streaming) {
  if (!saved) return null;
  const row = saved.turnId ? content.querySelector('[data-ai-turn="' + CSS.escape(saved.turnId) + '"]')
    : content.querySelector(streaming ? '.ai-live' : '[data-ai-latest] .ai-exchange');
  const anchor = saved.summary ? row?.querySelector(summarySelector) : row;
  return anchor && Number.isFinite(saved.offset) ? anchor.offsetTop - saved.offset : saved.top;
}

export function watchChatScroll(panel, content, initialTop, onAway, streaming = false, reading) {
  let pinned = initialTop == null;
  let upward = false;
  let dragging = false;
  const events = new AbortController();
  const options = { passive: true, signal: events.signal };
  const atBottom = () => panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 2;
  panel.scrollTop = initialTop ?? panel.scrollHeight;
  let last = panel.scrollTop;
  let away = initialTop != null && !atBottom();
  onAway(away);

  function sync() {
    if (!panel.clientHeight) return;
    const top = panel.scrollTop;
    const aboveBottom = !atBottom();
    // Focus navigation and native scrolling can move the viewport before
    // older messages are inserted. Never pull it back on the ensuing resize.
    // Chromium can ease a wheel gesture through a 1px first frame. Pause
    // immediately but keep the intent until it clears the bottom tolerance.
    const movingUp = (upward || dragging) && top < last;
    if (movingUp || (aboveBottom && top < last)) pinned = false;
    if (!aboveBottom && !movingUp && (away || streaming)) pinned = true;
    const next = aboveBottom && (away || movingUp);
    if (aboveBottom || top > last) upward = false;
    last = top;
    if (reading) {
      if (!next) reading.current = null;
      else if (reading.current?.top !== top) reading.current = captureReading(panel, top);
    }
    if (next !== away) {
      away = next;
      onAway(away);
    }
  }
  panel.addEventListener('scroll', sync, options);
  panel.addEventListener('wheel', event => {
    if (event.ctrlKey || !event.deltaY) return;
    upward = event.deltaY < 0;
  }, options);
  panel.addEventListener('keydown', event => {
    if (!['ArrowUp', 'PageUp', 'Home', ' '].includes(event.key)) return;
    upward = event.key !== ' ' || event.shiftKey;
  }, options);
  panel.addEventListener('pointerdown', event => {
    if (!streaming) pinned = false;
    dragging = event.target === panel || event.button === 1;
  }, options);
  const release = () => { dragging = false; };
  window.addEventListener('pointerup', release, options);
  window.addEventListener('pointercancel', release, options);
  panel.addEventListener('touchmove', () => { upward = true; }, options);

  // The history drawer, wrapped questions and footer may settle after mount.
  const resize = new ResizeObserver(() => {
    if (events.signal.aborted || !panel.clientHeight) return;
    // Wheel input and a streamed chunk may arrive in the same frame, before
    // the browser delivers the scroll event. Respect an upward move first.
    if (panel.scrollTop < last || atBottom()) sync();
    if (pinned && !atBottom()) {
      panel.scrollTop = panel.scrollHeight;
      last = panel.scrollTop;
    }
  });
  resize.observe(panel);
  resize.observe(content);
  return {
    jump(behavior) {
      // A smooth animation targets an obsolete height as the reply grows.
      if (streaming) {
        pinned = true;
        panel.scrollTop = panel.scrollHeight;
        sync();
      } else panel.scrollTo({ top: panel.scrollHeight, behavior });
    },
    dispose() {
      events.abort();
      resize.disconnect();
    },
  };
}
