// Byte stream boundaries are unrelated to H.264 NAL or frame boundaries.
// Feed complete Annex B access units to WebCodecs, retaining only the tail.
const maxFrame = 4 * 1024 * 1024;
function join(parts, length) {
  const data = new Uint8Array(length);
  let start = 0;
  for (const part of parts) { data.set(part,start); start+=part.length; }
  return data;
}
export function avcReader(emit) {
  let tail = new Uint8Array(), pending = [], bytes = 0;
  let slice=false, key=false, codec='', sps, pps;
  function flush() {
    if (slice && codec && sps && pps) {
      const data = key ? join([sps,pps,...pending],sps.length+pps.length+bytes) : join(pending,bytes);
      emit({data,codec,key});
    }
    pending=[]; bytes=0; key=slice=false;
  }
  function nal(value) {
    const n = value[2]===1?3:4, kind=value[n]&31, picture=kind===1 || kind===5;
    if (slice && (picture && value[n+1]&128 || [6,7,8,9].includes(kind))) flush();
    if (kind===7) {
      if(value.length<n+4||value.length>65536)throw new Error('SPS');
      sps=value;
      codec='avc1.'+Array.from(value.subarray(n+1,n+4),c=>c.toString(16).padStart(2,'0')).join('');
    } else if(kind===8) {
      if(value.length>65536)throw new Error('PPS');
      pps=value;
    } else if (picture || kind===6) {
      bytes+=value.length;
      if (bytes>maxFrame)throw new RangeError();
      pending.push(value);slice ||= picture;key ||= kind===5;
    }
  }
  return chunk=>{
    if (!(chunk instanceof Uint8Array) || tail.length+chunk.length>maxFrame)throw new RangeError();
    const data=join([tail,chunk],tail.length+chunk.length);
    let start=0;
    // New bytes may complete a start code split between two calls.
    for(let i=Math.max(2,tail.length);i<data.length;i++) {
      if(data[i]!==1||data[i-1]||data[i-2])continue;
      const next=i>2&&!data[i-3]?i-3:i-2;
      if (next>start && !data[start]&&!data[start+1]&&(data[start+2]===1||data[start+3]===1)) nal(data.slice(start,next));
      start=next;
    }
    tail=data.slice(start);
  };
}
