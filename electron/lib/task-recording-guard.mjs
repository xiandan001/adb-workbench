const credential=/(?:password|passcode|passwd|pwd|secret|access.?token|api.?key|one.?time.?code|verification.?code|(?:^|[_.:/-])(?:otp|pin)(?:$|[_.:/-])|密码|口令|验证码|密钥|私钥|动态码|银行卡|信用卡|校验码|暗証番号|パスワード|비밀번호)/i;

export function sensitiveText(text){
  const value=String(text||'').trim();
  return credential.test(value)||/^(?:\d[ -]?){4,8}$|^(?:\d[ -]?){13,19}$|^Bearer\s+|^eyJ[\w-]+\.[\w-]+\.|^(?:sk-|ghp_|github_pat_)|^[\w.+-]+@[\w.-]+\.\w+$/i.test(value)||
    (value.length>=20 && /^[A-Za-z0-9_-]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value));
}
export function privateNode(node){
  if(!node)return false;
  const attrs=node.attrs||node;
  const editable=/EditText|TextInput|TextField|TextArea/i.test(attrs.class||attrs.className);
  return attrs.password===true||attrs.password==='true'||attrs.isPassword===true||
    [attrs['resource-id'],attrs.resourceId,attrs['content-desc'],attrs.contentDesc,attrs.hint,attrs.inputType].some(v=>v&&credential.test(v))||
    (editable&&sensitiveText(attrs.text));
}

const validDim=n=>Number.isSafeInteger(n)&&n>1&&n<=32768;
export const validSize=size=>validDim(size?.width)&&validDim(size?.height);
export function normalizeRecording(raw){
  const info={};
  if(raw.guardedInput===true&&raw.type==='input')info.guardedInput=true;
  if(Object.hasOwn(raw,'gestureSource')&&['tap','longPress','swipe'].includes(raw.type)){
    const {width,height}=raw.gestureSource||{};
    // Keep invalid provenance visible to the execution guard. Never silently
    // fall back to literal coordinates when an imported basis is malformed.
    info.gestureSource=validSize(raw.gestureSource)?{width,height}:{width:0,height:0};
  }
  return info;
}

export function mapGesture(step,size) {
  const source=step.gestureSource;
  if(!source)return step;
  if(!validSize(source)||!validSize(size)||(source.width>source.height)!==(size.width>size.height))return null;
  const ratio=(source.width/source.height)/(size.width/size.height);
  if(ratio<.8||ratio>1.25)return null;
  const coordinate=(value,key)=>{
    if(!Number.isFinite(value)||value<0||value>=source[key])return null;
    return Math.round(value*(size[key]-1)/(source[key]-1));
  };
  const xy=point=>({x:coordinate(point?.x,'width'),y:coordinate(point?.y,'height')});
  const mapped={...step,...xy(step)};
  if(mapped.x==null||mapped.y==null)return null;
  if(step.type==='swipe'){
    if(step.points!=null&&!Array.isArray(step.points))return null;
    mapped.endX=coordinate(step.endX,'width');
    mapped.endY=coordinate(step.endY,'height');
    mapped.points=(step.points||[]).map(xy);
    if(mapped.endX==null||mapped.endY==null||mapped.points.some(p=>p.x==null||p.y==null))return null;
    if(mapped.points.length&&(mapped.points.length<2||mapped.points[0].x!==mapped.x||mapped.points[0].y!==mapped.y||
      mapped.points.at(-1).x!==mapped.endX||mapped.points.at(-1).y!==mapped.endY))return null;
  }
  return mapped;
}

function displaySize(width,height){
  const size={width:Number(width),height:Number(height)};
  if(validSize(size))return size;
}

export function readDisplay(text){
  // Input coordinates are already rotated in the default display's logical frame.
  const frames=String(text).split(/\r?\n/).filter(line=>line.includes('logicalFrame='));
  let viewport;
  for(const line of frames){
    if(!/\bdisplayId=0\b/.test(line)||/\b(?:isActive|valid)=(?:false|0|\[0\])/.test(line))continue;
    // Mixed or conflicting viewport reports need a separate window-manager check.
    if(line.match(/\bdisplayId=/g).length!==1)return;
    const frame=/logicalFrame=(?:\[|Rect\()\s*0,\s*0\s*[,-]\s*(\d+),\s*(\d+)\s*[\])]/.exec(line);
    if(!frame)return;
    const size=displaySize(frame[1],frame[2]);
    if(!size||viewport&&(viewport.width!==size.width||viewport.height!==size.height))return;
    viewport=size;
  }
  if(frames.length)return viewport;
  const match=[...String(text).matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)].at(-1);
  const rotation=/SurfaceOrientation:\s*([0-3])\b/.exec(text);
  if(!match||!rotation)return;
  const [,width,height]=match;
  return Number(rotation[1])%2?displaySize(height,width):displaySize(width,height);
}

export function readWindowDisplay(text){
  // "cur" is the full current display. "app" excludes system bars and "init" can be unrotated.
  let main=false;
  for(const line of String(text).split(/\r?\n/)){
    const id=/\bmDisplayId=(-?\d+)\b/.exec(line);
    if(id)main=id[1]==='0';
    const current=main&&/\bcur=(\d+)x(\d+)\b/.exec(line);
    if(current)return displaySize(current[1],current[2]);
    const info=/\bmDisplayInfo=DisplayInfo\{[^}]*\bdisplayId 0,.*?\breal (\d+) x (\d+)\b/.exec(line);
    if(info)return displaySize(info[1],info[2]);
  }
}

export function verifiedField(nodes,selector,harmony){
  if(!selector?.resourceId||!selector?.packageName)return false;
  const hits=nodes.filter(({attrs})=>attrs['resource-id']===selector.resourceId&&attrs.package===selector.packageName);
  if(hits.length!==1||privateNode(hits[0]))return false;
  const attrs=hits[0].attrs;
  return /EditText|TextInput|TextField|TextArea/i.test(attrs.class)&&attrs.enabled!=='false'&&
    (!selector.className||attrs.class===selector.className)&&(harmony||attrs.focused==='true');
}
