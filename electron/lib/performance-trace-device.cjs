'use strict';
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {profileCommand,targetProfile}=require('./performance-trace-target.cjs');
const {PROFILE,channelProof}=require('./device-channel-link.cjs');
const bootConfig='/data/misc/perfetto-configs/boottrace.pbtxt';
const bootOutput='/data/misc/perfetto-traces/boottrace.perfetto-trace';
const directory='/data/misc/perfetto-traces';
const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
function output(job) {
  if(!/^[a-f0-9-]{36}$/.test(job.id))fail('invalid');
  return job.scene==='boot'?bootOutput:directory+'/veylo-'+job.id+'.perfetto-trace';
}

function createTraceDevice({runAdb,resolveDeviceRef,userData}) {
  const bind=id=>resolveDeviceRef(id,{requireBinding:true});
  const shell=(ref,command,options={})=>runAdb(['-s',ref.id,'shell','-T',command],{
    deviceRef:ref,timeoutMs:6000,maxBuffer:1024*1024,...options});
  async function check(ref,command,code='permission') {
    const result=await shell(ref,command);
    if(!result.ok)fail(code);
    return String(result.stdout).trim();
  }
  async function identity(ref) {
    const [serial,boot,uptime]=(await check(ref,'getprop ro.boot.serialno; cat /proc/sys/kernel/random/boot_id; cat /proc/uptime')).split(/\r?\n/);
    if(!serial||!boot||/^(?:unknown|0123456789abcdef|0+)$/i.test(serial)||!/^[a-z0-9_.-]{6,160}$/i.test(serial)||!/^[a-f0-9-]{36}$/i.test(boot))fail('changed');
    return {serial:hash(serial),boot,uptime:Number.parseFloat(uptime)};
  }
  async function probe(ref,scene,options={}) {
    // Keep disk and permission fields aligned if the build hides load statistics.
    const result=await shell(ref,'getprop ro.build.version.sdk; printf "%s\\n" "$(nproc 2>/dev/null)" "$(cat /proc/loadavg 2>/dev/null)"; '+
      'df -k /data | tail -n 1; test -w '+directory+' && echo writable || echo denied; '+profileCommand+'; '+PROFILE+'; true');
    if(!result.ok)fail('disconnected');
    const [sdk,cores,loads,disk,permission,...profile]=String(result.stdout).trim().split(/\r?\n/);
    const sources=await shell(ref,'perfetto --query');
    const host=await fs.statfs(userData);
    const {boot,assetKey}=channelProof(profile.slice(profile.indexOf('__end')+1).join('\n'));
    const data={target:targetProfile(profile,options.packageName,scene==='boot'),proof:{boot,assetKey},
      sdk:Number(sdk),cores:Number(cores),load:Number.parseFloat(loads),writable:permission==='writable',
      sources:sources.ok?String(sources.stdout):'',freeKiB:Number(disk?.trim().split(/\s+/)[3]),
      hostFreeKiB:Math.floor(host.bavail*host.bsize/1024)};
    if (scene==='boot') {
      // Never replace an existing configuration/output or a pending request.
      const ready=await shell(ref,'test -w /data/misc/perfetto-configs && test ! -e '+bootConfig+' && test ! -e '+bootOutput+
        ' && test "$(getprop persist.debug.perfetto.boottrace)" != 1 && command -v sha256sum');
      data.bootWritable=ready.ok;
      if(ready.ok)data.bootIdentity=await identity(ref);
    }
    return data;
  }
  async function ownsBoot(job) {
    const current=await check(job.ref,'sha256sum '+bootConfig,'changed');
    if(current.split(/\s+/)[0]!==job.bootDigest)fail('changed');
  }
  async function begin(job) {
    // Fixed categories, bounded integers and validated package IDs only.
    const file=output(job);
    if(job.config.includes("'"))fail('invalid');
    if(job.scene==='boot'){
      const text='# veylo-'+job.id+'\n'+job.config;
      job.bootDigest=hash(text);
      await check(job.ref,"set -C && printf '%s' '"+text+"' > "+bootConfig);
      await ownsBoot(job);
      try {
        await check(job.ref,'setprop persist.debug.perfetto.boottrace 1 && test "$(getprop persist.debug.perfetto.boottrace)" = 1');
      } catch(error) {
        await ownsBoot(job);
        await check(job.ref,'rm '+bootConfig);
        throw error;
      }
      return;
    }
    await check(job.ref,"test ! -e "+file+" && printf '%s' '"+job.config+"' | perfetto --txt -c - -o "+file+' --detach='+job.id,'start_failed');
  }
  async function stop(job) {
    if(job.scene==='boot'){
      const ref=bind(job.deviceId),current=await identity(ref);
      if(current.serial!==job.bootIdentity.serial||current.boot!==job.bootIdentity.boot)fail('changed');
      job.ref=ref;
      await ownsBoot(job);
      await check(job.ref,'setprop persist.debug.perfetto.boottrace 0 && rm '+bootConfig);
    } else await check(job.ref,'perfetto --attach='+job.id+' --stop','interrupted');
  }
  async function recover(job,ref) {
    const after=await identity(ref);
    if(after.serial!==job.bootIdentity?.serial)fail('changed');
    if(after.boot===job.bootIdentity.boot||!(after.uptime>job.seconds+3))fail('waiting');
    await ownsBoot({...job,ref});
  }
  const chunkSize=8*1024*1024;
  async function read(job,offset) {
    if(!Number.isSafeInteger(offset)||offset<0)fail('invalid');
    // A text-mode adb shell on Windows can expand LF bytes to CRLF, corrupting
    // protobuf lengths and the offset used for the next incremental read.
    const result=await runAdb(['-s',job.ref.id,'exec-out','tail -c +'+(offset+1)+' '+output(job)+' | head -c '+chunkSize],{
      deviceRef:job.ref,timeoutMs:20000,encoding:'buffer',maxBuffer:chunkSize+1});
    if(!result.ok)fail('disconnected');
    return Buffer.from(result.stdout);
  }
  async function release(job) {
    if(job.scene==='boot')await ownsBoot(job);
    // Remove only our generated remote copy, and only after the exact digest
    // has been persisted locally. Never touch other traces or previous files.
    const file=output(job), digest=await check(job.ref,'sha256sum '+file,'changed');
    if(digest.split(/\s+/)[0]!==job.digest)fail('changed');
    await check(job.ref,'rm '+file+(job.scene==='boot'?' '+bootConfig:''));
  }
  function clock(ref) {
    return require('./reproduction-clock.cjs').sampleClock(async()=>{
      const result=await shell(ref,'cat /proc/uptime; cat /proc/sys/kernel/random/boot_id',{timeoutMs:1500,maxBuffer:512});
      return result.ok?result.stdout:'';
    });
  }
  const version=(ref,name)=>require('./reproduction-target.cjs').readAppVersion(ref.id,ref,name,
    {resolve:(id,binding)=>resolveDeviceRef(id,{deviceRef:binding,requireBinding:true}),adb:runAdb});
  return {bind,probe,begin,stop,recover,read,release,clock,version,chunkSize};
}
module.exports={createTraceDevice};
