const { randomBytes } = require('node:crypto');
const { tr } = require('./localization.cjs');

function probeFor(protocol) {
  const id=protocol==='xbh'?'lango-005':protocol==='tcl'?'tcl-015':null;
  if (!id) return null;
  const query=require('./task-rs232.cjs').compileTaskCommand(id);
  if (!query || query.requiresConfirmation || query.rawOnly || query.receiveOnly || !query.finalCheck) {
    throw new Error(tr('串口自检参数无效。'));
  }
  return query;
}

async function localLoopback(port,send) {
  const marker=Buffer.from('LOOP-'+randomBytes(8).toString('hex'));
  let offset=0, finish, timer;
  const received=new Promise(resolve=>{finish=resolve;});
  const data=chunk=>{
    const bytes=Buffer.from(chunk);
    const expected=marker.subarray(offset,offset+bytes.length);
    if (!expected.equals(bytes)) return finish(false);
    offset+=bytes.length;
    if (offset===marker.length) finish(true);
  };
  const closed=()=>finish(false);
  port.on('data',data);
  port.once('close',closed);
  try {
    const {tx}=await send(marker);
    timer=setTimeout(closed,1800);
    return {mode:'loopback',matched:await received,tx,rxBytes:offset};
  } finally {
    clearTimeout(timer);
    port.removeListener('data',data);
    port.removeListener('close',closed);
  }
}

module.exports={probeFor,localLoopback};
