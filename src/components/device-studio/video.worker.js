import { avcReader } from '../../shared/studioAvc.js';

let decoder, codec, pending, timestamp=0, last=-Infinity, focused=false;
const fail=()=>self.postMessage({failed:true});
function output(frame) {
  try {
    if (pending || performance.now()-last<(focused?33:125)) return;
    pending=true;
    last=performance.now();
    self.postMessage({frame},[frame]);
  } finally { frame.close(); }
}
const push = avcReader(unit=>{
  if(!decoder || codec!==unit.codec) {
    if(!unit.key)return;
    decoder?.close();
    codec=unit.codec;
    decoder=new VideoDecoder({output,error:fail});
    decoder.configure({codec,optimizeForLatency:true});
  }
  if (decoder.decodeQueueSize>40) {
    decoder.close();decoder=null;
    return;
  }
  decoder.decode(new EncodedVideoChunk({type:unit.key?'key':'delta',timestamp:++timestamp*33333,data:unit.data}));
});
self.onmessage=({data})=>{
  try {
    if (data.drawn) {pending=false;return;}
    if (!self.VideoDecoder) return fail();
    focused=data.focused;
    push(data.chunk);
    self.postMessage({ready:true});
  } catch { fail(); }
};
