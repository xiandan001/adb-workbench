const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { findExecutable: findOnPath } = require('./ai-tools-launcher.cjs');
const { fail } = require('./ai-tools-file-safety.cjs');
const { tr } = require('./localization.cjs');

const CODEX_DETAILS_ARGS = Object.freeze([
  '-c', 'model_provider="openai"',
  '-c', 'chatgpt_base_url="https://chatgpt.com/backend-api/"',
  '-c', 'openai_base_url="https://chatgpt.com/backend-api/codex"',
  'app-server', '--listen', 'stdio://',
]);

function matchesArgs(value, expected) {
  return Array.isArray(value) && value.length === expected.length
    && expected.every((argument, index) => value[index] === argument);
}

const STATUS_ARGS = Object.freeze({
  codex: ['app-server', '--listen', 'stdio://'],
  claude: ['auth', 'status'],
});
const DISCOVERY_ONLY = new Set(['gemini', 'grok', 'opencode', 'openclaw', 'hermes', 'pi', 'mcode', 'kimi', 'agy']);
const PACKAGES = Object.freeze({ codex: '@openai/codex', claude: '@anthropic-ai/claude-code' });
const MAX_MANIFEST_BYTES = 64 * 1024;
const ENV_KEYS = /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|COMSPEC|HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_CACHE_HOME|XDG_STATE_HOME|XDG_RUNTIME_DIR|CODEX_HOME|CLAUDE_CONFIG_DIR|PI_CODING_AGENT_DIR)$/i;

function statusFailed() {
  return fail('AI_TOOLS_CLI_STATUS_FAILED', tr("AI 工具操作未完成，请检查配置或本地存储后重试"));
}
function cancelled() {
  return fail('AI_TOOLS_CANCELLED', tr("AI 工具操作已取消"));
}

function createAiCliStatusRunner({
  findExecutable = findOnPath, spawnProcess = spawn, io = fs.promises, environment = process.env,
  platform = process.platform, arch = process.arch, home = os.homedir(), timeoutMs = 5000, maxBytes = 32 * 1024,
} = {}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const localPath = file => typeof file === 'string' && !file.includes('\0') && paths.isAbsolute(file)
    && (!windows || /^[a-z]:[\\/]/i.test(file));
  const env = Object.fromEntries(Object.entries(environment).filter(([key]) => ENV_KEYS.test(key)));
  const pathFolders = String(Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] || '')
    .split(paths.delimiter).map(folder => folder.replace(/^"(.*)"$/, '$1')).filter(localPath).slice(0, 256);

  async function isFile(file) {
    try { const stat = await io.stat(file); return stat.isFile() && stat.size > 0; }
    catch { return false; }
  }

  async function nativeInPackage(command, manifestDirectory, packageParent) {
    const binary = command + '.exe';
    const platformPackage = PACKAGES[command] + '-win32-' + arch;
    const roots = [manifestDirectory, paths.join(manifestDirectory, 'node_modules', platformPackage),
      paths.join(packageParent, platformPackage)];
    const nativePath = command === 'codex'
      ? ['vendor', (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc', 'bin', binary]
      : [binary];
    const candidates = roots.map(root => paths.join(root, ...nativePath));
    if (command === 'claude') candidates.unshift(paths.join(manifestDirectory, 'bin', binary));
    for (const candidate of candidates) if (await isFile(candidate)) return { executable: candidate, prefix: [] };
    return null;
  }

  async function fromShim(command, shim) {
    const packageName = PACKAGES[command];
    if (!packageName) return null;
    const folder = paths.dirname(shim);
    // npm global Windows shims sit beside node_modules. A project's .bin shims sit inside it.
    const packageParent = paths.basename(folder).toLowerCase() === '.bin' ? paths.dirname(folder) : paths.join(folder, 'node_modules');
    const directory = paths.join(packageParent, packageName);
    const manifestFile = paths.join(directory, 'package.json');
    let manifest;
    try {
      const stat = await io.stat(manifestFile);
      if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return null;
      const bytes = await io.readFile(manifestFile);
      if (bytes.length > MAX_MANIFEST_BYTES) return null;
      manifest = JSON.parse(bytes.toString('utf8'));
    } catch { return null; }
    if (manifest?.name !== packageName) return null;
    if (arch === 'x64' || arch === 'arm64') {
      const native = await nativeInPackage(command, directory, packageParent);
      if (native) return native;
    }
    // Codex's JS wrapper forks the native executable. Keep status ownership on the native process.
    if (command === 'codex') return null;
    const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[command];
    if (typeof bin !== 'string' || !/^(?:\.\/)?(?:bin\/)?cli\.(?:m|c)?js$/.test(bin)) return null;
    const script = paths.join(directory, bin);
    if (!await isFile(script)) return null;
    for (const location of [folder, ...pathFolders]) {
      const executable = paths.join(location, 'node.exe');
      if (await isFile(executable)) return { executable, prefix: [script] };
    }
    return null;
  }

  async function resolve(command) {
    if (!windows) return null;
    const first = await findExecutable(command);
    if (localPath(first)) {
      const extension = paths.extname(first).toLowerCase();
      if (extension === '.exe' && await isFile(first)) return { executable: first, prefix: [] };
      if (['.cmd', '.bat'].includes(extension)) {
        const target = await fromShim(command, first);
        if (target) return target;
      }
    }
    for (const folder of pathFolders) {
      const executable = paths.join(folder, command + '.exe');
      if (await isFile(executable)) return { executable, prefix: [] };
      const shim = paths.join(folder, command + '.cmd');
      if (shim.toLowerCase() !== String(first).toLowerCase() && await isFile(shim)) {
        const target = await fromShim(command, shim);
        if (target) return target;
      }
    }
    return null;
  }

  async function available(command) {
    const runsStatus = Object.hasOwn(STATUS_ARGS, command);
    if (!runsStatus && !DISCOVERY_ONLY.has(command)) return false;
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => runsStatus ? resolve(command) : findExecutable(command))
          .then(found => runsStatus ? Boolean(found) : localPath(found)),
        new Promise(resolveTimeout => { timer = setTimeout(() => resolveTimeout(false), timeoutMs); }),
      ]);
    } catch { return false; }
    finally { clearTimeout(timer); }
  }

  function run(command, args, { signal, input, onLine } = {}) {
    const regular = Object.hasOwn(STATUS_ARGS, command) ? STATUS_ARGS[command] : null;
    const allowed = regular && matchesArgs(args, regular) ? regular
      : command === 'codex' && matchesArgs(args, CODEX_DETAILS_ARGS) ? CODEX_DETAILS_ARGS : null;
    if (!allowed
      || input !== undefined && (typeof input !== 'string' || Buffer.byteLength(input) > maxBytes)
      || onLine !== undefined && typeof onLine !== 'function') return Promise.reject(statusFailed());
    if (signal?.aborted) return Promise.reject(cancelled());

    return new Promise((resolveRun, reject) => {
      const output = { stdout: [], stderr: [] };
      const decoder = new StringDecoder('utf8');
      let pending = '', child, timer, grace, settled = false, early, bytes = 0, sent = 0;

      function finish(error, code, kill = false) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(grace);
        signal?.removeEventListener('abort', abort);
        if (kill) {
          try { child?.stdin?.end(); } catch { /* The owned stream may already be closed. */ }
          try { child?.kill(); } catch { /* The owned process may already have exited. */ }
        }
        if (error) reject(error);
        else resolveRun({ code, stdout: Buffer.concat(output.stdout).toString('utf8'), stderr: Buffer.concat(output.stderr).toString('utf8'),
          ...(early !== undefined ? { result: early } : {}) });
      }

      const abort = () => finish(cancelled(), null, true);
      function send(line) {
        if (settled || early !== undefined) return;
        if (typeof line !== 'string' || /[\r\n]/.test(line)) throw statusFailed();
        sent += Buffer.byteLength(line) + 1;
        if (sent > maxBytes) throw statusFailed();
        child.stdin.write(line + '\n');
      }

      function deliver(line) {
        const result = onLine(line.replace(/\r$/, ''), send);
        if (result === undefined) return;
        early = result;
        child.stdin.end();
        // A conforming stdio server exits on EOF. Kill only our own child if it lingers.
        grace = setTimeout(() => finish(null, 0, true), 150);
      }

      function capture(stream, value) {
        if (settled || early !== undefined) return;
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        bytes += chunk.length;
        if (bytes > maxBytes) { finish(statusFailed(), null, true); return; }
        output[stream].push(chunk);
        if (stream !== 'stdout' || !onLine) return;
        const lines = (pending + decoder.write(chunk)).split('\n');
        pending = lines.pop();
        try {
          for (const line of lines) {
            deliver(line);
            if (settled || early !== undefined) break;
          }
        } catch { finish(statusFailed(), null, true); }
      }

      timer = setTimeout(() => early === undefined ? finish(statusFailed(), null, true) : finish(null, 0, true), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }

      resolve(command).then(target => {
        if (settled) return;
        if (!target) { finish(statusFailed(), null); return; }
        const childEnv = { ...env, NO_COLOR: '1',
          ...(command === 'claude' ? { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } : {}) };
        child = spawnProcess(target.executable, [...target.prefix, ...allowed], {
          cwd: home, env: childEnv, windowsHide: true, shell: false,
          stdio: [input !== undefined || onLine ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        });
        const pipeError = () => { if (early === undefined) finish(statusFailed(), null, true); };
        child.on('error', pipeError);
        child.stdin?.on('error', pipeError);
        child.stdout.on('error', pipeError);
        child.stderr.on('error', pipeError);
        child.stdout.on('data', chunk => capture('stdout', chunk));
        child.stderr.on('data', chunk => capture('stderr', chunk));
        child.once('close', code => {
          if (settled) return;
          if (onLine && early === undefined && pending) {
            try { deliver(pending + decoder.end()); } catch { finish(statusFailed(), null); return; }
          }
          if (early !== undefined) finish(null, 0);
          else if (Number.isInteger(code)) finish(null, code);
          else finish(statusFailed(), null);
        });
        if (onLine && input !== undefined) {
          sent = Buffer.byteLength(input);
          child.stdin.write(input);
        } else if (input !== undefined) child.stdin.end(input);
      }).catch(() => finish(statusFailed(), null, true));
    });
  }

  return { available, run };
}

module.exports = { createAiCliStatusRunner, CODEX_DETAILS_ARGS };
