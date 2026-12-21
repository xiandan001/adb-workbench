const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {credible,serialHash,verifyBootTarget}=require('./post-flash-target.cjs');

function evaluate(expected,value,validate=v=>v===expected){
  const available=typeof value==='string' && value.length>0 && value.length<=250 && !/permission denied|securityexception|^(?:null|unknown|undefined)$|[\x00-\x1f]/i.test(value);
  return {expected,actual:available?value:null,status:available?validate(value)?'pass':'fail':'unknown'};
}
function observation(value){
  const {actual}=evaluate(null,value);
  return {actual,status:actual?'observed':'unknown'};
}
function radioCheck(value,expected,link){
  const actual=['0','1'].includes(value)?value:null;
  const connection=expected==='connected'&&['connected','disconnected'].includes(link)?link:null;
  let status='unknown';
  if(actual!==null){
    if(expected==='observe')status='observed';
    else if(expected==='connected')status=actual!=='1'||connection==='disconnected'?'fail':connection==='connected'?'pass':'unknown';
    else status=actual===expected?'pass':'fail';
  }
  return {expected,actual,connection,status};
}
function assess(sample,request,basic){
  const checks={build:request.build?evaluate(request.build,sample.build):observation(sample.build),wifi:radioCheck(sample.wifi,request.wifi,sample.wifiLink),
    bluetooth:radioCheck(sample.bluetooth,request.bluetooth,sample.bluetoothLink)};
  if(basic)Object.assign(checks,{
    android:observation(sample.android),packages:evaluate('found',sample.packages),
    display:evaluate(null,sample.display,value=>/^[1-9]\d{1,4}x[1-9]\d{1,4}$/.test(value)),
  });
  if(request.packageName) Object.assign(checks,{app:evaluate(request.version,sample.app),ready:evaluate('running',sample.ready)});
  if(request.power) checks.power=evaluate('pass',sample.power);
  const verdicts=Object.values(checks).map(x=>x.status);
  if(basic)checks.wake=observation(sample.wake);
  return {checks,functional:verdicts.includes('fail')?'fail':verdicts.includes('unknown')?'unknown':'pass'};
}

const basicRequest={build:'',packageName:'',power:false,wifi:'observe',bluetooth:'observe'};
function createAcceptance({stations,inspect,profiles=[],publish=()=>{},now=Date.now,timeoutMs=120000,pollMs=1500,appWaitMs=30000,writing=()=>false,background=false}){
  let active,done;
  const armed=new Map(),receipts=new Map(),runs=new Map(),history=new Map();
  async function validate(input){
    const station=(await stations()).find(s=>s.id===input.stationId && s.revision===input.revision);
    if (!station || !credible(station.deviceId) || typeof input.build!=='string' || !input.build.trim() || input.build.length>250 ||
      (input.packageName && (!/^[a-zA-Z]\w*(?:\.\w+)+$/.test(input.packageName) || input.packageName.length>190 ||
        typeof input.version!=='string' || !input.version.trim() || input.version.length>100)) ||
      (input.power && (!station.serial || station.template?.protocol!=='xbh' || station.template.ruleVersion!==1))) throw Error('invalid-suite');
    const {wifi='observe',bluetooth='observe'}=input;
    if(![wifi,bluetooth].every(v=>['observe','0','1','connected'].includes(v)))throw Error('invalid-wireless');
    return {station,request:{build:input.build.trim(),packageName:input.packageName||'',version:input.packageName?input.version.trim():'',power:input.power===true,wifi,bluetooth}};
  }
  async function prepare({platform,firmwareId},input){
    if (!input) return armed.delete(platform);
    const suite=await validate(input);
    armed.set(platform,{firmwareId,suite});
  }
  function written(receipt){
    if(receipts.has(receipt.jobId))return;
    const profile=profiles.find(p=>p.sessionReview===true && p.platform===receipt.platform && p.product===receipt.product &&
      p.boardPlatform && p.adbVids?.length);
    receipt={...receipt,profile};
    receipts.set(receipt.jobId,receipt);
    if(receipts.size>32){
      const oldest=receipts.keys().next().value;
      receipts.delete(oldest); runs.delete(oldest); history.delete(oldest);
    }
    const preset=armed.get(receipt.platform);
    if(preset?.firmwareId===receipt.firmwareId){
      armed.delete(receipt.platform);
      launch(receipt,preset.suite);
    }else if(profile)launch(receipt,{request:basicRequest});
  }
  async function start(jobId,input){
    const receipt=receipts.get(jobId);
    if(!receipt) throw Error('unknown-write');
    if (runs.has(jobId)) return runs.get(jobId);
    return launch(receipt,await validate(input));
  }
  async function recheck(jobId,runId,platform,firmwareId){
    const receipt=receipts.get(jobId),previous=runs.get(jobId);
    if(!receipt||!previous||previous.runId!==runId||previous.endedAt==null||
       receipt.platform!==platform||receipt.firmwareId!==firmwareId)throw Error('stale-acceptance');
    const suite=previous.automatic?{request:basicRequest}:
      await validate({...previous.request,stationId:previous.stationId,revision:previous.revision});
    if(runs.get(jobId)!==previous || active || writing() ||
       (suite.station && serialHash(suite.station.deviceId)!==previous.serialHash) ||
       [...receipts.values()].some(r=>r!==receipt&&(!r.location||!receipt.location||r.location===receipt.location)&&r.writtenAt>=receipt.writtenAt))
      throw Error('changed-target');
    // A fresh read must not replay a write or replace the prior run on disk.
    history.set(jobId,[previous,...(history.get(jobId)||[])].slice(0,20));
    return launch(receipt,suite,previous.runId);
  }
  function launch(receipt,{station,request},recheckOf){
    const {jobId,platform,firmwareId,sha256,writtenAt}=receipt;
    if (!recheckOf && runs.has(jobId)) return runs.get(jobId);
    if(active) throw Error('busy');
    const ctrl=new AbortController();
    const record={runId:randomUUID(),recheckOf,jobId,platform,firmwareId,sha256,writtenAt,automatic:!station,
      stationId:station?.id,revision:station?.revision,product:receipt.product,serialHash:serialHash(station?.deviceId)||receipt.pin?.hash,
      ...(station?.board && {boardHash:station.board.digest}),
      startedAt:now(),deadline:now()+timeoutMs,request,phase:'waiting',write:'written',boot:'unknown',adb:'unknown',functional:'unknown',checks:{}};
    active={jobId,ctrl,runId:record.runId};
    const post=changes=>{
      Object.assign(record,changes);
      const latest=structuredClone(record);
      runs.set(jobId,latest);publish(latest);
      return latest;
    };
    const initial=post({});
    const timer=setTimeout(()=>ctrl.abort('timeout'),timeoutMs);
    if(background)timer.unref();
    done=(async()=>{
      let boot,appTimer;
      try{
        while(!ctrl.signal.aborted){
          if(station && !(await stations()).some(s=>s.id===station.id && s.revision===station.revision && s.deviceId===station.deviceId))
            return post({phase:'changed'});
          let reason;
          const data=await inspect(receipt,station,boot?{...request,power:false}:request,ctrl.signal,value=>{reason=value;});
          if(ctrl.signal.aborted)break;
          if(reason && reason!==record.reason){
            const state={reason,adb:reason==='booting'?'pass':'unknown'};
            if(['mismatch','ambiguous'].includes(reason))return post({...state,phase:'changed'});
            post(state);
          }
          if(data?.boot==='1'){
            if(!boot){
              const bootAt=data.bootAt||now();
              boot={bootAt,bootMs:recheckOf?null:bootAt-writtenAt,power:data.power,powerRef:data.powerRef,proof:data.proof};
            }
            if(boot.proof?.transport!==data.proof?.transport)return post({phase:'changed',reason:'mismatch'});
            const result=assess({...data,power:boot.power},request,!!receipt.profile);
            const sample={boot:'pass',adb:'pass',reason:null,serialHash:receipt.pin?.hash||record.serialHash,
              bootAt:boot.bootAt,bootMs:boot.bootMs,...result,proof:data.proof,powerRef:boot.powerRef};
            if(!request.packageName || result.checks.ready.status==='pass' || result.functional==='fail')
              return post({...sample,phase:'done'});
            if(!appTimer){
              appTimer=setTimeout(()=>ctrl.abort('app-timeout'),appWaitMs);
              post({...sample,phase:'checking-app'});
            }
          }
          await delay(pollMs,null,{signal:ctrl.signal,ref:!background});
        }
      }catch{
        if(!ctrl.signal.aborted)return post({phase:'unavailable'});
      }finally{
        clearTimeout(timer);clearTimeout(appTimer);active=null;
        const reason=boot&&ctrl.signal.reason==='timeout'?'app-timeout':ctrl.signal.reason;
        post({endedAt:now(),...(ctrl.signal.aborted && {phase:reason})});
      }
    })();
    return initial;
  }
  function state(platform,firmwareId,jobId){
    const row=runs.get(jobId);
    const run=row?.platform===platform && row?.firmwareId===firmwareId?row:null;
    return {prepared:Boolean(firmwareId && armed.get(platform)?.firmwareId===firmwareId),
      run,history:run?history.get(jobId)||[]:[],busy:!!active};
  }
  return {written,prepare,start,recheck,busy:()=>!!active,finished:()=>done,
    cancel:(id,runId)=>{if(active && active.jobId===id && (!runId||active.runId===runId))active.ctrl.abort('cancelled');},
    state};
}

async function readPower(station,signal) {
  const serial=require('./serial.cjs');
  const {inspectStationTargets}=require('./test-stations.cjs');
  const {compileTaskCommand,waitForSerialEvidence}=require('./task-rs232.cjs');
  const snapshot=serial.protocolDraftSnapshot([]);
  const ports=await serial.listProtocolPorts();
  const session=snapshot?.connection;
  if(!session?.sessionId || session.busy || inspectStationTargets({station,needsSerial:true,ports,serial:session}).issues.length || signal.aborted)return {};
  const lease=serial.reserveProtocolTask(session.sessionId);
  try{
    const tx=await lease.send(compileTaskCommand('lango-005'),signal);
    const evidence=await waitForSerialEvidence(lease,tx,signal);
    const status=evidence?.transaction.replyCheck?.status;
    return {power:status==='pass'||status==='fail'?status:null,powerRef:{sessionId:session.sessionId,tx}};
  }finally{lease.release();}
}
function makeInspector(queryUsb,adb,power=readPower){
  return async(receipt,station,request,signal,report=()=>{})=>{
    const checkedAdb=(args,opts)=>signal.aborted?null:adb(args,{...opts,signal});
    const target=async()=>verifyBootTarget(receipt,station,await queryUsb({signal}),checkedAdb,report);
    const first=await target();
    if(!first || signal.aborted) return null;
    const {profile}=receipt;
    const pkg=request.packageName;
    const lines=['getprop sys.boot_completed','getprop ro.build.display.id','settings get global wifi_on','settings get global bluetooth_on'];
    if(pkg)lines.push('dumpsys package '+pkg+' | grep -m1 versionName=', 'pidof '+pkg);
    lines.push('getprop ro.boot.hardware.revision','getprop ro.boot.hwrev');
    // Only return state tokens; never collect SSIDs, paired addresses or full dumps.
    const wifiAt=request.wifi==='connected'?lines.push(
      "cmd wifi status | sed -n 's/^Wifi is connected to .*/connected/p;s/^Wifi is not connected[[:space:]]*$/disconnected/p'")-1:-1;
    const btAt=request.bluetooth==='connected'?lines.push(
      "dumpsys bluetooth_manager | sed -n '/^[[:space:]]*AdapterProperties[[:space:]]*$/,/^[[:space:]]*State:/ {s/^[[:space:]]*ConnectionState: STATE_CONNECTED[[:space:]]*$/connected/p;s/^[[:space:]]*ConnectionState: STATE_DISCONNECTED[[:space:]]*$/disconnected/p;}'")-1:-1;
    const extraAt=lines.length;
    if(profile)lines.push('getprop ro.product.model','getprop ro.board.platform','getprop ro.build.version.release',
      'service check package','wm size','dumpsys power | grep -m1 mWakefulness=');
    const response=await checkedAdb(['-t',first.transport,'shell',lines.map(line=>'('+line+') 2>/dev/null; echo __V6_LINE__').join('; ')],{timeoutMs:6000,maxBuffer:4096});
    if(!response?.ok || signal.aborted){report('adb-error');return null;}
    const values=response.stdout.split('__V6_LINE__').map(v=>v.trim());
    const [boot,build,wifi,bluetooth,app,pids]=values;
    const hardware=values[pkg?6:4] || values[pkg?7:5];
    const bootAt=Date.now();
    const second=await target();
    if(!second || signal.aborted)return null;
    if(first.transport!==second.transport || first.location!==second.location || first.identity!==second.identity || first.hash!==second.hash){
      report('mismatch');return null;
    }
    const [model,board,android,service,size,wakefulness]=values.slice(extraAt);
    if(profile){
      if(values.length!==lines.length+1 || values.at(-1)!=='' || !model || !board){report('adb-error');return null;}
      if(model.replace(/_/g,'-')!==profile.product.replace(/_/g,'-') || board.toLowerCase()!==profile.boardPlatform){
        report('mismatch');return null;
      }
    }
    if(boot!=='1'){report('booting');return null;}
    const extra=request.power?await power(station,signal).catch(()=>({})):null;
    return {boot,build,wifi,bluetooth,bootAt,wifiLink:values[wifiAt],bluetoothLink:values[btAt],app:/^versionName=(.+)$/.exec(app)?.[1],
      android:/^\d[\w.-]{0,30}$/.test(android)?android:null,packages:/^Service package: (found|not found)$/.exec(service)?.[1],
      display:/^Physical size:\s*(\d+x\d+)$/m.exec(size)?.[1],wake:/^mWakefulness=(Awake|Asleep|Dozing|Dreaming)$/.exec(wakefulness)?.[1],
      ready:/^\d+(?:\s+\d+)*$/.test(pids)?'running':null,proof:{transport:first.transport,source:station?'usb-station-product':'usb-auto-product',
        ...(/^[a-z\d._-]{1,64}$/i.test(hardware || '') && {hardware})},...extra};
  };
}

function registerAcceptance({handle,active,queryUsb,adb,selection,profiles,onAcceptance}) {
  handle('library', require('./firmware-library.cjs').createLibraryHandler({ active, selection,
    directory: () => require('electron').app.getPath('userData') }));
  const stations=()=>require('./test-stations.cjs').getStationStore().list();
  let saving=Promise.resolve();
  const manager=createAcceptance({inspect:makeInspector(queryUsb,adb),stations,writing:active,profiles,background:true,publish:record=>{
    try{onAcceptance?.(record);}catch{record.storageError=true;}
    saving=saving.then(async()=>{
      const path=require('node:path');
      const root=path.join(require('electron').app.getPath('userData'),'post-flash-acceptance');
      await require('node:fs/promises').mkdir(root,{recursive:true});
      const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
      await atomicWriteAsync(path.join(root,record.runId+'.json'),JSON.stringify({...record,schemaVersion:1,source:'real'}));
    }).catch(()=>{record.storageError=true;});
  }});
  handle('acceptance',async(platform,input,frame)=>{
    const {action,jobId,firmwareId,suite}=input;
    if(action==='prepare'){
      const file=selection(platform);
      if(active() || !file || file.frame!==frame || file.id!==firmwareId)return {ok:false};
      await manager.prepare({platform,firmwareId},suite);
    } else if(action==='start'){
      if(active() || !jobId)return {ok:false};
      await manager.start(jobId,suite);
    } else if(action==='recheck'){
      const file=selection(platform);
      if(active()||!file||file.id!==firmwareId||file.frame!==frame)return {ok:false};
      await manager.recheck(jobId,input.runId,platform,firmwareId);
    } else if(action==='cancel')manager.cancel(jobId,input.runId);
    else if(action!=='state')return {ok:false};
    return {ok:true,...manager.state(platform,firmwareId,jobId)};
  });
  return manager;
}

module.exports={createAcceptance,verifyBootTarget,registerAcceptance,makeInspector};
