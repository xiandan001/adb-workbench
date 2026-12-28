'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { assemble } = require('./desk-ide-build-gradle.cjs');
const { validPackage, outputs, inspect } = require('./desk-ide-build-apk.cjs');
const { overrideRequested, initScript, unsignedScript, certificate } = require('./desk-ide-build-signing.cjs');
const { prepareExternal, signExternal, publishSigned } = require('./desk-ide-build-external.cjs');
const { inventory } = require('./package-inventory.cjs');

const refuse = code => { throw Object.assign(new Error(code), { code }); };
function segments(value, separator) {
  if (typeof value !== 'string' || value.length > 240) refuse('INVALID');
  const parts = value === '' ? [] : value.split(separator);
  if (parts.length > 8 || parts.some(part => !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(part) ||
    /\.$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) refuse('INVALID');
  return parts;
}

async function project({root,module,moduleDir,variant,packageName,deploy}) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || /^[\\/]{2}/.test(root) || path.dirname(root) === root ||
    typeof module !== 'string' || !module.startsWith(':') || typeof variant !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(variant) || typeof deploy !== 'boolean' ||
    packageName !== undefined && packageName !== '' && !validPackage(packageName)) refuse('INVALID');
  const parts = segments(module.slice(1), ':');
  const dir = path.join(root, ...(moduleDir === undefined ? parts : segments(moduleDir, '/')));
  if (await fs.realpath(root) !== root || await fs.realpath(dir) !== dir || !(await fs.lstat(dir)).isDirectory()) refuse('STALE');
  return path.join(dir, 'build', 'outputs', 'apk');
}

function binding({resolve,deviceId,deviceRef}) {
  if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 256 || deviceRef?.transport !== 'adb' ||
    deviceRef.id !== deviceId || !deviceRef.transportId || !deviceRef.serverSession) refuse('OFFLINE');
  try { resolve(deviceId, {deviceRef, requireBinding:true}); }
  catch (error) { refuse(error.code === 'DEVICE_CHANGED' ? 'DEVICE_CHANGED' : 'OFFLINE'); }
}

async function command({adb,deviceId,deviceRef,signal}, check, stage, args, timeoutMs) {
  await check();
  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = AbortSignal.any([signal,deadline]);
  let child, release;
  // The runtime serializes requests by device. While queued, cancellation must
  // unblock this job immediately and prevent the queued operation from starting.
  const queued = new Promise(resolve => { release = resolve; });
  const cancel = () => child ? child.kill() : release({cancelled:true});
  stop.addEventListener('abort', cancel, {once:true});
  try {
    const request = adb(['-s', deviceId, ...args], {deviceRef, timeoutMs, signal, maxBuffer:256*1024,
      isCancelled:() => stop.aborted, onProcess:proc => { child = proc; if (stop.aborted) cancel(); }});
    const result = await Promise.race([request,queued]);
    await check();
    if (result.timedOut || deadline.aborted) refuse('TIMEOUT');
    const output = String(result.stdout || '');
    const combined = output + '\n' + (result.stderr || '');
    // am start uses exit 1 as well as exit 0 for an unresolvable launcher
    // intent. Permission errors, timeouts and other failures are not this case.
    if (stage === 'LAUNCH' && !/^(?:Failure|Exception|SecurityException|Status:|Error:(?! Activity not started, unable to resolve Intent\b))/im.test(combined) &&
        /^Error: Activity not started, unable to resolve Intent(?:\s*\{[^\r\n]*\})?\s*$/im.test(combined)) return null;
    if (!result.ok || /^(?:Failure|Error|Exception|SecurityException)\b/im.test(combined)) refuse(stage);
    return output;
  } finally {
    stop.removeEventListener('abort', cancel);
  }
}

async function deploy(options, check, copy, result) {
  const {progress,deviceId} = options;
  progress({stage:'install', percent:80});
  try {
    const output = await command(options, check, 'INSTALL', ['install','-r',copy], 180000);
    if (!/^Success\s*$/m.test(output)) refuse('INSTALL');
  } finally { inventory.invalidate(deviceId); }
  progress({stage:'launch', percent:95, installed:true});
  const output = await command(options, check, 'LAUNCH', ['shell','am','start','-W',
    '-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-p',result.packageName], 30000);
  if (output === null) return {installed:true,noLauncher:true};
  const activity = /^Activity:\s*(\S+)/m.exec(output)?.[1];
  if (!/^Status:\s*ok\s*$/m.test(output) || !activity?.startsWith(result.packageName + '/')) refuse('LAUNCH');
  return {activity:activity.slice(0, 300)};
}

async function runBuild({externalSigning,...options}) {
  const key = externalSigning == null ? null : {...externalSigning};
  const {signal,progress,verifyFiles,variant} = options;
  const check = async () => {
    if (signal.aborted) refuse('STALE');
    try { await verifyFiles(); } catch { refuse('STALE'); }
    if (signal.aborted) refuse('STALE');
    if (options.deploy) binding(options);
  };
  let temporary, stage;
  try {
    const output = await project(options).catch(error => refuse(error.code === 'INVALID' ? 'INVALID' : 'STALE'));
    const override = overrideRequested(options);
    await check();
    const tools = key && await prepareExternal(options,key);
    if (options.deploy || override || key) {
      const temp = await fs.realpath(os.tmpdir());
      const relative = path.relative(options.root,temp);
      if (!path.isAbsolute(relative) && !relative.startsWith('..'+path.sep) && relative !== '..') refuse('INVALID');
      temporary = await fs.mkdtemp(path.join(temp,'veylo-ide-'));
    }
    const base = key ? path.join(temporary,'module','outputs','apk') : output;
    const before = await outputs(base, variant, signal, key ? undefined : options.root, options).catch(() => refuse(signal.aborted ? 'STALE' : 'APK'));
    const script = key ? await unsignedScript(options,temporary) : override && await initScript(options,temporary);
    const started = Date.now();
    const {upToDate} = await assemble({...options, check, script});
    await check();
    progress({stage:override ? 'sign' : 'build', phase:'inspect', percent:70});
    const signer = override && await certificate(temporary);
    if (key) stage = await fs.mkdtemp(path.join(path.dirname(temporary),'veylo-apk-'));
    let copy = (key || options.deploy) && path.join(stage || temporary, 'app.apk');
    let result = await inspect({...options, base, before, started, upToDate, copy, signer});
    if (override) Object.assign(result,{signingConfig:options.signingConfig,signerSha256:signer});
    if (key) {
      await check();
      progress({stage:'sign',percent:75});
      const signed = path.join(stage,'signed.apk');
      const name = path.basename(result.apk);
      if ([key.storePassword,key.keyPassword].some(secret=>secret&&name.includes(secret))) refuse('EXTERNAL_OUTPUT');
      result = await signExternal(options,key,tools,copy,signed,result.packageName);
      await check();
      result.apk = await publishSigned(options,output,signed,result,name);
      copy = signed;
    }
    await check();
    if (options.preserve) result = await options.preserve(result);
    if (options.deploy) Object.assign(result,await deploy(options, check, copy, result));
    progress({stage:options.deploy ? 'launch' : key || override ? 'sign' : 'build', percent:100});
    return result;
  } finally {
    await Promise.all([stage,temporary].filter(Boolean).map(dir => fs.rm(dir,{recursive:true,force:true,maxRetries:3})));
  }
}

// Only compile-only default variants can share a Gradle process. A package
// task's UP-TO-DATE evidence belongs exclusively to its exact module/variant.
async function runBuildGroup({root,module,moduleDir,studio,items,signal,verifyFiles,progress}){
  if(items.length<2||items.length>8||items.some(item=>item.deploy||item.signingConfig||item.externalSigning))refuse('INVALID');
  const check=async()=>{
    signal.throwIfAborted();
    try{await verifyFiles();}catch{refuse('STALE');}
    signal.throwIfAborted();
  };
  const targets=[];
  for(const item of items){
    const options={...item,root,module,moduleDir,deploy:false,signal};
    const base=await project(options);
    const before=await outputs(base,item.variant,signal,root,options);
    // Shared output-metadata.json describes only the last packaged flavor.
    // Let the batch snapshot each APK before the next task overwrites it.
    if(before.custom&&targets.some(target=>target.before.custom===before.custom))return null;
    targets.push({...options,base,before});
  }
  // On a fresh checkout no output metadata exists yet.
  const moduleRoot=path.resolve(targets[0].base,'../../..');
  if(await require('./desk-ide-discovery.cjs').usesTaskSelection(root,moduleRoot,signal))return null;
  const started=Date.now();
  const variants=items.map(item=>item.variant);
  const {packages}=await assemble({root,module,moduleDir,studio,variants,signal,progress,check});
  await check();
  if(variants.some(name=>!packages.has(name)))refuse('BUILD');
  return new Map(targets.map(target=>[target.variant,report=>{
    const upToDate=packages.get(target.variant);
    const suffix=target.variant[0].toUpperCase()+target.variant.slice(1);
    report?.({line:'> Task '+(module===':'?'':module)+':package'+suffix+(upToDate?' UP-TO-DATE':''),percent:70});
    return inspect({...target,started,upToDate});
  }]));
}

module.exports = { runBuild, runBuildGroup };
