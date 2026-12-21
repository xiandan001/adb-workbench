function luminance(data, i) { return (data[i] * 54 + data[i + 1] * 183 + data[i + 2] * 19) / 256; }
export function inspectPixels(a, b, width, height, masks = [], tolerance = 28) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      width*height>4000000 || a.length !== width*height*4 || a.length !== b.length) throw Error('pixels');
  const ignore = new Uint8Array(width*height);
  for (const mask of masks) {
    const start=Math.max(0,Math.floor(mask.top*height)),end=Math.min(height,Math.ceil(mask.bottom*height));
    for(let y=start;y<end;y++)ignore.fill(1,y*width+Math.max(0,Math.floor(mask.left*width)),y*width+Math.min(width,Math.ceil(mask.right*width)));
  }
  const heat = new Uint8ClampedArray(b.length);
  const cols=12, rows=8, changed=new Uint32Array(cols*rows),area=new Uint32Array(cols*rows);
  let count=0,total=0,black=0,priorBlack=0,intensity=0,edges=0,priorEdges=0;
  for (let i=0;i<b.length;i+=4) {
    const p=i/4, x=p%width, y=Math.floor(p/width);
    if (ignore[p]) continue;
    total++;
    const tile=Math.floor(y*rows/height)*cols + Math.floor(x*cols/width);
    area[tile]++;
    const luma=luminance(b,i),prior=luminance(a,i);
    black+=Number(luma<10); priorBlack+=Number(prior<10);intensity+=luma;
    if(x>0&&!ignore[p-1]){edges+=Number(Math.abs(luma-luminance(b,i-4))>72);priorEdges+=Number(Math.abs(prior-luminance(a,i-4))>72);}
    if (Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]),Math.abs(a[i+3]-b[i+3]))>tolerance) {
      count++;
      heat[i]=255;heat[i+1]=65;heat[i+2]=43;heat[i+3]=188;
      changed[tile]++;
    }
  }
  const regions = Array.from(changed,(pixels,i)=>({left:(i%cols)/cols,top:Math.floor(i/cols)/rows,width:1/cols,height:1/rows,
    fraction:area[i]?pixels/area[i]:0})).filter(region=>region.fraction>.05).sort((a,b)=>b.fraction-a.fraction);
  return {total,count,heat,regions,brightness:total?intensity/total:null,
    black:!!total&&black/total>.98,priorBlack:!!total&&priorBlack/total>.98,
    noise:!!total&&edges/total>.25&&edges>priorEdges*2};
}

export function compareLayout(first, last) {
  if (!first?.length || !last?.length) return null;
  const index=nodes=>{
    const set=new Map();
    for(const row of nodes)set.set(row.id,set.has(row.id)?null:row);
    return set;
  };
  const a=index(first),b=index(last);
  const notes=[];
  for(const [id, item] of a){
    if(!item)continue;
    if(!b.has(id)){notes.push({id,code:'missing'});continue;}
    const peer=b.get(id);
    if(!peer)continue;
    if(Math.abs(item.x-peer.x)>.02||Math.abs(item.y-peer.y)>.02)notes.push({id,code:'moved'});
    if(peer.truncated&&!item.truncated)notes.push({id,code:'truncated'});
    if(item.length>0 && !peer.length)notes.push({id,code:'empty'});
  }
  return notes;
}
