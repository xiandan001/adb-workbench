export const W=160,H=90;
export const sources=['camera','capture','screen'];
const bounded=(n,min,max)=>Number.isFinite(n) && n>=min && n<=max;
function validBox([x,y,w,h]) {
  return bounded(x,0,99) && bounded(y,0,99) && bounded(w,1,100-x) && bounded(h,1,100-y);
}
export function normalizeDisplay(input) {
  const {x,y,width,height,mask,rotation,exposure,uncertaintyMs,dynamic,freezeMs}=input;
  if (!validBox([x,y,width,height]) || width<15 || height<15 || !Array.isArray(mask) ||
      mask.length && (mask.length!==4 || !validBox(mask)) || ![0,90,180,270].includes(rotation) || !bounded(exposure,-2,2) ||
      !bounded(uncertaintyMs,0,5000) || typeof dynamic!=='boolean' || !bounded(freezeMs,2000,120000)) throw Error('calibration');
  return {x,y,width,height,mask:[...mask],rotation,exposure,uncertaintyMs,dynamic,freezeMs};
}
function region(config) {
  const {x,y,width,height,mask}=config;
  const [mx,my,mw,mh]=mask;
  return (col,row)=>{
    const a=col*100/W,b=row*100/H;
    return a>=x && a<x+width && b>=y && b<y+height && !(mask.length && a>=mx && a<mx+mw && b>=my && b<my+mh);
  };
}
function pixelsOf(input) {
  if(!(input instanceof Uint8Array) || input.length!==W*H) throw Error('frame');
  return input;
}
export function maskPixels(input,config) {
  const pixels=pixelsOf(input).slice(),inside=region(config);
  for(let i=0;i<pixels.length;i++) if(!inside(i%W,Math.floor(i/W))) pixels[i]=0;
  return pixels;
}
// Observe the top neutral strip only as a scalar. Never transmit its pixels.
export function staticLight(input) {
  const pixels=pixelsOf(input);
  let sum=0;
  for(let i=0;i<W*5;i++) sum+=pixels[i];
  return sum/(W*5);
}
function measure(config,input,previous) {
  const pixels=maskPixels(input,config),inside=region(config);
  let count=0,total=0,diff=0,edges=0;
  for(let i=0;i<pixels.length;i++) {
    const x=i%W,y=Math.floor(i/W);
    if(!inside(x,y))continue;
    count++;total+=pixels[i];
    if(previous) diff+=Math.abs(pixels[i]-previous[i]);
    if(x && inside(x-1,y) && Math.abs(pixels[i]-pixels[i-1])>=80) edges++;
    if(y && inside(x,y-1) && Math.abs(pixels[i]-pixels[i-W])>=80) edges++;
  }
  if(count<180)throw Error('calibration');
  return {pixels,brightness:total/count,edges:edges/(count*2),difference:previous?diff/count:null};
}

export function calibrate(source,config,pixels,reference=staticLight(pixels)) {
  const settings=normalizeDisplay(config);
  const {brightness,edges}=measure(settings,pixels);
  if(!sources.includes(source) || brightness<35 || brightness>247 || !bounded(reference,0,255) ||
      source==='camera' && (settings.y<6 || reference<25 || reference>240)) throw Error('calibration');
  return {version:1,source,settings,brightness,edges,reference};
}

export function observe(profile,frame,previous) {
  const {source,settings}=profile,{at}=frame;
  if(!Number.isFinite(at) || previous && at<=previous.at) throw Error('time');
  const prior=previous && at-previous.at<=3000 ? previous : null;
  const base={source,at,uncertaintyMs:settings.uncertaintyMs};
  if(frame.signal===false) return {...base,status:'no-signal',confidence:0,frames:1,durationMs:0};
  const {pixels,brightness,difference,edges}=measure(settings,frame.pixels,prior?.pixels);
  const reference=frame.reference ?? staticLight(frame.pixels);
  const ratio=brightness/profile.brightness;
  const motion=difference===null || difference>2 || !prior?.pixels;
  const since=motion ? at : prior.stillSince;
  let condition='normal';
  if(source==='camera' && reference<profile.reference*0.45) condition='occluded';
  else if(frame.changed || !bounded(reference,0,255) || source==='camera' && Math.abs(reference-profile.reference)>50) condition='calibration';
  else if(ratio<0.08) condition='black';
  else if(edges>Math.max(0.32,profile.edges*2.5)) condition='noise';
  else if(ratio<0.48) condition='dim';
  else if(settings.dynamic && at-since>=settings.freezeMs) condition='freeze';
  const frames=prior?.condition===condition ? prior.frames+1 : 1;
  const firstAt=frames===1 ? at : prior.firstAt;
  const pending=['black','dim','noise'].includes(condition) && frames<3;
  const status=pending?'pending':condition;
  const confidence=['occluded','calibration','pending'].includes(status)?0.25:status==='dim'?0.73:status==='freeze'?0.82:0.9;
  return {...base,status,condition,confidence,brightness:Math.round(brightness),difference:difference===null?null:Math.round(difference*10)/10,
    frames,firstAt,stillSince:since,durationMs:at-(status==='freeze'?since:firstAt),pixels};
}

export function jointVerdict({camera,screen,capture}) {
  if(!camera || camera.confidence<0.7) return 'unverified';
  const secondary=[screen,capture].filter(row=>row?.confidence>=0.7);
  if(secondary.some(row=>Math.abs(row.at-camera.at)+row.uncertaintyMs+camera.uncertaintyMs>2000))return 'unaligned';
  if(camera.status!=='normal' && secondary.some(row=>row.status==='normal'))return 'physical-path';
  if(camera.status==='normal')return 'observed';
  return 'inspect';
}
