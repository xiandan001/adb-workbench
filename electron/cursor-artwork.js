// Each cursor has a contrasting outer keyline on both dark and light
// surfaces. Only these built-in paths enter an image; settings store IDs.
export const CURSOR_SIZE = 22;
const cache = new Map();
const ink = '#172334';

function outlined(d, fill = 'url(#g)') {
  return '<path d="' + d + '" stroke="white" stroke-width="3.3"/>' +
    '<path d="' + d + '" fill="' + fill + '" stroke="' + ink + '" stroke-width="1.45"/>';
}

function arrow() {
  return outlined('M3 3 25 15.6 15.6 17 21 26.6 16.2 29 11 19.2 4.2 26Z');
}

function face(bunny) {
  const shape = bunny
    ? 'M12 16C5 5 12 2 16 14L19 14C23 1 29 6 24 16C32 23 26 29 18 29S5 23 12 16Z'
    : 'M8 19 9 10 15 14Q18 13 21 14L27 10 28 19C31 31 5 32 8 19Z';
  return outlined('M3 3 22 12 13 14 8 22Z') + outlined(shape, '#fff7ec') +
    (bunny ? '<path d="M12 9l2 5m9-5-2 5" stroke="#ff88ae" stroke-width="2"/>'
           : '<path d="M10.5 16 11 13 14 15M23 15 26 13 26 16" fill="#fb9362"/><path d="M17 14l1 3 1-3" fill="#feac52"/>') +
    '<path d="M14 20v1m8-1v1" stroke="#402739" stroke-width="2.1"/>' +
    '<path d="M16 23q1 1.8 2 0 1 1.8 2 0" stroke="#602f45" fill="none" stroke-width="1.2"/>' +
    '<path d="M11 23h1m12 0h1" stroke="#fd9bad" stroke-width="2.2"/>';
}

const designs = {
  jade: ['#afffe3','#00bd98', () => arrow() + '<path fill="#fff" d="M6 8 16 14 9 12 6.5 19Z"/>'],
  lilac: ['#f5eaff','#a37aff', () => outlined('M3 3 25 14Q16 15 13 18L6 26Z') +
    '<path fill="#fff" d="M6 7 20 14 12 15Z"/>' + outlined('M22 17Q22 22 28 23 22 24 22 29 21 24 16 23 21 22 22 17Z','#ffda78')],
  amber: ['#fff1ab','#ff9e32', () => outlined('M3 3 28 15 17 18 15 28Z') +
    '<path d="M6 6 17 18 15 24Z" fill="#fff6ce"/><path d="M6 6 24 15 17 16Z" fill="#ffb027"/>'],
  cat: ['#ffe091','#ff924d', () => face(false)],
  bunny: ['#ffd1ed','#ff85ac', () => face(true)],
  paw: ['#ffbfd3','#ff628a', () => outlined('M3 3 24 11 14 14 10 24Z') +
    outlined('M9 19C7 14 11 12 13 15 12 9 17 9 18 13 20 8 24 10 24 15 28 11 31 17 27 21 29 26 25 30 19 28 13 30 8 26 10 22 8 21 8 20 9 19Z','#fff3f6') +
    '<g fill="#f35381"><circle cx="12" cy="18" r="1.7"/><circle cx="16" cy="15" r="1.8"/><circle cx="21" cy="15" r="1.8"/><circle cx="25" cy="18" r="1.7"/><path d="M14 22Q19 15 23 22C26 29 21 25 19 25S11 29 14 22"/></g>'],
  prism: ['#adffff','#307eff', () => outlined('M3 3 28 15 18 18 15 28Z') +
    '<path fill="#efffff" d="M5 5 18 17 26 15Z"/><path fill="#2462d6" d="M5 5 15 25 17 18Z"/>' +
    '<path stroke="#083760" stroke-width="1" d="M4 4 18 18m-7-4 4-3"/>'],
  orbit: ['#bbf7ff','#6579ff', () => outlined('M3 3 24 15 15 16 11 25Z','#17263d') +
    '<path d="M6 6 20 14 13 14 10 20Z" fill="url(#g)"/>' +
    '<g transform="rotate(-30 18 20)" fill="none"><ellipse cx="18" cy="20" rx="12" ry="5.5" stroke="#15243c" stroke-width="3.4"/><ellipse cx="18" cy="20" rx="12" ry="5.5" stroke="#65eaff" stroke-width="1.6"/></g><circle cx="26" cy="20" r="2.8" stroke="#172443" fill="#b9acff"/>'],
  circuit: ['#c8ff6f','#12dfb3', () => outlined('M3 3 21 12 18 15 23 20 20 23 14 17 10 21Z','#162439') +
    '<path d="M6 6 17 12 13 13 11 17Z" fill="url(#g)"/><path d="M18 17 23 22H28M11 21V26H16" stroke="#203448" stroke-width="3.4" fill="none"/><path d="M18 17 23 22H28M11 21V26H16" stroke="#87ff8c" stroke-width="1.4" fill="none"/><g fill="#86faaf" stroke="#173643"><circle cx="27" cy="22" r="2.5"/><circle cx="16" cy="26" r="2.5"/></g>'],
  blade: ['#cde6fa','#65769e', () => outlined('M3 3 28 14 16 16 10 28Z','#101622') +
    '<path fill="url(#g)" d="M5 5 25 14 15 14Z"/><path fill="#fff" d="M5 6 13 16 10 22Z"/>' +
    '<path d="M18 18 26 25" stroke="#253249" stroke-width="4"/><path d="M18 18 26 25" stroke="#b6e8ff" stroke-width="1.5"/>'],
  racer: ['#ffbd62','#ff334b', () => outlined('M3 3 28 14 20 15 25 21 15 17 13 27Z') +
    '<path d="M6 6 23 14 15 13 14 22Z" fill="#3d1926"/><path d="M6 6 17 13 14 13Z" fill="#fff5ce"/><path stroke="white" stroke-width="3.6" d="M18 21 24 27"/><path stroke="#fb483a" stroke-width="2" d="M18 21 24 27"/>'],
  comet: ['#e395ff','#7542ff', () => outlined('M3 3 24 9 15 14 10 24Z') +
    '<path d="M7 6 17 10 13 11 10 15Z" fill="#feeaff"/>' +
    outlined('M22 14 24 20 30 22 24 24 22 30 20 24 14 22 20 20Z','#b07bff') +
    '<path fill="white" d="M22 18 23 21 26 22 23 23 22 26 21 23 18 22 21 21Z"/>']
};

function svg(start, end, drawing) {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${CURSOR_SIZE}" height="${CURSOR_SIZE}" viewBox="0 0 32 32" stroke-linejoin="round" stroke-linecap="round">` +
    '<defs><linearGradient id="g" x2=".75" y2="1"><stop stop-color="' + start + '"/><stop offset="1" stop-color="' + end + '"/></linearGradient></defs>' +
    drawing + '</svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(source);
}

// Hotspots are in CSS pixels. The drawings keep the 32-unit design grid
// so the outline has the same weight as the matching arrow.
const clicks = {
  jade: {
    tipY: 2,
    draw: () => outlined('M16 3C12 8 5 10 6 18Q7 25 14.5 25V29H17.5V25Q25 25 26 18C27 10 20 8 16 3Z') +
      '<path d="M16 6Q4 17 15 23Z" fill="#e3fff5"/>' +
      '<path d="M16 10V27M11 15 16 20 21 15" fill="none" stroke="#037b69" stroke-width="1.9"/>'
  },
  lilac: {
    tipY: 2,
    draw: () => outlined('M13 12H19V26Q16 31 13 26Z') +
      '<path d="M15 19v6" stroke="white" stroke-width="1.5"/>' +
      outlined('M16 3Q18 9 25 11 18 13 16 19 14 13 7 11 14 9 16 3Z','#ffdf79') +
      '<path d="M6 18v5m-2-2.5h4M26 18v5m-2-2.5h4" stroke="#b48aff" stroke-width="2.4"/>'
  },
  amber: {
    tipY: 2,
    draw: () => outlined('M16 3 27 12 24 21 16 29 8 21 5 12Z') +
      '<path fill="#fff9d9" d="M16 5 11 14 7 12Z"/><path fill="#ff8708" d="M25 12 21 14 16 26 23 20Z"/>' +
      '<path fill="#fff1b2" d="M16 5 20 14 16 21 12 14Z"/><path d="M6 12 12 14 16 26 20 14 26 12" stroke="#87410a" stroke-width="1.2" fill="none"/>'
  },
  cat: {
    tipY: 3,
    draw: () => outlined('M9 29V22C1 17 1 8 8 9 7 3 13 1 16 5 19 1 25 3 24 9 31 8 31 17 23 22V29Z') +
      '<path d="M7 13l.5 1M12 7v1.5M20 7v1.5M25 13l-.5 1" stroke="#fff9e8" stroke-width="4.2"/>' +
      '<path d="M16 21C5 16 12 11 16 15 20 11 27 16 16 21Z" fill="#fff9e8"/>' +
      '<path d="M10 24h3m9 0h-3" stroke="#a35128" stroke-width="2"/>'
  },
  bunny: {
    tipY: 8,
    draw: () => outlined('M8 14C4 0 14-1 14 12H18C18-1 28 0 24 14 31 20 26 29 16 29S1 20 8 14Z','#fff8fb') +
      '<path d="M10 6 11 12M22 6 21 12" stroke="#ff8db7" stroke-width="2.7"/>' +
      '<path d="M12 20v1m8-1v1M15 23l1 1 1-1" fill="none" stroke="#492b47" stroke-width="2"/>' +
      '<path d="M8 23h1m14 0h1" stroke="#ff8db7" stroke-width="2.5"/>'
  },
  paw: {
    tipY: 4,
    draw: () => outlined('M6 20C0 16 3 9 8 11 7 4 13 2 16 6 19 2 25 4 24 11 29 9 32 16 26 20 28 27 22 30 16 27 10 30 4 27 6 20Z','#fff2f6') +
      '<g fill="#ff6094"><ellipse cx="7" cy="16" rx="2.5" ry="3"/><ellipse cx="12.5" cy="10" rx="2.7" ry="3.6"/>' +
      '<ellipse cx="19.5" cy="10" rx="2.7" ry="3.6"/><ellipse cx="25" cy="16" rx="2.5" ry="3"/>' +
      '<path d="M16 25C3 19 12 13 16 17 20 13 29 19 16 25Z"/></g>'
  },
  prism: {
    tipY: 2,
    draw: () => outlined('M16 3 22 11 19 26 16 29 13 26 10 11Z') +
      '<path d="M16 5 16 14 11 11Z" fill="white"/><path d="M16 14 21 11 18 25 16 27Z" fill="#154ab9"/>' +
      outlined('M10 25 8 14 3 12 4 20ZM22 25 24 14 29 12 28 20Z','#77eaff')
  },
  orbit: {
    tipY: 11,
    draw: () => outlined('M6 16a10 10 0 1 0 20 0 10 10 0 1 0-20 0Z','#182441') +
      '<ellipse cx="16" cy="16" rx="14.5" ry="5.8" fill="none" stroke="#7de9ff" stroke-width="2.1"/>' +
      '<circle cx="16" cy="16" r="3.6" fill="white" stroke="#718aff" stroke-width="2"/><circle cx="16" cy="5" r="3" fill="#b997ff" stroke="#182441" stroke-width="1.4"/>'
  },
  circuit: {
    tipY: 2,
    draw: () => outlined('M16 3 28 15H20V20H12V15H4Z','#122a36') +
      '<path fill="url(#g)" d="M16 6 23 13H18V18H14V13H9Z"/>' +
      '<path d="M4 24H12L16 17 20 24H28" stroke="#152a38" stroke-width="4.6" fill="none"/>' +
      '<path d="M4 24H12L16 17 20 24H28" stroke="#51ffbe" stroke-width="2.2" fill="none"/>' +
      '<g fill="#deff90" stroke="#152a38" stroke-width="1.3"><circle cx="5" cy="24" r="2.7"/><circle cx="27" cy="24" r="2.7"/></g>'
  },
  blade: {
    tipY: 2,
    draw: () => outlined('M16 3 21 11 19 21 25 18 22 24 18 25 18 29H14V25L10 24 7 18 13 21 11 11Z','#141c2d') +
      '<path d="M16 6 19.5 12 16 22 12.5 12Z" fill="url(#g)"/>' +
      '<path d="M16 6V22L13 12Z" fill="#edf8ff"/><path stroke="#81caff" stroke-width="1.5" d="M11 22 16 24 21 22" fill="none"/>'
  },
  racer: {
    tipY: 2,
    draw: () => outlined('M16 3Q21 9 21 15L25 11C31 21 24 29 16 29S1 21 7 11L11 15Q11 9 16 3Z') +
      '<path d="M16 11Q13 18 10 19Q10 26 16 27Q22 26 22 19Q19 18 16 11Z" fill="#ffda63"/>' +
      '<path d="M16 18Q11 25 16 26Q21 25 16 18Z" fill="#fffdeb"/>'
  },
  comet: {
    tipY: 2,
    draw: () => outlined('M8 13 24 13 22 25 19 21 16 29 13 21 10 25Z') +
      '<path d="M16 15v8" stroke="white" stroke-width="1.8"/>' +
      outlined('M16 3 19 9 27 10 21 15 22 21 16 18 10 21 11 15 5 10 13 9Z') +
      '<path d="M16 8 17.5 11 21 12 17.5 13.5 16 17 14.5 13.5 11 12 14.5 11Z" fill="#fff3a3"/>'
  }
};

// Keep the centre of the I-beam clear for positioning; vary only the crown.
const textCaps = {
  jade: 'L9 6V3L16 5 23 3V6',
  lilac: 'L8 7 13 5 16 2 19 5 24 7 19 8',
  amber: 'L9 6 12 3H20L23 6',
  cat: 'L9 8 9 2 14 5H18L23 2V8',
  bunny: 'C6 10 10-4 15 6H17C22-4 26 10 17.5 9',
  paw: 'C6 12 7 3 12 6C12 1 20 1 20 6C25 3 26 12 17.5 9',
  prism: 'L8 4 14 5 16 2 18 5 24 4',
  orbit: 'C2 11 9 4 16 4S30 8 17.5 9',
  circuit: 'H10V3H13V6H19V3H22V9',
  blade: 'L7 3 16 5 25 3 21 8',
  racer: 'L8 7 11 3H17L15 6 24 3 21 8',
  comet: 'L10 10 12 7 8 5 14 5 16 2 18 5 24 5 20 7 22 10'
};

function textBeam(id) {
  return outlined('M14.5 9' + textCaps[id] + 'L17.5 9V24L22 25V28L16 27 10 28V25L14.5 24Z');
}

// The themed rim varies, but the prohibition sign stays readable at 22 DIP.
const disabledRims = {
  jade: 'M16 2C12 6 4 7 4 17A12 12 0 0 0 28 17C28 7 20 6 16 2Z',
  lilac: 'M16 2Q19 6 26 6Q26 13 30 16Q26 19 26 26Q19 26 16 30Q13 26 6 26Q6 19 2 16Q6 13 6 6Q13 6 16 2Z',
  amber: 'M16 2 27 8 29 19 22 28H10L3 19 5 8Z',
  cat: 'M4 3 11 7Q16 5 21 7L28 3V17C28 32 4 32 4 17Z',
  bunny: 'M6 10C2 0 12-2 14 6H18C20-2 30 0 26 10C34 34-2 34 6 10Z',
  paw: 'M4 20Q0 9 8 10Q8 0 16 6Q24 0 24 10Q32 9 28 20Q27 31 16 28Q5 31 4 20Z',
  prism: 'M16 2 25 7 30 16 25 25 16 30 7 25 2 16 7 7Z',
  orbit: 'M5 12A11.7 11.7 0 0 1 27 12Q34 16 27 20A11.7 11.7 0 0 1 5 20Q-2 16 5 12Z',
  circuit: 'M10 4H22V7H26V11H29V21H26V25H22V28H10V25H6V21H3V11H6V7H10Z',
  blade: 'M16 2 28 7 26 22 16 30 6 22 4 7Z',
  racer: 'M16 2 22 8 26 5C35 36-3 36 6 5L10 8Z',
  comet: 'M16 2 22 8 30 11 26 19 25 28 16 26 7 28 6 19 2 11 10 8Z'
};

function disabledBadge(id) {
  return outlined(disabledRims[id]) +
    '<circle cx="16" cy="16" r="8.2" fill="#142033"/>' +
    '<path d="M10 10 22 22" stroke="url(#g)" stroke-width="3.6"/>';
}

export function hasArtwork(id) {
  return typeof id === 'string' && Object.hasOwn(designs, id);
}

export function cursorArtwork(id) {
  if (!hasArtwork(id)) return null;
  if (!cache.has(id)) {
    const [start, end, draw] = designs[id];
    const arrow = svg(start, end, draw());
    const hand = svg(start, end, clicks[id].draw());
    const text = svg(start, end, textBeam(id));
    const disabled = svg(start, end, disabledBadge(id));
    const centre = CURSOR_SIZE / 2;
    const handHotspot = [centre, clicks[id].tipY];
    const arrowHotspot = [2, 2];
    cache.set(id, {
      arrow, hand, text, disabled, handHotspot, arrowHotspot, start, end,
      arrowCss: 'url("' + arrow + '") ' + arrowHotspot.join(' ') + ', auto',
      handCss: 'url("' + hand + '") ' + handHotspot.join(' ') + ', pointer',
      textCss: 'url("' + text + '") ' + centre + ' ' + centre + ', text',
      disabledCss: 'url("' + disabled + '") ' + centre + ' ' + centre + ', not-allowed'
    });
  }
  return cache.get(id);
}
