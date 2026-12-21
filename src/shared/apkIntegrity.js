// Verified integrity is intentionally distinct from publisher trust. A valid
// APK signer can be self-signed; no network or trust store lookup is involved.
const MiB=1024*1024;
const schemes=new Map([[0x7109871a,2],[0xf05368c0,3],[0x1b93ad61,3.1]]);
const algorithms=new Map([
  [0x0101,['RSA-PSS','SHA-256']],[0x0102,['RSA-PSS','SHA-512']],
  [0x0103,['RSASSA-PKCS1-v1_5','SHA-256']],[0x0104,['RSASSA-PKCS1-v1_5','SHA-512']],
  [0x0201,['ECDSA','SHA-256']],[0x0202,['ECDSA','SHA-512']],
]);
const bytes=view=>new Uint8Array(view.buffer,view.byteOffset,view.byteLength);
const equal=(a,b)=>a.byteLength===b.byteLength&&bytes(a).every((v,i)=>v===b[i]);
function check(valid,code='format'){
  if(!valid)throw Object.assign(new Error(),{code});
}
function word(value){const data=new Uint8Array(4);new DataView(data.buffer).setUint32(0,value,true);return data;}
function cursor(data){
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
  let index=0;
  function take(n){
    check(Number.isSafeInteger(n)&&n>=0&&index+n<=data.byteLength);
    const part=data.subarray(index,index+n);
    index+=n;return part;
  }
  const u32=()=>{const n=view.getUint32(index,true);index+=4;return n;};
  const u64=()=>{const n=Number(view.getBigUint64(index,true));index+=8;check(Number.isSafeInteger(n));return n;};
  return {u32,u64,take,field:()=>take(u32()),remaining:()=>data.byteLength-index,end:()=>check(index===data.byteLength)};
}
function sized(data,limit=128){
  const list=[],input=cursor(data);
  while(input.remaining()){
    check(list.length<limit);
    list.push(input.field());
  }
  return list;
}
function records(data){
  const values=new Map();
  for(const item of sized(data)){
    const input=cursor(item),key=input.u32(),value=input.field();
    input.end();
    check(!values.has(key)&&value.length>0);
    values.set(key,value);
  }
  return values;
}

// Read bounded DER envelopes only. Public key decoding and all signature
// operations are delegated to WebCrypto, never to an ad-hoc crypto primitive.
function derAt(data,at,tag){
  check(at+2<=data.length&&data[at]===tag);
  let p=at+1,n=data[p++];
  if(n&128){
    const count=n&127;
    check(count>0&&count<=3&&p+count<=data.length&&data[p]!==0);
    n=0;
    for(let i=0;i<count;i++)n=n*256+data[p++];
    check(n>=128);
  }
  check(n>0&&p+n<=data.length);
  return {raw:data.subarray(at,p+n),body:data.subarray(p,p+n),end:p+n};
}
function certificateSpki(certificate){
  const wrapped=derAt(certificate,0,0x30);
  check(wrapped.end===certificate.length);
  const signed=derAt(wrapped.body,0,0x30);
  const algorithm=derAt(wrapped.body,signed.end,0x30);
  check(derAt(wrapped.body,algorithm.end,0x03).end===wrapped.body.length);
  const tbs=signed.body;
  let p=tbs[0]===0xa0?derAt(tbs,0,0xa0).end:0;
  for(const tag of [2,0x30,0x30,0x30,0x30])p=derAt(tbs,p,tag).end;
  return derAt(tbs,p,0x30).raw;
}
function rawEcdsa(signature,width){
  const envelope=derAt(signature,0,0x30);
  check(envelope.end===signature.length);
  const r=derAt(envelope.body,0,2),s=derAt(envelope.body,r.end,2);
  check(s.end===envelope.body.length);
  const raw=new Uint8Array(2*width);
  for(const [index,value] of [r.body,s.body].entries()){
    check(!(value[0]&128));
    if(value[0]===0)check(value.length>1&&(value[1]&128)!==0);
    const part=value[0]===0?value.subarray(1):value;
    check(part.length<=width);
    raw.set(part,(index+1)*width-part.length);
  }
  return raw;
}
async function verifySignature(name,hash,spki,signature,signed){
  const spec={name,hash};
  let key;
  if(name==='ECDSA'){
    for(const [curve,width] of [['P-256',32],['P-384',48],['P-521',66]]){
      try{key=await crypto.subtle.importKey('spki',spki,{name,namedCurve:curve},false,['verify']);}
      catch { continue; }
      signature=rawEcdsa(signature,width);
      break;
    }
    check(key,'unsupported');
  }else{
    key=await crypto.subtle.importKey('spki',spki,spec,false,['verify']);
    if(name==='RSA-PSS')spec.saltLength=hash==='SHA-256'?32:64;
  }
  check(await crypto.subtle.verify(spec,key,signature,signed),'signature');
}

async function verifySigner(data,scheme,available,expected,identities,certificates){
  const signer=cursor(data),signed=signer.field();
  const range=scheme>=3?[signer.u32(),signer.u32()]:null;
  const signatures=records(signer.field());
  const spki=signer.field();
  signer.end();
  const message=cursor(signed),digests=records(message.field()),chain=sized(message.field(),32);
  if(range)check(range[0]<=range[1]&&message.u32()===range[0]&&message.u32()===range[1]);
  for(const item of sized(message.field())){
    const attr=cursor(item),id=attr.u32();
    if(scheme===2&&id===0xbeeff00d)check(available.has(attr.u32()),'stripped');
    if(scheme===3&&id===0x559f8b02)check(available.has(3.1),'stripped');
  }
  // Some Android signers encode an optional trailing empty attributes field.
  if(message.remaining()===4)check(message.u32()===0);
  message.end();
  check(chain.length&&signatures.size&&Array.from(signatures.keys()).join()===Array.from(digests.keys()).join());
  check(equal(certificateSpki(chain[0]),spki),'certificate');
  const digest=await crypto.subtle.digest('SHA-256',chain[0]);
  identities.push({scheme:'v'+scheme,hash:Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join(':')});
  certificates?.push(chain[0]);
  let verified=0;
  for(const [algorithm,signature] of signatures){
    if(!algorithms.has(algorithm))continue;
    const [name,hash]=algorithms.get(algorithm);
    await verifySignature(name,hash,spki,signature,signed);
    const recorded=digests.get(algorithm);
    check(recorded.length===(hash==='SHA-256'?32:64),'digest');
    if(expected.has(hash))check(equal(expected.get(hash),recorded),'digest');
    expected.set(hash,recorded);
    verified++;
  }
  check(verified,'unsupported');
}

// Android APK scheme v2/v3: hash 1 MiB chunks separately for each section;
// in the EOCD substitute the offset *before* the omitted signing block.
export async function apkContentDigest(file,start,central,eocd,hash,onProgress){
  check(start>0&&start<=central&&central<eocd&&eocd<file.size&&file.size<=0xffffffff);
  const ranges=[[0,start],[central,eocd],[eocd,file.size]];
  const stride=hash==='SHA-256'?32:64;
  const count=ranges.reduce((n,[from,to])=>n+Math.ceil((to-from)/MiB),0);
  const table=new Uint8Array(5+stride*count);
  table[0]=0x5a;
  table.set(word(count),1);
  let index=0;
  for(const [from,to] of ranges){
    for(let at=from;at<to;at+=MiB){
      const part=new Uint8Array(await file.slice(at,Math.min(to,at+MiB)).arrayBuffer());
      if(at===eocd)part.set(word(start),16);
      const chunk=new Uint8Array(5+part.length);
      chunk[0]=0xa5;chunk.set(word(part.length),1);chunk.set(part,5);
      const digest=await crypto.subtle.digest(hash,chunk);
      table.set(new Uint8Array(digest),5+stride*index++);
      if(index%8===0||index===count)onProgress?.({index,count});
    }
  }
  return new Uint8Array(await crypto.subtle.digest(hash,table));
}

export async function verifyApk(file,{offset,eocd,size},v1,onProgress,onCertificate){
  const signatures=[];
  const certificates=onCertificate?[]:null;
  const absent={signatures,status:v1?'v1':'unsigned'};
  try{
    check(offset+size===eocd&&file.size-eocd>=22);
    if(offset<32)return absent;
    const footer=new Uint8Array(await file.slice(offset-24,offset).arrayBuffer());
    if(new TextDecoder().decode(footer.subarray(8))!=='APK Sig Block 42')return absent;
    const length=cursor(footer).u64();
    const start=offset-length-8;
    check(length>=24&&length<=24*MiB&&start>0);
    const pairs=cursor(new Uint8Array(await file.slice(start,offset-24).arrayBuffer()));
    check(pairs.u64()===length);
    const blocks=new Map(),expected=new Map();
    while(pairs.remaining()){
      const n=pairs.u64(),id=pairs.u32(),value=pairs.take(n-4);
      if(!schemes.has(id))continue;
      const scheme=schemes.get(id);
      check(!blocks.has(scheme));
      blocks.set(scheme,value);
    }
    if(!blocks.size)return absent;
    if(blocks.has(3.1))check(blocks.has(3),'stripped');
    for(const [scheme,data] of blocks){
      const value=cursor(data);
      const signers=sized(value.field(),32);
      value.end();
      check(signers.length>0);
      for(const signer of signers)await verifySigner(signer,scheme,blocks,expected,signatures,certificates);
    }
    for(const [hash,digest] of expected){
      const actual=await apkContentDigest(file,start,offset,eocd,hash,onProgress);
      check(equal(digest,actual),'digest');
    }
    // Hand off public certificates only after verifying the complete signed payload.
    certificates?.forEach((der,index)=>onCertificate(der,signatures[index].hash.replaceAll(':','')));
    return {signatures,status:'verified',hashes:Array.from(expected.keys())};
  }catch(error){
    const code=['digest','signature','stripped','certificate','unsupported'].includes(error.code)?error.code:'format';
    return {signatures,status:code};
  }
}
