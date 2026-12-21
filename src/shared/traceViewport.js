export function viewport(range,center,width){
  const span=Math.min(range.endMs-range.startMs,Math.max(.01,width));
  const startMs=Math.min(range.endMs-span,Math.max(range.startMs,center-span/2));
  return {startMs,endMs:startMs+span};
}
export function zoomAt(range,window,fraction,scale){
  const width=window.endMs-window.startMs;
  const anchor=window.startMs+width*fraction;
  return viewport(range,anchor+width*scale*(.5-fraction),width*scale);
}
export function focusWindow(range,point){
  if(!Number.isFinite(point?.startMs))return range;
  const end=Number.isFinite(point.endMs)?point.endMs:point.startMs;
  return viewport(range,(point.startMs+end)/2,Math.max(16,(end-point.startMs)*2));
}
export function toLanes(rows,pinned=[]){
  const map=new Map();
  for(const row of rows){
    if(!map.has(row.lane))map.set(row.lane,[]);
    map.get(row.lane).push(row);
  }
  return [...map].map(([name,items])=>({name,items,pinned:pinned.includes(name)}))
    .sort((a,b)=>Number(b.pinned)-Number(a.pinned));
}
