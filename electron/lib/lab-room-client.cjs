'use strict';
const { resolveDeviceRef } = require('./device-registry.cjs');
const { runAdb } = require('./adb-runtime.cjs');
const { ticket } = require('./station-leases.cjs');
const deny = () => { throw Error('LAB_TARGET'); };

function warningTimes(log) {
  const events=[[/\bANR\b/i,'ANR'],[/fatal exception|fatal signal/i,'CRASH'],[/outofmemory|low memory|\boom\b/i,'OOM'],
    [/\bGC\b/,'GC'],[/\bbinder\b/i,'IPC'],[/\b(GPU|EGL)\b/,'GPU'],[/\bi\/o error\b/i,'IO'],[/skipped \d+ frames/i,'FRAME']];
  const values = [];
  for (const row of String(log).split('\n')) {
    const hit = row.match(/^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\s+\d+\s+\d+\s+([WEF])\s/);
    if (hit) {
      const cause=events.find(([pattern])=>pattern.test(row))?.[1];
      values.push(hit[1]+' '+hit[2]+(cause?' '+cause:''));
    }
  }
  return values.slice(-8);
}

// Screen sharing must be initiated by this workstation. Only a click reviewed
// and accepted locally can use the workbench input path; never accept commands.
function roomClient({ station, pair, queue, current, rpc, resolve=resolveDeviceRef, adb=runAdb, now=Date.now }) {
  let session, source, serial=0, sending=false, applying=false, lastTap, receivedAt;
  const pinned = () => {
    if (!source || !current() || session?.role!=='host' || !session.share || source.session!==session.id) deny();
    return resolve(source.id,{deviceRef:source.ref,requireBinding:true});
  };
  function update(value) {
    if (value?.tap?.id && session?.tap?.id!==value.tap.id) receivedAt=now();
    session=value || null;
    if (session?.id!==source?.session || !session?.share) source=null;
  }
  async function send(action) {
    const key=++serial;
    const {room}=await rpc('room',{request:action});
    if (!current() || serial!==key) deny();
    update(room);
  }
  async function target() {
    const local=await station(pair.stationId);
    if (!current() || !local || local.revision!==pair.revision || !local.deviceId) deny();
    return local.deviceId;
  }
  async function publish(input) {
    if (sending) return;
    sending=true;
    try {
      const ref=pinned();
      if (ref.id!==await target() || !input.binding || input.id!==session.id) deny();
      resolve(ref.id,{deviceRef:input.binding,requireBinding:true});
      let warnings=[];
      if (source.logs) {
        const reply=await adb(['-s',ref.id,'logcat','-d','-t','30','-v','threadtime','*:W'],
          { deviceRef:ref,timeoutMs:3500,maxBuffer:262144 });
        if (reply.ok) warnings=warningTimes(reply.stdout);
      }
      pinned();
      if (input.id!==session.id) deny();
      await rpc('room',{request:{kind:'frame',id:input.id,image:input.image,warnings}});
    } finally { sending=false; }
  }
  async function apply(input) {
    if (applying || !source?.control || !session.controls || !session.tap || lastTap===input.tapId ||
      input.tapId!==session.tap.id || ![session.tap.x,session.tap.y].every(v=>Number.isFinite(v)&&v>=0&&v<1)) deny();
    const {x,y,id:tapId,end}=session.tap;
    const permission=source.control;
    if(end && (!Array.isArray(end)||end.length!==2||!end.every(n=>Number.isFinite(n)&&n>=0&&n<1)))deny();
    const ref=pinned();
    const assertCurrent=()=>{
      if (pinned().id!==ref.id || session?.tap?.id!==tapId || source.control!==permission ||
        session.delegate!==permission.owner || now()>=permission.until || now()-receivedAt>12000) deny();
    };
    applying=true;
    try {
      if (await target()!==ref.id) deny();
      const {room}=await rpc('room',{request:{kind:'check',id:input.id,tapId}});
      if (room?.id!==input.id||room.role!=='host'||room.tap?.id!==tapId||room.tap.x!==x||room.tap.y!==y||
          room.delegate!==permission.owner || JSON.stringify(end)!==JSON.stringify(room.tap.end))deny();
      assertCurrent();
      const lock=queue.claim({ taskId:ticket(),kind:'collaboration',owner:'Desktop',reason:'Reviewed tap',
        stationId:pair.stationId,stationRevision:pair.revision,targetGeneration:ref.generation,resources:['device:'+ref.id] });
      if (!lock.ok) deny();
      let success=false;
      lastTap=tapId;
      try {
        const { validateAction,execute } = require('./device-studio-actions.cjs');
        const { readFrame } = require('./device-studio-probe.cjs');
        const guard=()=>{
          assertCurrent();
          if (!queue.snapshot().jobs.some(job=>job.taskId===lock.taskId&&job.fence===lock.fence&&job.status==='running'&&job.expiresAt>now())) deny();
        };
        const action=validateAction(end?{type:'swipe',points:[x,y,...end]}:{type:'tap',points:[x,y]});
        const result=await execute(ref,action,{ assertCurrent:guard,frame:device=>readFrame(device,adb),
          runAdb:(args,opts)=>adb(args,{...opts,isCancelled:()=>{try{guard();return false;}catch{return true;}}}) });
        success=result.ok;
      } finally {
        const saved=queue.complete(lock.taskId,lock.fence,success?'completed':'failed');
        if (session?.tap?.id===tapId) await send({kind:'answer',id:input.id,tapId,success});
        if (!saved.ok) deny();
      }
    } finally { applying=false; }
  }
  async function act(input) {
    if (!current()) deny();
    const {kind,id}=input;
    if (kind==='invite') return send({kind,guests:input.guests===true});
    if (kind==='tap' && session?.role==='guest' && session.controlling && session.id===id)
      return send({kind,id,frameId:input.frameId,x:input.x,y:input.y,end:input.end});
    if (!session || session.role!=='host' || id!==session.id) deny();
    if (kind==='stop') { source=null;return send({kind,id}); }
    if (kind==='delegate') {
      if (source) source.control=null;
      if(input.owner===null)return send({kind,id,owner:null});
      const previous=source;
      pinned();
      const owner=input.owner;
      const until=now()+60000;
      if(owner!=='manager' && !session.participants?.some(item=>item.id===owner))deny();
      await send({kind,id,owner});
      if (source!==previous || !session?.controls || session.delegate!==owner)deny();
      source.control={owner,until};
      return;
    }
    if (kind==='note') return send({kind,id,text:input.text,type:input.type});
    if (kind==='share') {
      source=null;
      if (!input.enabled) return send({kind,id,enabled:false});
      const device=await target();
      const ref=resolve(device,{deviceRef:input.binding,requireBinding:true});
      if (!input.binding || ref.transport!=='adb' || !ref.serverSession || !ref.transportId) deny();
      await send({kind,id,enabled:true,controls:input.controls===true});
      if (session?.role==='host' && session.id===id && session.share) source={session:id,id:device,ref,logs:input.logs===true,
        control:input.controls===true?{owner:'manager',until:now()+60000}:null};
      return;
    }
    if (kind==='apply') return apply(input);
    if (kind==='reject') return send({kind:'answer',id,tapId:input.tapId,success:false});
    deny();
  }
  return { act,publish,update,revision:()=>serial,read:()=>session };
}
module.exports={roomClient,warningTimes};
