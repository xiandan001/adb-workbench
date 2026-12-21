// Deterministic binary Perfetto trace packets with independently labeled times.
function varint(n) {
  const out=[];
  do {const byte=n%128;n=Math.floor(n/128);out.push(n ? byte+128:byte);}while(n);
  return Buffer.from(out);
}
function field(id, value) {
  if(typeof value==='number') return Buffer.concat([varint(id*8),varint(value)]);
  const bytes=Buffer.from(value);
  return Buffer.concat([varint(id*8+2),varint(bytes.length),bytes]);
}
const join=(...fields)=>Buffer.concat(fields);
const packet=(time,id,data)=>field(1,join(field(8,time*1e6),field(id,data)));
const ftrace=(time,pid,id,body)=>packet(time,1,join(field(1,0),field(2,join(field(1,time*1e6),field(2,pid),field(id,body)))));
const marker=(time,value)=>ftrace(time,11,3,field(2,value));
const rss=(time,kb)=>packet(time,9,field(1,join(field(1,11),field(3,kb))));
function sample() {
  return join(packet(1,2,field(1,join(field(1,11),field(3,'com.fixture')))),
    marker(100,'B|11|launching: com.fixture'),marker(2200,'E'),
    marker(2300,'B|11|ActivityManagerReady'),marker(3100,'E'),
    ftrace(3400,11,4,join(field(1,'main'),field(2,11),field(4,1),field(6,12))),
    ftrace(3650,12,20,field(2,11)),
    ftrace(3700,12,4,join(field(2,12),field(4,1),field(5,'main'),field(6,11))),
    ...Array.from({length:9},(_,i)=>ftrace(3800+i,11,45,field(4,4096))),
    packet(4000,76,field(4,join(field(1,111),field(4,11),field(6,4),field(9,1024)))),
    packet(4050,76,field(5,field(1,111))),
    rss(5000,32768),rss(6800,65536),marker(7000,'B|11|Choreographer#doFrame'),marker(7060,'E'));
}
module.exports={sample,field,packet};
