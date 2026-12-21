const assumed = 280;
const ahead = 8;

// Fenwick tree: variable-height rows update or locate a pixel in O(log n).
// Unvisited rows consume just a height estimate, not a React subtree.
export function historyIndex(length) {
  const tree = new Float64Array(length+1);
  const sizes = new Float64Array(length).fill(assumed);
  for (let i=1;i<=length;i++) tree[i]=(i&-i)*assumed;
  function offset(count) {
    let sum=0;
    for(let n=Math.min(length,count);n>0;n-=n&-n)sum+=tree[n];
    return sum;
  }
  function measure(index,height) {
    if(!Number.isInteger(index)||index<0||index>=length||!Number.isFinite(height)||height<=0)return;
    const delta=height-sizes[index];
    if(!delta)return;
    sizes[index]=height;
    for(let n=index+1;n<=length;n+=n&-n)tree[n]+=delta;
  }
  function locate(y) {
    let index=0;
    for(let bit=2**Math.floor(Math.log2(length));bit>=1;bit/=2) {
      const next=index+bit;
      if(next<=length && tree[next]<=y){index=next;y-=tree[next];}
    }
    return Math.min(index,length-1);
  }
  function centered(first,last=first) {
    const count=Math.min(length,Math.max(24,Math.min(48,last-first+1+2*ahead)));
    const start=Math.min(length-count,Math.max(0,first-ahead));
    return {start,end:start+count};
  }
  function next(top,height,current) {
    const first=locate(top),last=locate(top+height);
    // Avoid updating React on each scroll tick or each row boundary.
    if((current.start===0||first-current.start>=4)&&(current.end===length||current.end-last>=4))return current;
    return centered(first,last);
  }
  return {length,offset,locate,measure,centered,next};
}

export function bindHistoryWindow(panel,root,index,range,update) {
  if(!root||!panel)return;
  const leading=root.firstElementChild,trailing=root.lastElementChild;
  let pending=0,closed=false;
  const scroll=()=>{
    if(pending||closed||!panel.clientHeight)return;
    pending=requestAnimationFrame(()=>{
      pending=0;
      if(closed||!panel.clientHeight)return;
      const next=index.next(panel.scrollTop-root.offsetTop,panel.clientHeight,range);
      if(next!==range)update(next);
    });
  };
  const measure=rows=>{
    if(closed||!panel.clientHeight)return;
    const top=panel.scrollTop;
    const local=top-root.offsetTop;
    const anchor=local>=index.offset(index.length)?index.length:index.locate(local);
    const old=index.offset(anchor);
    for(const {target,blockSize} of rows) index.measure(+target.dataset.historyIndex,blockSize);
    leading.style.height=index.offset(range.start)+'px';
    trailing.style.height=(index.offset(index.length)-index.offset(range.end))+'px';
    const delta=index.offset(anchor)-old;
    if(delta)panel.scrollTop=top+delta;
    scroll();
  };
  const observer=new ResizeObserver(entries=>measure(entries.filter(row=>row.target!==panel)
    .map(row=>({target:row.target,blockSize:row.borderBoxSize?.[0]?.blockSize??row.target.getBoundingClientRect().height}))));
  const rows=Array.from(root.querySelectorAll(':scope > [data-history-index]'));
  for(const row of rows)observer.observe(row);
  observer.observe(panel);
  // Correct geometry before paint, while all reads precede the spacer writes.
  measure(rows.map(target=>({target,blockSize:target.getBoundingClientRect().height})));
  panel.addEventListener('scroll',scroll,{passive:true});
  return ()=>{
    closed=true;
    if(pending)cancelAnimationFrame(pending);
    observer.disconnect();
    panel.removeEventListener('scroll',scroll);
  };
}
