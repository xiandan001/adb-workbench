const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const name = 'veylo-main-caption.node';
const version = require('electron/package.json').version;

function build() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The main caption module builds on Windows x64.');
  const cache = process.env.VEYLO_ELECTRON_HEADERS || path.join(os.homedir(), '.electron-gyp', version);
  const include = path.join(cache, 'include');
  const importLibrary = path.join(cache, 'x64', 'node.lib');
  if (![path.join(include, 'node', 'node_api.h'), path.join(include, 'node', 'config.gypi'), importLibrary].every(file => fs.existsSync(file))) {
    throw new Error(`Matching Electron ${version} headers and x64 node.lib are required. Set VEYLO_ELECTRON_HEADERS to the local cache if needed.`);
  }

  const temporary = fs.realpathSync(os.tmpdir());
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(temporary, 'veylo-main-caption-')));
  if (path.dirname(scratch) !== temporary || !/^veylo-main-caption-[a-z0-9]+$/i.test(path.basename(scratch))) {
    throw new Error('Main caption build directory could not be verified.');
  }

  try {
    for (const file of ['binding.gyp', 'main-caption.cpp', 'window-corners.h', 'resize-cursors.h', 'display-signature.h']) {
      fs.copyFileSync(path.join(root, 'native', 'main-caption', file), path.join(scratch, file));
    }
    const headers = path.join(scratch, 'headers');
    fs.cpSync(include, path.join(headers, 'include'), { recursive: true });
    // node-gyp resolves Release/node.lib when using the staged offline headers.
    fs.mkdirSync(path.join(headers, 'Release'), { recursive: true });
    fs.copyFileSync(importLibrary, path.join(headers, 'Release', 'node.lib'));

    const nodeGyp = path.join(path.dirname(require.resolve('node-gyp/package.json')), 'bin', 'node-gyp.js');
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'AGNES_API_KEYS') delete env[key];
    const result = spawnSync(process.execPath, [nodeGyp, 'rebuild', '--arch=x64', `--target=${version}`,
      `--nodedir=${headers}`, '--msvs_version=2022'], { cwd: scratch, windowsHide: true, stdio: 'inherit', env });
    if (result.error || result.status !== 0) throw new Error('Main caption compilation failed; check Electron headers, Python and MSVC Build Tools.');

    const compiled = path.join(scratch, 'build', 'Release', name);
    // Check the complete bridge in a short-lived process before replacing the
    // last good build. Loading it here would lock the DLL during cleanup.
    const check = spawnSync(process.execPath, ['-e', `
      const bridge = require(process.argv[1]);
      if (!['displaySignature', 'installWindowCorners', 'setFrameTone', 'setResizeCursor', 'setMaximizeRect', 'clearMaximizeRect'].every(key => typeof bridge[key] === 'function') ||
          !Number.isInteger(bridge.stateMessage) || bridge.stateMessage < 0x8000 || bridge.stateMessage >= 0xc000) {
        throw Error('Main caption exports incomplete');
      }
    `, compiled], { cwd: scratch, windowsHide: true, stdio: 'inherit', env });
    if (check.error || check.status !== 0) throw new Error('Main caption bridge verification failed.');

    const output = path.join(root, 'build', 'generated', 'main-caption', name);
    const pending = `${output}.${randomUUID()}`;
    fs.mkdirSync(path.dirname(output), { recursive: true });
    try {
      fs.copyFileSync(compiled, pending, fs.constants.COPYFILE_EXCL);
      fs.renameSync(pending, output);
    } finally {
      if (fs.existsSync(pending)) fs.unlinkSync(pending);
    }
    console.log(`Main caption module built for Electron ${version}: ${path.relative(root, output)}`);
  } finally {
    if (fs.existsSync(scratch) && fs.realpathSync(scratch) === scratch) {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

try { build(); } catch (error) { console.error(error.message); process.exitCode = 1; }
