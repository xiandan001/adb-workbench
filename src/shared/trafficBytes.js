import { formatHex } from './serialFormat.js';

// This is a byte column, not a decoded string. Never join or skip bytes.
export function byteColumns(raw, offset = 0, count = 16) {
  const segment=raw.slice(offset*2,(offset+count)*2);
  let ascii='';
  for(let i=0;i<segment.length;i+=2){
    const b=parseInt(segment.slice(i,i+2),16);
    ascii+=b>=32 && b<127 ? String.fromCharCode(b) : '·';
  }
  return {hex:formatHex(segment),ascii};
}
