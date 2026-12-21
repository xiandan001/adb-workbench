'use strict';

const fail = code => {throw Object.assign(Error(code),{code});};

// JDWP identifies candidates, not permission to attach. Only return exact
// main-process names; attach still checks package flags and pidof on the device.
async function listDebugProcesses({deviceId,resolve,adb,current,signal}) {
  if(typeof deviceId!=='string'||!deviceId||deviceId.length>256)fail('INVALID');
  const cancelled=()=>signal?.aborted||!current();
  if(cancelled())fail('STALE');
  const ref=resolve(deviceId);
  if(ref.transport!=='adb'||!ref.transportId||!ref.serverSession)fail('OFFLINE');
  const guard=()=>{
    if(cancelled())fail('STALE');
    resolve(deviceId,{deviceRef:ref,requireBinding:true});
  };
  const read=async(...args)=>{
    guard();
    const result=await adb(['-s',deviceId,...args],{deviceRef:ref,background:true,
      signal,isCancelled:cancelled,timeoutMs:5000,maxBuffer:1024*1024});
    guard();
    if(!result.ok)fail('PROCESS_LIST');
    return result.stdout.split(/\r?\n/);
  };
  const pids=new Set((await read('jdwp')).map(line=>line.trim()).filter(pid=>/^[1-9]\d{0,9}$/.test(pid)));
  if(!pids.size)return [];
  const apps=[];
  for(const line of await read('shell','ps','-A','-o','PID,NAME')){
    const [pid,packageName,extra]=line.trim().split(/\s+/,3);
    if(extra||!pids.has(pid)||!packageName||packageName.length>200||
      !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName))continue;
    pids.delete(pid);
    apps.push({pid,packageName});
  }
  return apps.sort((a,b)=>a.packageName.localeCompare(b.packageName)||Number(a.pid)-Number(b.pid));
}

module.exports={listDebugProcesses};
