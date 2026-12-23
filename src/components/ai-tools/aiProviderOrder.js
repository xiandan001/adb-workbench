const storageKey = 'ai.provider-view.v1';

export function readProviderOrder() {
  try {
    const saved=JSON.parse(localStorage.getItem(storageKey));
    if ([saved?.ids,saved?.favorites].every(list=>Array.isArray(list) && list.every(id=>typeof id==='string'))) return saved;
  } catch { /* Local view settings are optional. */ }
  return {ids:[],favorites:[]};
}
export function writeProviderOrder(order) {
  try { localStorage.setItem(storageKey,JSON.stringify(order)); return true; }
  catch { return false; }
}

export function orderProviders(rows, order, currentId, activeId) {
  const rank = new Map(order.ids.map((id,i)=>[id,i]));
  const pins = new Set(order.favorites);
  const tier = id => id===currentId?0:id===activeId?1:pins.has(id)?2:3;
  return rows.slice().sort((a,b)=>tier(a.id)-tier(b.id) ||
    (rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity));
}

export function updateProviderOrder(rows, order, id, move) {
  const ids = rows.map(row=>row.id);
  const selected = new Set(order.favorites.filter(key=>ids.includes(key)));
  if (!ids.includes(id)) return order;
  if (move==='pin') {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
  } else {
    const at = ids.indexOf(id), end = at+move;
    if (!ids[end] || selected.has(id)!==selected.has(ids[end])) return order;
    [ids[at],ids[end]]=[ids[end],ids[at]];
  }
  return {ids,favorites:[...selected]};
}
