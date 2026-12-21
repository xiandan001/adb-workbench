'use strict';

// The limit applies to a single protobuf packet, never the trace. Unknown
// fields and oversized packets are skipped across chunks without allocating them.
const PACKET=16*1024*1024;
const BLOCK=128*1024;
const RECOVERY=4*1024*1024+256*1024+64;
function varint(bytes,pos) {
  let value=0,scale=1;
  for(let n=0;n<10;n++){
    if(pos.at===bytes.length)return null;
    const byte=bytes[pos.at++];
    value+=(byte&127)*scale;
    if(byte<128)return value;
    scale*=128;
  }
  throw Error('invalid_trace');
}

function createPacketReader(sink,legacy,findBoundary) {
  let buffer=Buffer.allocUnsafe(BLOCK),used=0,offset=0,skip=0,gaps=0,packets=0;
  let recovering=false,ended=false,pendingCR=false,lf=0,invalid=false;
  function advance(bytes) {
    offset+=bytes.length;
    if(legacy)for(const byte of bytes)if(byte===10)offset++;
  }
  function drain(final) {
    const bytes=buffer.subarray(0,used);
    const pos={at:0};
    while(pos.at<used&&!ended){
      const start=pos.at;
      if(recovering){
        if(!final&&used-start<RECOVERY)break;
        const next=findBoundary(bytes,start);
        if(next<0){ended=true;break;}
        advance(bytes.subarray(start,next));
        pos.at=next;
        recovering=false;
        continue;
      }
      let resume=start+1;
      try {
        const tag=varint(bytes,pos);
        if(tag===null){pos.at=start;break;}
        const wire=tag%8;
        if(tag<8||tag>0xffffffff||legacy&&tag!==10)throw Error('invalid_trace');
        let length=0;
        if(wire===2) {
          length=varint(bytes,pos);
          if(length===null){pos.at=start;break;}
          if(length>0xffffffff)throw Error('invalid_trace');
        } else if(wire===0){
          if(varint(bytes,pos)===null){pos.at=start;break;}
        } else if(wire===1||wire===5)length=wire===1?8:4;
        else throw Error('invalid_trace');
        if(tag===10&&length<=PACKET){
          const end=pos.at+length;
          if(end>used){pos.at=start;break;}
          resume=end;
          sink.packet(bytes.subarray(pos.at,end),offset);
          packets++;
          pos.at=end;
        } else {
          if(tag===10)sink.gap(false);
          const count=Math.min(length,used-pos.at);
          pos.at+=count;
          skip=length-count;
        }
      } catch {
        sink.gap(true);
        if(!legacy||packets<2||++gaps>16){ended=true;break;}
        recovering=true;
        pos.at=resume;
      }
      advance(bytes.subarray(start,pos.at));
    }
    if(pos.at) {
      used-=pos.at;
      if(used&&!ended)buffer.copy(buffer,0,pos.at,pos.at+used);
    }
  }
  function append(data) {
    if(skip){
      const count=Math.min(skip,data.length);
      advance(data.subarray(0,count));skip-=count;
      data=data.subarray(count);
    }
    if(!data.length)return;
    const length=used+data.length;
    if(length>buffer.length) {
      const bigger=Buffer.allocUnsafe(Math.min(PACKET+2*BLOCK,Math.max(2*buffer.length,length)));
      buffer.copy(bigger,0,0,used);
      buffer=bigger;
    }
    data.copy(buffer,used);
    used=length;
    drain(false);
  }

  // Undo exactly one layer of Windows newline expansion. A CR at the end
  // belongs to the next chunk until we know whether a LF follows it.
  const scratch=legacy?Buffer.allocUnsafe(BLOCK+1):null;
  function write(bytes) {
    if(invalid)return;
    for(let at=0;at<bytes.length;at+=BLOCK){
      const block=bytes.subarray(at,at+BLOCK);
      if(!legacy){if(ended)return;append(block);continue;}
      let n=0;
      for(const byte of block){
        if(byte===10){
          if(!pendingCR){invalid=true;return;}
          lf++;
        } else if(pendingCR)scratch[n++]=13;
        pendingCR=byte===13;
        if(!pendingCR)scratch[n++]=byte;
      }
      if(!ended)append(scratch.subarray(0,n));
    }
  }
  function finish(){
    if(invalid||legacy&&lf<2)throw Error('unreadable_trace');
    if(!ended&&pendingCR)append(Buffer.from([13]));
    if(!ended)drain(true);
    if(!ended&&(skip||used||recovering))sink.gap(true);
    return sink.finish();
  }
  return {write,finish,failed:()=>invalid||ended&&!packets};
}

module.exports={createPacketReader};
