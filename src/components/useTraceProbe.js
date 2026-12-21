import { useEffect, useMemo, useState } from 'react';

// A capability token belongs to one live connection, scene and duration.
// Recheck an expired token on demand instead of polling idle devices.
export default function useTraceProbe({request,enabled,deviceId,connection,scene,seconds,options}) {
  const [revision,setRevision]=useState(0);
  const [result,setResult]=useState(null);
  const query=useMemo(()=>enabled ? {deviceId,scene,seconds,connection,revision,options} : null,
    [enabled,deviceId,scene,seconds,connection,revision,options]);

  useEffect(()=>{
    if(!query)return;
    let live=true;
    async function check() {
      try {
        const probe=await request('check',{deviceId:query.deviceId,scene:query.scene,seconds:query.seconds,
          options:query.options,autoSeconds:!query.options?.manualDuration&&!query.options?.rolling});
        if(!live)return;
        setResult({query,probe,check});
        return probe;
      } catch(error) {
        if(live)setResult({query,error:error.message});
      }
    }
    // Coalesce quick menu changes and React's development remount.
    const timer=setTimeout(check,120);
    return ()=>{live=false;clearTimeout(timer);};
  },[query,request]);

  const current=query && result?.query===query ? result : null;
  async function startToken() {
    let probe=current?.probe;
    if(!probe?.ready)return;
    if(probe.expiresAt && Date.now()+1000>=probe.expiresAt)probe=await current.check();
    return probe?.ready ? probe.token : undefined;
  }
  return {probe:current?.probe,error:current?.error,checking:Boolean(query&&!current),
    refresh:()=>setRevision(value=>value+1),startToken};
}
