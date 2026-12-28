'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { isUtf8 } = require('node:buffer');
const { spawn, execFile } = require('node:child_process');
const { sanitize } = require('./ai-workspace-evidence.cjs');
const { resolveBuildEnvironment } = require('./desk-ide-build-environment.cjs');
const { checkBuildSources } = require('./desk-ide-build-source-check.cjs');
const { createBuildDiagnostics } = require('./desk-ide-build-diagnostics.cjs');

const windows = process.platform === 'win32';
const systemTool = name => path.join(process.env.SystemRoot, 'System32', name);
const failure = code => Object.assign(new Error(code), { code });

// Never stop an existing Gradle daemon or any other project's Java processes.
function stopTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (windows) {
    execFile(systemTool('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
      { windowsHide:true, timeout:5000 }, error => { if (error) child.kill(); });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  }
}

function describeTask(task) {
  const name=task.slice(task.lastIndexOf(':')+1);
  if (/^(?:assemble|package(?!.*Resources)|bundle.*Apk|sign.*Apk)/i.test(name)) return ['package',65];
  if (/dex|r8|proguard|minify/i.test(name)) return ['dex',55];
  if (/^compile.*(?:JavaWithJavac|Kotlin|Aidl|Ndk|Sources)|^k(?:sp|apt)/i.test(name)) return ['compile',35];
  if (/Resources|Manifest|Assets|ResValues|Shaders/i.test(name)) return ['resources',22];
  return ['prepare',15];
}

// Split raw bytes at line boundaries before decoding. The Windows wrapper
// can emit local-codepage javac diagnostics alongside Gradle's UTF-8 text.
let legacyDecoder;
function decodeLine(raw) {
  if (!/[^\x00-\x7f]/.test(raw)) return raw;
  const bytes = Buffer.from(raw, 'latin1');
  if (isUtf8(bytes)) return bytes.toString('utf8');
  legacyDecoder ??= new TextDecoder('gb18030');
  return legacyDecoder.decode(bytes);
}

function statusOf(line) {
  const match=/^> Task ((?::[\w.-]+)+)(?: UP-TO-DATE| FROM-CACHE| NO-SOURCE| SKIPPED| FAILED)?$/.exec(line);
  if (match && match[1].length<=320) {
    const [phase,percent]=describeTask(match[1]);
    return {phase,percent,task:match[1]};
  }
  if (/^(?:Downloading |Resolving |[> ]*Resolve dependencies)/i.test(line)) return {phase:'download',percent:9};
  if (/^> Configure project|^Configuration on demand/i.test(line)) return {phase:'configure',percent:12};
  if (/^Starting a Gradle Daemon|^To honour the JVM settings/i.test(line)) return {phase:'daemon',percent:7};
  return null;
}

async function assemble({ root, module, moduleDir, variant, variants, signal, progress, check, studio, script }) {
  const wrapper = path.join(root, windows ? 'gradlew.bat' : 'gradlew');
  const stat = await fs.lstat(wrapper).catch(() => null);
  if (!stat?.isFile() || stat.nlink !== 1 || await fs.realpath(wrapper) !== wrapper) throw failure('WRAPPER');
  const prefix = module === ':' ? ':' : module + ':';
  const names = variants || [variant];
  const suffixes = names.map(name => name[0].toUpperCase() + name.slice(1));
  const tasks = suffixes.map(suffix => prefix + 'assemble' + suffix);
  // Only a fixed wrapper, allowlisted task tokens and an optional host-created
  // init script. No project paths, package names or credentials in the argv.
  if (!tasks.length || tasks.length > 8 || script && tasks.length > 1 || new Set(tasks).size !== tasks.length ||
      tasks.some(task=>!/^(?::[a-zA-Z0-9_.-]+)*:assemble[A-Za-z0-9_]+$/.test(task))) throw failure('INVALID');
  progress({stage:'build',phase:'environment',line:tasks.join(' '),percent:2});
  const {env,javaSource,gradleSource,javaMajor,gradleVersion} = windows
    ? await resolveBuildEnvironment(root,studio) : {env:process.env};
  // Let the wrapper select a compatible daemon, including Studio's. Honor
  // org.gradle.daemon=false and keep unknown build environments isolated.
  const reuse = javaSource === 'studio' || (gradleSource === 'studio' && !!javaMajor);
  const args = [...tasks, '--console=plain'];
  if (!reuse) args.push('--no-daemon');
  if (script) args.push('--no-configuration-cache','--init-script',script);
  const command = windows ? systemTool('cmd.exe') : '/bin/sh';
  const argv = windows ? ['/d', '/v:off', '/c', '.\\gradlew.bat', ...args] : ['./gradlew', ...args];
  let toolchain={javaSource,gradleSource,javaMajor,gradleVersion,daemon:reuse?'auto':'isolated'};
  progress({stage:'build',phase:'sources',toolchain,percent:4});
  // File filters can give Electron and the configured JDK different views.
  // This sample is advisory only. Never log its bytes, file path or an error.
  const sourceWarning=Boolean(await checkBuildSources(root,moduleDir ?? module,{signal}));
  await check();
  progress({stage:'build',phase:'wrapper',percent:5,sourceWarning});
  const result = new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd:root, env, shell:false, windowsHide:true, detached:!windows,
      stdio:['ignore','pipe','pipe'] });
    let stopped, javaError = false, signingError = false, pending, outputTimer, percent = 5;
    const packages = new Map();
    const compiler = createBuildDiagnostics(root,{signed:!!script});
    let status, lastTask, lastCause, lastReport=Date.now();
    const diagnostics = new Set();
    const stop = code => {
      if (stopped) return;
      stopped = code;
      stopTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const cancel = () => stop('STALE');
    const timeout = setTimeout(() => stop('TIMEOUT'), 30 * 60 * 1000);
    signal.addEventListener('abort', cancel, {once:true});

    // Retain the cause even when Gradle prints all its help text in one chunk.
    function flush(failed = false) {
      const problem = failed && !stopped ? compiler.result() : null;
      if (!stopped && (pending || status || problem)) {
        lastReport=Date.now();
        const lines = problem && lastCause ? [lastCause] : diagnostics.size ? [...diagnostics] : [pending];
        for (const text of lines) progress({stage:'build', line:text ? sanitize(text).slice(0,450) : undefined,
          percent, phase:status?.phase, task:lastTask, ...(problem && {problem})});
      }
      diagnostics.clear();
      status = pending = outputTimer = null;
    }
    function line(text) {
      const value = text.slice(0, 1024).trim();
      if (!value || stopped) return;
      const update=statusOf(value);
      if (reuse && toolchain.daemon==='auto' && update?.phase==='daemon') {
        toolchain={...toolchain,daemon:/^Starting a Gradle Daemon/i.test(value)?'started':'isolated'};
        progress({stage:'build',phase:'daemon',toolchain,percent:7});
      }
      if (update) {
        status=update;
        if (update.task) lastTask=update.task;
        percent=Math.max(percent,update.percent);
        outputTimer ||= setTimeout(flush,125);
      }
      if (value.startsWith('> Task ' + prefix)) {
        const name = value.slice(7 + prefix.length);
        const index = suffixes.findIndex(suffix=>name.split(' ',1)[0] === 'package' + suffix);
        const packaging = index >= 0;
        if (packaging && !/(?: FAILED| SKIPPED| NO-SOURCE)$/.test(name))
          packages.set(names[index],name === 'package' + suffixes[index] + ' UP-TO-DATE');
      }
      if (/JAVA_HOME|requires (?:at least )?Java \d+|UnsupportedClassVersionError|Unsupported class file major version|No matching toolchains/i.test(value)) javaError = true;
      if (script && /Signing (?:configuration|variant|certificate|override)|validateSigning.*FAILED|Keystore|Failed to read key/i.test(value)) signingError = true;
      const safe = compiler.accept(value);
      if (safe) {
        if (diagnostics.size<4) diagnostics.add(safe);
        pending=lastCause=safe;
        outputTimer ||= setTimeout(flush,125);
        return;
      }
      // Diagnostic context can include source lines and secrets even on a default signing task.
      if (!update?.task && (script || !/^[a-zA-Z][\w.-]{0,48} (?:running|started|completed)$/.test(value))) return;
      pending = value;
      outputTimer ||= setTimeout(flush, 125);
    }
    for (const stream of [child.stdout, child.stderr]) {
      let tail = '';
      stream.setEncoding('latin1');
      stream.on('data', chunk => {
        if (!stopped && Date.now()-lastReport>=3000) {
          lastReport=Date.now();
          progress({stage:'build',percent,activityOnly:true});
        }
        const lines = (tail + chunk).split(/[\r\n]+/);
        tail = lines.pop().slice(0, 4096);
        for (const raw of lines) line(decodeLine(raw.slice(0,4096)));
      });
      stream.on('end', () => line(decodeLine(tail)));
    }
    child.once('error', () => { stopped ||= 'WRAPPER'; });
    child.once('close', code => {
      signal.removeEventListener('abort', cancel);
      clearTimeout(timeout);
      clearTimeout(outputTimer);
      flush(code !== 0);
      if (stopped || code !== 0) reject(failure(stopped || (javaError ? 'JAVA' : signingError ? 'SIGNING' : 'BUILD')));
      else resolve({upToDate:packages.get(variant)===true,packages});
    });
  });
  try {
    return await result;
  } finally {
    if (reuse && script && !signal.aborted && toolchain.daemon==='auto') {
      const stamp=await fs.lstat(path.join(path.dirname(script),'daemon-reused')).catch(()=>null);
      if (stamp?.isFile() && stamp.size===0 && stamp.nlink===1)
        progress({stage:'build',toolchain:{...toolchain,daemon:'reused'}});
    }
  }
}

module.exports = { assemble };
