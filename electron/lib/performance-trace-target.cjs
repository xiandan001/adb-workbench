'use strict';
const {appName}=require('./reproduction-target.cjs');

// Fixed commands only. Keep the device probe to two ADB round trips. Failure to
// read optional metadata on locked-down builds must not block a system trace.
const profileCommand=[
  'getprop ro.product.model','getprop ro.build.fingerprint',
  'echo __display','dumpsys SurfaceFlinger --latency 2>/dev/null | head -n 1',
  'wm size 2>/dev/null','echo __focus',
  // On Android 17, the windows-only dump may omit the active display and focused task.
  'dumpsys window 2>/dev/null | grep -E "mCurrentFocus=|mFocusedApp=|topResumedActivity=" | head -n 8',
  'echo __process','ps -A -o PID,NAME 2>/dev/null | head -n 4096','echo __end'
].join('; ');

function targetProfile(lines,requested='',boot=false) {
  const [model,firmware]=lines;
  const display=lines.indexOf('__display'),focus=lines.indexOf('__focus'),ps=lines.indexOf('__process');
  if(display<0||focus<=display||ps<=focus)return {};
  const period=Number(lines[display+1]);
  const hz=period>0?1e9/period:0;
  const size=lines.slice(display+1,focus).map(line=>line.match(/size:\s*(\d{2,5}x\d{2,5})/)?.[1]).filter(Boolean).at(-1);
  const names=lines.slice(focus+1,ps).join('\n');
  const foregroundPackage=appName(names.match(/mCurrentFocus=.*?([\w.]+)\//)?.[1]||
    names.match(/(?:mFocusedApp|topResumedActivity)=.*?([\w.]+)\//)?.[1]);
  const packageName=boot?'':requested||foregroundPackage;
  const pids=lines.slice(ps+1).flatMap(line=>{
    const m=/^\s*(\d+)\s+([\w.]+)\s*$/.exec(line);
    return m&&m[2]===packageName?[Number(m[1])]:[];
  });
  return {model:model?.slice(0,120),firmware:firmware?.slice(0,256),foregroundPackage,
    resolution:size,refreshHz:hz>=10&&hz<=1000?Number(hz.toFixed(2)):undefined,
    packageName,targetPid:pids.length===1?pids[0]:undefined};
}

function captureOptions(input={},scene) {
  const packageName=input?.packageName||'';
  if(packageName!==appName(packageName))throw Object.assign(Error('invalid'),{code:'invalid'});
  const rolling=input?.rolling===true;
  if(rolling&&(scene==='boot'||input.joint||input.stacks||input.heap))throw Object.assign(Error('invalid'),{code:'invalid'});
  return {packageName:scene==='boot'?'':packageName,stacks:scene!=='boot'&&input?.stacks===true,heap:scene!=='boot'&&input?.heap===true,
    joint:scene!=='boot'&&input?.joint===true,trigger:scene!=='boot'&&input?.trigger===true,rolling};
}

function publicTarget(job) {
  if(!job.capture)return {};
  const {capture,model,firmware,foregroundPackage,packageName,appVersion,targetPid,refreshHz,resolution,sdk}=job;
  return {capture,model,firmware,foregroundPackage,packageName,appVersion,targetPid,refreshHz,resolution,sdk,
    canRetest:Boolean((job.proof?.boot||job.proof?.assetKey)&&job.digest&&job.bytes&&['completed','stopped'].includes(job.status)),
    ...(job.baselineId&&{baselineId:job.baselineId}),
    ...(job.trigger&&{trigger:job.trigger}),...(job.triggerLoss&&{triggerLoss:true}),
    ...(job.reproductionId&&{reproductionId:job.reproductionId,jointPartial:job.jointPartial})};
}
module.exports={targetProfile,captureOptions,publicTarget,profileCommand};
