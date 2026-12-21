'use strict';
const { randomUUID } = require('node:crypto');
const { spawnAdb, runAdb } = require('./adb-runtime.cjs');
const { resolveDeviceRef, onConnectionChange } = require('./device-registry.cjs');

const stopped = () => ({ ok: false, code: 'STREAM_STOPPED' });
const maxBuffered = 512 * 1024;

function previewSize(output, focused) {
  const size = [...String(output).matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)].at(-1);
  if (!size) return '';
  let width=Number(size[1]), height=Number(size[2]);
  if (![width,height].every(n=>n>=112&&n<=32768)) return '';
  if (/SurfaceOrientation:\s*[13]\b/.test(output)) [width,height]=[height,width];
  const ratio = Math.min(1,(focused?1440:640)/Math.max(width,height));
  return [width,height].map(n=>Math.max(96,Math.round(n*ratio/16)*16)).join('x');
}

// Pulling a bounded chunk rather than broadcasting stdout prevents a hidden
// window or a stalled decoder from growing the Electron message queue.
function createVideoSessions({ spawn = spawnAdb, adb = runAdb, resolve = resolveDeviceRef, change = onConnectionChange,
  timeout = 10000 } = {}) {
  const sessions = new Map();
  const valid = slot => {
    try {
      return slot.current() && resolve(slot.ref.id, { deviceRef: slot.ref, requireBinding: true }).transport === 'adb';
    } catch { return false; }
  };
  function stop(slot) {
    if (!slot || !sessions.delete(slot.id)) return;
    clearTimeout(slot.timer);
    clearTimeout(slot.delay);
    slot.off?.();
    slot.child?.kill();
    slot.chunks.length = 0;
    slot.waiting?.(stopped()); slot.waiting=null;
  }
  function touch(slot) {
    clearTimeout(slot.timer);
    slot.timer=setTimeout(()=>stop(slot),timeout);
    slot.timer.unref?.();
  }
  function respond(slot) {
    if (!slot.waiting || !slot.bytes || slot.delay) return;
    slot.delay=setTimeout(()=>{
      slot.delay=null;
      if (!valid(slot)) return stop(slot);
      const data=Buffer.concat(slot.chunks,slot.bytes);
      slot.chunks.length=slot.bytes=0;
      const accept=slot.waiting;
      slot.waiting=null;
      slot.child.stdout.resume();
      accept({ok:true,data});
    },slot.focused?12:44);
  }
  async function handle(owner, current, request) {
    const { method, binding, id } = request || {};
    if (method === 'start') {
      if (!binding || !Number.isSafeInteger(binding.generation) || sessions.size >= 6) return stopped();
      const ref = resolve(binding.id, { deviceRef: binding, requireBinding: true });
      if (ref.transport !== 'adb' || [...sessions.values()].some(slot=>slot.ref.id===ref.id)) return stopped();
      const slot={id:randomUUID(),owner,ref,current,focused:request.focused===true,chunks:[],bytes:0};
      sessions.set(slot.id,slot);
      touch(slot);
      slot.off=change(row=>{if(row.id===ref.id)stop(slot);});
      try {
        const info=await adb(['-s',ref.id,'shell','wm size; dumpsys input | grep -m 1 SurfaceOrientation'],
          {deviceRef:ref,timeoutMs:4000,maxBuffer:65536});
        if (!sessions.has(slot.id) || !valid(slot)) { stop(slot); return stopped(); }
        const size=previewSize(info.stdout,slot.focused);
        const args=['-s',ref.id,'exec-out','screenrecord','--output-format=h264',
          '--bit-rate',slot.focused?'4500000':'1200000',...(size?['--size',size]:[]),'-'];
        const child=spawn(args,{deviceRef:ref,stdin:'ignore',stdio:['ignore','pipe','ignore']});
        slot.child=child;
        child.once('error',()=>stop(slot));
        child.once('close',()=>stop(slot));
        child.stdout.on('error',()=>stop(slot));
        child.stdout.on('data',bytes=>{
          if (!sessions.has(slot.id)) return;
          slot.bytes+=bytes.length;
          if (slot.bytes > maxBuffered) return stop(slot);
          slot.chunks.push(bytes);
          if (slot.bytes>=maxBuffered / 2) child.stdout.pause();
          respond(slot);
        });
        return {ok:true,id:slot.id};
      } catch { stop(slot);return stopped(); }
    }
    const slot=sessions.get(id);
    if(!slot||slot.owner!==owner)return stopped();
    if(method==='stop'){stop(slot);return {ok:true};}
    if(method!=='next'||slot.waiting)return stopped();
    if(!valid(slot)){stop(slot);return stopped();}
    touch(slot);
    return new Promise(resolve=>{slot.waiting=resolve;respond(slot);});
  }
  return { handle, cleanup(){for(const slot of sessions.values())stop(slot);} };
}

module.exports={createVideoSessions,previewSize};
