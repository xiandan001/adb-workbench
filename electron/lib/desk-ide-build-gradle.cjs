'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs/promises');
const { spawn, execFile } = require('node:child_process');
const { sanitize } = require('./ai-workspace-evidence.cjs');
const { buildEnvironment } = require('./desk-ide-build-environment.cjs');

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

async function assemble({ root, module, variant, variants, signal, progress, check, studio, script }) {
  const wrapper = path.join(root, windows ? 'gradlew.bat' : 'gradlew');
  const stat = await fs.lstat(wrapper).catch(() => null);
  if (!stat?.isFile() || stat.nlink !== 1 || await fs.realpath(wrapper) !== wrapper) throw failure('WRAPPER');
  const prefix = module === ':' ? ':' : module + ':';
  const projectUri = pathToFileURL(root).href + '/';
  const projectPath = root.replaceAll('\\','/') + '/';
  const names = variants || [variant];
  const suffixes = names.map(name => name[0].toUpperCase() + name.slice(1));
  const tasks = suffixes.map(suffix => prefix + 'assemble' + suffix);
  // Only a fixed wrapper, allowlisted task tokens and an optional host-created
  // init script. No project paths, package names or credentials in the argv.
  if (!tasks.length || tasks.length > 8 || script && tasks.length > 1 || new Set(tasks).size !== tasks.length ||
      tasks.some(task=>!/^(?::[a-zA-Z0-9_.-]+)*:assemble[A-Za-z0-9_]+$/.test(task))) throw failure('INVALID');
  const args = [...tasks, '--console=plain', '--no-daemon'];
  if (script) args.push('--no-configuration-cache','--init-script',script);
  const command = windows ? systemTool('cmd.exe') : '/bin/sh';
  const argv = windows ? ['/d', '/v:off', '/c', '.\\gradlew.bat', ...args] : ['./gradlew', ...args];
  progress({stage:'build', line:tasks.join(' '), percent:5});
  const env = windows ? await buildEnvironment(root,studio) : process.env;
  await check();
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd:root, env, shell:false, windowsHide:true, detached:!windows,
      stdio:['ignore','pipe','pipe'] });
    let stopped, javaError = false, signingError = false, pending, outputTimer, percent = 5;
    const packages = new Map();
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
    function flush() {
      if (pending && !stopped) {
        const lines = diagnostics.size ? diagnostics : [pending];
        for (const text of lines) progress({stage:'build', line:sanitize(text).slice(0, 450), percent});
      }
      diagnostics.clear();
      pending = outputTimer = null;
    }
    function line(text) {
      let value = text.slice(0, 1024).trim();
      if (!value || stopped) return;
      if (value.startsWith('> Task ' + prefix)) {
        const name = value.slice(7 + prefix.length);
        const index = suffixes.findIndex(suffix=>name.split(' ',1)[0] === 'package' + suffix);
        const packaging = index >= 0;
        if (packaging && !/(?: FAILED| SKIPPED| NO-SOURCE)$/.test(name))
          packages.set(names[index],name === 'package' + suffixes[index] + ' UP-TO-DATE');
        percent = Math.max(percent, packaging ? 65 : /dex/i.test(name) ? 55 : /^compile/.test(name) ? 35 : 15);
      }
      if (/JAVA_HOME|requires (?:at least )?Java \d+|UnsupportedClassVersionError|Unsupported class file major version|No matching toolchains/i.test(value)) javaError = true;
      if (script && /Signing (?:configuration|variant|certificate|override)|validateSigning.*FAILED|Keystore|Failed to read key/i.test(value)) signingError = true;
      if (script && !/^> Task (?::[\w.-]+)+(?: UP-TO-DATE| FROM-CACHE| NO-SOURCE| SKIPPED| FAILED)?$/.test(value)) return;
      // Preserve relative compiler locations for the host's bounded source
      // lookup. Absolute paths outside the selected project are still scrubbed.
      if (!script && /(?:\.kt|\.kts|\.java):\d+/.test(value))
        value = value.replaceAll(projectUri,'').replaceAll(root + path.sep,'').replaceAll(projectPath,'');
      if (diagnostics.size < 4 && /(?:^e:|\berror\b|failed for task|JAVA_HOME|^> (?!Task |Run with |Get more help))/.test(value))
        diagnostics.add(value);
      pending = value;
      outputTimer ||= setTimeout(flush, 125);
    }
    for (const stream of [child.stdout, child.stderr]) {
      let tail = '';
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        const lines = (tail + chunk).split(/[\r\n]+/);
        tail = lines.pop().slice(0, 1024);
        for (const text of lines) line(text);
      });
      stream.on('end', () => line(tail));
    }
    child.once('error', () => { stopped ||= 'WRAPPER'; });
    child.once('close', code => {
      signal.removeEventListener('abort', cancel);
      clearTimeout(timeout);
      clearTimeout(outputTimer);
      flush();
      if (stopped || code !== 0) reject(failure(stopped || (javaError ? 'JAVA' : signingError ? 'SIGNING' : 'BUILD')));
      else resolve({upToDate:packages.get(variant)===true,packages});
    });
  });
}

module.exports = { assemble };
