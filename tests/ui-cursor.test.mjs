import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import spec from '../electron/lib/ui-cursor-spec.json' with { type:'json' };
import { cursorArtwork } from '../electron/cursor-artwork.js';
import { readCursor, saveCursor, watchCursor, applyCursor, CURSOR_KEY } from '../electron/ui-cursor.js';
import { searchDestinations } from '../src/shared/workbenchSearch.js';
import { syncFrameCursor } from '../src/shared/frameCursor.js';

test('all twelve themes cache distinct, self-contained arrow, click, text and disabled cursors', () => {
  const images = new Set();
  assert.equal(spec.key,CURSOR_KEY);
  assert.equal(cursorArtwork('system'),null);
  for (const id of spec.ids.filter(id => id !== 'system')) {
    const art=cursorArtwork(id);
    assert.equal(cursorArtwork(id),art);
    for (const url of [art.arrow,art.hand,art.text,art.disabled]) {
      assert.ok(url.startsWith('data:image/svg+xml,'));
      const svg = decodeURIComponent(url.split(',')[1]);
      assert.match(svg,/width="22" height="22"/);
      assert.doesNotMatch(svg,/<(?:script|animate|foreignObject|image)\b|href=|url\((?!#)/i);
      images.add(url);
    }
  }
  assert.equal(images.size,48);
});

test('each theme has a centred prohibition sign with its own outline and a native fallback', () => {
  const rims = new Set();
  for (const id of spec.ids.filter(id => id !== 'system')) {
    const { disabled, disabledCss } = cursorArtwork(id);
    const svg = decodeURIComponent(disabled.split(',')[1]);
    const rim = svg.match(/<path d="([^"]+)"/)?.[1];
    assert.ok(rim && !rims.has(rim), id);
    rims.add(rim);
    assert.equal(disabledCss, `url("${disabled}") 11 11, not-allowed`);
  }
});

test('click and text cursors use distinct outlines with action and centre hotspots respectively', () => {
  const outlines = new Set(), beams = new Set();
  for (const id of spec.ids.filter(id => id !== 'system')) {
    const art = cursorArtwork(id);
    const svg = decodeURIComponent(art.hand.split(',')[1]);
    const outline = svg.match(/<path d="([^"]+)"/)?.[1];
    assert.ok(outline && !outlines.has(outline), id);
    outlines.add(outline);
    const beam = decodeURIComponent(art.text.split(',')[1]).match(/<path d="([^"]+)"/)?.[1];
    assert.ok(beam && !beams.has(beam), id);
    beams.add(beam);
    assert.equal(art.handHotspot.length, 2);
    assert.equal(art.handHotspot[0], 11, id + ' must point along the vertical centreline');
    assert.ok(art.handHotspot.every(n => Number.isInteger(n) && n >= 0 && n < 22));
    const properties = new Map();
    applyCursor(id, { dataset: {}, style: { setProperty: (key, value) => properties.set(key, value) } });
    assert.equal(properties.get('--app-cursor'), `url("${art.arrow}") 2 2, auto`);
    assert.equal(properties.get('--app-link-cursor'), `url("${art.hand}") ${art.handHotspot.join(' ')}, pointer`);
    assert.equal(properties.get('--app-text-cursor'), `url("${art.text}") 11 11, text`);
    assert.equal(properties.get('--app-disabled-cursor'), art.disabledCss);
  }
  assert.equal(outlines.size, 12);
  assert.equal(beams.size, 12);
});

test('only valid preferences affect this document; selecting system clears style and saved data', () => {
  const properties = new Map(), target = { dataset:{kept:true}, style:{
    setProperty:(name,value)=>properties.set(name,value), removeProperty:name=>properties.delete(name)
  }};
  const data = new Map(), events = new EventTarget();
  const storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const stop = watchCursor(()=>applyCursor(readCursor(storage),target),events);
  assert.equal(readCursor(storage),'system');
  saveCursor('cat',storage,events);
  assert.equal(readCursor(storage),'cat');
  assert.equal(target.dataset.appCursor,'cat');
  assert.match(properties.get('--app-cursor'), / 2 2, auto$/);
  assert.match(properties.get('--app-link-cursor'), / 11 3, pointer$/);
  assert.throws(()=>saveCursor('url(https://invalid.test)',storage,events));
  assert.equal(readCursor(storage),'cat');
  saveCursor('system',storage,events);
  assert.equal(data.has(CURSOR_KEY),false);
  assert.deepEqual(target.dataset,{kept:true});
  assert.equal(properties.size,0);
  stop();
  saveCursor('jade',storage,events);
  assert.equal(target.dataset.appCursor,undefined);
});

test('bad storage falls back without writes, and failures never broadcast a preference', () => {
  for (const raw of ['xx','"prototype"','"__proto__"','"unknown"','[42]', 'x'.repeat(1000)]) {
    assert.equal(readCursor({getItem:()=>raw}),'system');
  }
  let updates=0;
  const events = new EventTarget(), stop=watchCursor(()=>updates++,events);
  const fail=()=>{throw Error('blocked');};
  assert.equal(readCursor({getItem:fail}),'system');
  assert.throws(()=>saveCursor('bunny',{setItem:fail},events),/blocked/);
  assert.throws(()=>saveCursor('system',{removeItem:fail},events),/blocked/);
  const announce=key=>events.dispatchEvent(Object.assign(new Event('storage'),{key}));
  announce('currentTheme');
  assert.equal(updates,0);
  announce(CURSOR_KEY);
  announce(null);
  stop();
  announce(CURSOR_KEY);
  assert.equal(updates,2);
});

function mockFrameWindow(t, extra = {}) {
  let value = null;
  const storage = { getItem: () => value, setItem: (_, v) => { value = v; }, removeItem: () => { value = null; } };
  for (const [name, mock] of Object.entries({ window: new EventTarget(), localStorage: storage, ...extra })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value: mock, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
}

test('startup reads frame artwork on CPU and never installs fully transparent cursors', async t => {
  let visible = false;
  const options = [], sent = [];
  mockFrameWindow(t, {
    Image: class { async decode() {} },
    OffscreenCanvas: class {
      getContext(_, opts) {
        options.push(opts);
        const data = new Uint8ClampedArray(44 * 44 * 4);
        data[3] = visible ? 255 : 0;
        return { drawImage() {}, getImageData: () => ({ data }) };
      }
    }
  });
  saveCursor('jade');
  const stop = syncFrameCursor(async (...args) => sent.push(args));
  t.after(stop);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent[0], ['jade', null, null]);
  visible = true;
  saveCursor('orbit');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(options.length, 4);
  assert.ok(options.every(o => o.willReadFrequently));
  assert.deepEqual(sent[1].slice(1).map(image => image[3]), [255, 255]);
});

test('a late frame image cannot undo a newer choice or restoring system cursors', async t => {
  mockFrameWindow(t);
  const sent = [], pending = [];
  const stop = syncFrameCursor(async (...args) => sent.push(args), url => new Promise(resolve => pending.push(() => resolve(url))));
  saveCursor('cat');
  saveCursor('jade');
  pending[3]();
  pending[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [['system', null, null]]);
  pending[2]();
  await new Promise(resolve => setImmediate(resolve));
  saveCursor('system');
  pending[1]();
  await new Promise(resolve => setImmediate(resolve));
  stop();
  saveCursor('system');
  const jade = cursorArtwork('jade');
  assert.deepEqual(sent, [['system', null, null], ['jade', jade.hand, jade.arrow], ['system', null, null]]);
});

test('cursor search opens Appearance and the runtime needs no pointer tracking', () => {
  const entry=searchDestinations().find(item=>item.id==='setting:cursor');
  assert.deepEqual(entry.destination,{kind:'settings',id:'settings-appearance',field:'settings-cursor'});
  for (const file of ['ui-cursor.js','cursor-artwork.js','cursor-window.js']) {
    const src=readFileSync(new URL('../electron/'+file,import.meta.url),'utf8');
    assert.doesNotMatch(src,/pointermove|mousemove|requestAnimationFrame|setInterval|setTimeout|ipcRenderer|electronAPI/);
  }
});
