const storageKey = 'adb-workbench.task-canvas.v1';

function layouts() {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(data)) return data.filter(item => typeof item?.id === 'string' && Array.isArray(item.offsets));
  } catch { /* Private storage may be unavailable. */ }
  return [];
}

export function loadOffsets(id) {
  const entries = layouts().find(item => item.id === id)?.offsets || [];
  return new Map(entries.filter(pair => Array.isArray(pair) && typeof pair[0] === 'string' &&
    Number.isFinite(pair[1]?.x) && Number.isFinite(pair[1]?.y) &&
    Math.abs(pair[1].x) <= 1e6 && Math.abs(pair[1].y) <= 1e6));
}

// Only stable identifiers and numeric offsets. Script parameters and labels never enter this cache.
export function saveOffsets(id, offsets) {
  if (!id) return;
  const records = layouts().filter(item => item.id !== id);
  if (offsets.size) records.unshift({id, offsets: [...offsets].slice(-500)});
  try { localStorage.setItem(storageKey, JSON.stringify(records.slice(0, 24))); }
  catch { /* Layout changes are still usable during the session. */ }
}

// Coordinates are in canvas units. x is the horizontal centre, y the top edge.
// The task's step order (not the positions) determines the execution lanes.
const gap = 60, height = 76;
const pill = { x: 0, w: 100, h: 32 };
export const footer = 50;

const overlaps = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 12 &&
  a.y < b.y + b.h + 32 && b.y < a.y + a.h + 32;

export const loopHeader = 36;
const loopInset = 18;

export function taskLayout(steps, offsets = new Map()) {
  const start = { ...pill, id: null, y: 0, loops:[] };
  const lanes = [[start]], byId = new Map([[null, start]]);
  const loops = [], open = [];
  let y = start.h;

  // Crossing boundaries reserve space once, regardless of the number of passes.
  // The connector's + sits outside both exiting and entering group headings.
  function advance(path, index) {
    let same = 0;
    while (same < open.length && open[same].id === path[same]?.id) same++;
    const changed = same !== open.length || same !== path.length;
    while (open.length > same) {
      const frame = open.pop();
      y += 21;
      frame.h = y - frame.y;
      frame.last = index-1;
    }
    const joinParent = open.at(-1)?.id ?? null;
    const joinY = changed ? y+gap/2 : undefined;
    y += steps.length ? gap : 126;
    for (let depth=same;depth<path.length;depth++) {
      const config=path[depth];
      const frame={config, id:config.id, depth, number:loops.length+1, first:index, x:0, y, w:0};
      loops.push(frame);
      open.push(frame);
      y += loopHeader+25;
    }
    return {joinParent,joinY,loops:open.slice()};
  }

  for (let i = 0; i < steps.length;) {
    const count = steps[i].flow?.parallel && steps[i+1] ? 2 : 1;
    const shape = advance(steps[i].loops || [],i);
    const width = count === 1 ? 288 : 458;
    for (const group of open) {
      group.w = Math.max(group.w,width+2*loopInset*(open.length-group.depth));
    }
    const lane = [];
    for (let col = 0; col < count; col++, i++) {
      const id = steps[i].id;
      const x = count === 1 ? 0 : col ? 122 : -122;
      const node = { ...shape, id, index: i, x, y, baseX: x, baseY: y, parallel: count === 2, w: count === 1 ? 288 : 214, h: height };
      lane.push(node);
      byId.set(id, node);
    }
    lanes.push(lane);
    y += height;
  }
  const end = { ...pill, ...advance([], steps.length), y };
  lanes.push([end]);
  const nodes = lanes.flat();
  // A restored visual offset must never make a step look like it belongs to a different loop.
  for (const [id, delta] of offsets) {
    const node = byId.get(id);
    if (node?.index === undefined) continue;
    const moved = { ...node, x: node.baseX + delta.x, y: node.baseY + delta.y };
    if (loops.some(group=>node.loops.includes(group)
      ? Math.abs(moved.x)+moved.w/2>group.w/2-6 || moved.y<group.y+loopHeader+12 || moved.y+moved.h>group.y+group.h-12
      : Math.abs(moved.x)<(moved.w+group.w)/2+8 && moved.y<group.y+group.h+12 && group.y<moved.y+moved.h+12)) continue;
    if (!nodes.some(other => node !== other && overlaps(moved, other))) Object.assign(node, moved);
  }
  const bounds = { left: -50, top: 0, right: 50, bottom: y + end.h };
  for (const node of [...nodes,...loops]) {
    bounds.left = Math.min(bounds.left, node.x - node.w / 2);
    bounds.right = Math.max(bounds.right, node.x + node.w / 2);
    bounds.top = Math.min(bounds.top, node.y);
    bounds.bottom = Math.max(bounds.bottom, node.y + node.h);
  }
  return { start, end, lanes, byId, nodes, bounds, loops };
}

export function limitView(view, size, bounds) {
  const { scale } = view;
  const clamp = (value, start, end, length) =>
    Math.max(50 - end * scale, Math.min(length - 50 - start * scale, value));
  return { scale, x: clamp(view.x, bounds.left, bounds.right, size.w),
    y: clamp(view.y, bounds.top, bounds.bottom, size.h - footer) };
}

// Unlike grab-panning, wheel browsing should stop with a full page of context.
export function scrollView(view, size, bounds, dx, dy) {
  const scroll = (origin, delta, first, last, span) => {
    if (!delta) return origin;
    const near=14 - first * view.scale;
    const far=span - 14 - last * view.scale;
    return far > near ? (far + near) / 2 : Math.min(near, Math.max(far,origin - delta));
  };
  return { ...view, x:scroll(view.x,dx,bounds.left,bounds.right,size.w),
    y:scroll(view.y,dy,bounds.top,bounds.bottom,size.h-footer) };
}

export function frameView(size, bounds, fit) {
  const w = size.w - 48, h = size.h - footer - 28;
  const width = bounds.right - bounds.left, fullHeight = bounds.bottom - bounds.top;
  // First open shows as many whole steps as possible without shrinking text too far.
  const rows = Math.max(1, Math.floor((h / .87 - pill.h) / (height + gap)));
  const target = fit || h / fullHeight >= .87 ? fullHeight : pill.h + rows * (height + gap);
  const scale = Math.max(fit ? .2 : .68, Math.min(1, w / width, h / target));
  return {
    x: Math.round((size.w - (bounds.left + bounds.right) * scale) / 2),
    y: Math.round(14 - bounds.top * scale + Math.max(0, h - fullHeight * scale) / 2), scale,
  };
}

export function zoomView(view, anchor, requested) {
  const scale = Math.min(1.75, Math.max(.2, requested));
  return { x: anchor.x - (anchor.x - view.x) * scale / view.scale,
    y: anchor.y - (anchor.y - view.y) * scale / view.scale, scale };
}

export function revealNode(view, size, node) {
  const padding = 20;
  const offset = (a,b,limit) => a < padding ? padding - a : Math.min(0, limit - padding - b);
  const x = view.x + (node.x - node.w/2) * view.scale, y = view.y + node.y * view.scale;
  return { ...view,
    x: view.x + offset(x, x + node.w * view.scale, size.w),
    y: view.y + offset(y, y + node.h * view.scale, size.h - footer) };
}

const center = row => row.length === 1 ? row[0].x : (row[0].x + row[1].x) / 2;
export function joinPoint(from, to) {
  const bottom = Math.max(...from.map(n => n.y + n.h));
  const top = Math.min(...to.map(n => n.y));
  const y = to[0].joinY ?? (top + bottom) / 2;
  if (top - bottom >= 48) return { x: (center(from) + center(to)) / 2, y };
  // A backward edge runs around, rather than through, its endpoint cards.
  return { x: Math.max(...[...from, ...to].map(n => n.x + n.w/2)) + 34, y, reverse: true };
}

export function nearestSlot(lanes, point) {
  let nearest, distance = Infinity;
  for (let i = 1; i < lanes.length; i++) {
    const from = lanes[i-1], join = joinPoint(from, lanes[i]);
    const d = Math.hypot(point.x - join.x, point.y - join.y);
    if (d < distance) {
      distance = d;
      nearest = from.at(-1).id;
    }
  }
  return nearest;
}

// Slots lie between *whole* lanes. A pointer in a loop's inset inserts in
// that scope; it cannot land between a parallel pair or inside a child loop.
export function loopSlot(model, point, movingId, leave = false) {
  const moving = model.byId.get(movingId);
  const inside = group => Math.abs(point.x - group.x) <= group.w/2 &&
    point.y >= group.y && point.y <= group.y + group.h;
  const group = leave ? moving?.loops.at(-2) : model.loops.findLast(inside);
  const parent = group?.id ?? null;
  if (moving && (moving.loops.at(-1)?.id ?? null) === parent) return null;
  let distance = Infinity, afterId = null;
  function consider(id,x,y) {
    const d = Math.hypot(point.x-x,point.y-y);
    if (d < distance) {
      distance=d;
      afterId=id;
    }
  }
  if (group) {
    consider(model.nodes[group.first].id,0,group.y+loopHeader);
    consider(model.nodes[group.last+1].id,0,group.y+group.h);
  }
  for (let i=1;i<model.lanes.length;i++) {
    const from=model.lanes[i-1], to=model.lanes[i];
    if (to[0].joinParent!==parent) continue;
    const join=joinPoint(from,to);
    consider(from.at(-1).id,join.x,join.y);
  }
  if (leave && moving) afterId=model.nodes[moving.loops.at(-1).last + 1].id;
  if (moving && afterId === moving.id) afterId=model.nodes[moving.index].id;
  return { loopId:parent, afterId, number:group?.number };
}

export function selectedByBox(model, rect) {
  return model.nodes.filter(node => node.index!==undefined && node.x + node.w/2 >= rect.x &&
    node.x - node.w/2 <= rect.x + rect.w && node.y + node.h >= rect.y && node.y <= rect.y + rect.h)
    .map(node=>node.id);
}

export function contiguousSelection(model, ids) {
  const indexes = ids.map(id=>model.byId.get(id)?.index);
  return indexes.length>0 && indexes.every((index,i)=>index!==undefined && (!i || indexes[i-1]+1===index));
}
