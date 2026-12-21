const { identityRelation } = require('./reproduction-target.cjs');

// Segment boundaries are monotonic offsets, independent of device and host wall clocks.
function trackCapture(session, initial, { currentTarget, verifyDevice, offset, warn }) {
  let pinned = initial?.ref ?? initial;
  if (!pinned) return null;
  session.conditions = initial.conditions || {};
  session.segments = [{ generation:pinned.generation, startMs:0 }];
  const gap = (reason,at) => {
    const last = session.segments.at(-1);
    if (last.endMs === undefined) last.endMs = at;
    last.gap = reason;
    warn();
  };
  const matches = ref => ref && (!ref.status || ref.status==='device') && ref.generation === pinned.generation && ref.transportId === pinned.transportId &&
    ref.serverSession === pinned.serverSession && ref.targetKey === pinned.targetKey && ref.transport === pinned.transport;
  const read = async () => {
    try {
      const current = currentTarget ? currentTarget(session.deviceId) : await verifyDevice(session.deviceId);
      return current?.ref || current;
    } catch { return null; }
  };
  const current = () => {
    try { return !session.segments.at(-1).gap && (!currentTarget || matches(currentTarget(session.deviceId))); }
    catch { return false; }
  };
  // Discovery marks a channel unconfirmed while retrying one failed read.
  // Wait for its result without starting commands or trusting the cached target.
  let pending;
  async function confirm(){
    const at=offset();
    let reason='disconnected';
    for(let attempt=0;attempt<=12;attempt++){
      try{
        const ref=currentTarget?currentTarget(session.deviceId):await read();
        if(matches(ref))return true;
        break;
      }catch(error){
        if(error.code!=='DEVICE_UNCONFIRMED')break;
        if(attempt===12){reason='unknown';break;}
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }
    gap(reason,at);
    return false;
  }
  function check() {
    if (session.segments.at(-1).gap) return Promise.resolve(false);
    return pending??=confirm().finally(()=>{pending=null;});
  }
  let retryAt = 0;
  async function resume() {
    const last = session.segments.at(-1);
    if (!last.gap || offset() < retryAt) return false;
    const ref = await read();
    if (!ref) return false;
    retryAt = offset() + 3000;
    const next = await Promise.resolve().then(()=>verifyDevice(session.deviceId, ref, session.conditions.packageName)).catch(() => null);
    const relation = identityRelation(session.conditions, next?.conditions);
    if (relation !== 'same') { last.gap = relation; return false; }
    pinned = next.ref;
    session.segments.push({generation:pinned.generation, startMs:offset()});
    return true;
  }
  return { current, check, resume, get ref(){ return pinned; } };
}
module.exports = { trackCapture };
