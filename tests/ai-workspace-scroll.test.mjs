import test from 'node:test';
import assert from 'node:assert/strict';
import { readingTop, watchChatScroll } from '../src/shared/aiChatScroll.js';
import { retainHistoryLayout } from '../src/shared/aiHistoryLayout.js';

test('history reclaims only measured previous answers, excludes live output and leaves jump anchors in layout',t=>{
  const seen=new Set();
  let resize;
  globalThis.CSS={supports:()=>true};
  globalThis.ResizeObserver=class {
    constructor(callback){resize=callback;}
    observe(node){seen.add(node);}
    unobserve(node){seen.delete(node);}
    disconnect(){seen.clear();}
  };
  t.after(()=>{delete globalThis.CSS;delete globalThis.ResizeObserver;});
  const last={matches:()=>false};
  const answer={isConnected:true,style:{}};
  const row={matches:()=>true,querySelector:()=>answer,nextElementSibling:last};
  const edge={hasAttribute:()=>true,nextElementSibling:row};
  const panel={firstElementChild:{firstElementChild:edge}};
  const remove=retainHistoryLayout(panel);
  assert.deepEqual([...seen],[answer]);
  resize([{target:answer,contentRect:{height:0}}]);
  assert.equal(answer.style.contentVisibility,undefined);
  resize([{target:answer,contentRect:{height:373.25}}]);
  assert.equal(answer.style.contentVisibility,'auto');
  assert.equal(answer.style.containIntrinsicBlockSize,'auto 373.25px');
  assert.equal(seen.size,0);
  remove();
  assert.equal(retainHistoryLayout(panel),undefined);
});

function setup(t, anchor, streaming = false, reading) {
  const panel = new EventTarget(), content = {}, updates = [];
  let height = 1400, top = 0, resize;
  Object.defineProperties(panel, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 400 },
    scrollTop: { get: () => top, set: value => { top = Math.max(0, Math.min(value, height - 400)); } },
  });
  globalThis.window = new EventTarget();
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(node) { assert.ok(node === panel || node === content); }
    disconnect() {}
  };
  const { dispose: close, jump } = watchChatScroll(panel, content, anchor, value => updates.push(value), streaming, reading);
  t.after(() => { close(); delete globalThis.window; delete globalThis.ResizeObserver; });
  const fire = (name, fields = {}) => panel.dispatchEvent(Object.assign(new Event(name), fields));
  const scroll = value => { panel.scrollTop = value; fire('scroll'); };
  return { panel, updates, fire, scroll, resize: value => { height = value; resize(); }, close, jump };
}

test('opening a history report follows late layout changes without flashing the return button', t => {
  const h = setup(t);
  assert.equal(h.panel.scrollTop, 1000);
  h.resize(1700);
  assert.equal(h.panel.scrollTop, 1300);
  h.fire('pointerdown');
  window.dispatchEvent(new Event('pointerup'));
  h.resize(2100);
  assert.equal(h.panel.scrollTop, 1300);
  h.scroll(1200);
  assert.deepEqual(h.updates, [false]);
});

test('scrolling up reveals the action once, prepending preserves it, and reaching bottom hides it', t => {
  const h = setup(t);
  h.fire('wheel', { deltaY: -120 });
  assert.deepEqual(h.updates, [false]);
  h.scroll(880);
  h.scroll(510);
  h.resize(3400);
  h.scroll(2510);
  assert.deepEqual(h.updates, [false, true]);
  h.scroll(3000);
  assert.deepEqual(h.updates, [false, true, false]);
  h.close();
  h.fire('wheel', { deltaY: -120 });
  h.scroll(2800);
  h.resize(3500);
  assert.deepEqual(h.updates, [false, true, false]);
});

test('an external scroll followed by older messages preserves position without implying user intent', t => {
  const h = setup(t);
  h.scroll(0);
  h.resize(4200);
  assert.equal(h.panel.scrollTop, 0);
  h.scroll(2800);
  h.resize(4600);
  assert.equal(h.panel.scrollTop, 2800);
  assert.deepEqual(h.updates, [false]);
});

test('live answer handoff keeps the reading anchor; keyboard and touch can reveal older messages', t => {
  const h = setup(t, 240);
  h.resize(1500);
  assert.equal(h.panel.scrollTop, 240);
  h.fire('keydown', { key: 'PageUp' });
  h.scroll(40);
  h.scroll(1100);
  h.fire('touchmove');
  h.scroll(900);
  assert.deepEqual(h.updates, [true, false, true]);
});

test('a small scroll during streaming pauses until jumping back or manually reaching the bottom', t => {
  const h = setup(t, null, true);
  h.resize(1600);
  h.fire('pointerdown');
  window.dispatchEvent(new Event('pointerup'));
  h.resize(1800);
  assert.equal(h.panel.scrollTop, 1400);
  h.fire('wheel', { deltaY: -24 });
  h.scroll(1399);
  assert.deepEqual(h.updates, [false]);
  h.resize(1900);
  assert.equal(h.panel.scrollTop, 1399);
  h.scroll(1376);
  h.resize(2000);
  h.resize(2100);
  assert.equal(h.panel.scrollTop, 1376);
  assert.deepEqual(h.updates, [false, true]);
  h.jump('smooth');
  assert.equal(h.panel.scrollTop, 1700);
  h.resize(2400);
  assert.equal(h.panel.scrollTop, 2000);
  h.fire('wheel', { deltaY: -190 });
  h.scroll(1810);
  h.fire('wheel', { deltaY: 180 });
  h.scroll(1990);
  h.resize(2500);
  assert.equal(h.panel.scrollTop, 1990);
  h.scroll(2100);
  h.resize(2700);
  assert.equal(h.panel.scrollTop, 2300);
  assert.deepEqual(h.updates, [false, true, false, true, false]);
});

test('a new streaming chunk cannot override an upward move before its scroll event fires', t => {
  const h = setup(t, null, true);
  h.fire('wheel', { deltaY: -12 });
  h.panel.scrollTop -= 12;
  h.resize(1500);
  h.fire('scroll');
  h.resize(1800);
  assert.equal(h.panel.scrollTop, 988);
  assert.deepEqual(h.updates, [false, true]);
});

test('a paused stream keeps the visible answer, including when it finishes while hidden', t => {
  const reading = { current: null };
  const h = setup(t, null, true, reading);
  const row = { dataset: {}, querySelector: () => ({ offsetTop: 200 }) };
  h.panel.getBoundingClientRect = () => ({ top: 0, left: 0, width: 640, height: 400 });
  h.panel.ownerDocument = { elementFromPoint: () => ({ closest: () => row }) };
  h.panel.contains = value => row === value;
  h.fire('wheel', { deltaY: -240 });
  h.scroll(760);
  h.close();
  h.resize(2700);
  assert.deepEqual(reading.current, { top: 760, turnId: undefined, summary: true, offset: -560 });
  assert.equal(readingTop({ querySelector: () => row }, reading.current, true), 760);
  const report = { querySelector: () => ({ querySelector: () => ({ offsetTop: 188 }) }) };
  const top = readingTop(report, reading.current, false);
  assert.equal(top, 748);
  const resumed = setup(t, top, true, reading);
  resumed.resize(3000);
  assert.equal(resumed.panel.scrollTop, top);
  assert.deepEqual(resumed.updates, [true]);
  resumed.jump();
  assert.equal(reading.current, null);
  resumed.resize(3200);
  assert.equal(resumed.panel.scrollTop, 2800);
});
