// A sample contributes its weight to every parent, but only once to its leaf.
export function flameTree(rows){
  const node=label=>({label,value:0,self:0,children:new Map()});
  const root=node('');
  for(const row of rows){
    if(!Array.isArray(row.stack)||!row.stack.length||!Number.isFinite(row.weight)||row.weight<=0)continue;
    let parent=root;
    parent.value+=row.weight;
    for(const part of row.stack){
      if(!parent.children.has(part))parent.children.set(part,node(part));
      parent=parent.children.get(part);parent.value+=row.weight;
    }
    parent.self+=row.weight;
  }
  return root;
}
export function flameBars(root,pixelWidth){
  const bars=[];
  function place(parent,left,width,depth,path){
    for(const child of [...parent.children.values()].sort((a,b)=>b.value-a.value)){
      const w=width*child.value/parent.value;
      if(w>=1){
        const next=[...path,child];
        bars.push({child,left,width:w,depth,path:next});
        place(child,left,w,depth+1,next);
      }
      left+=w;
    }
  }
  if(root.value)place(root,0,pixelWidth,0,[]);
  return bars;
}
