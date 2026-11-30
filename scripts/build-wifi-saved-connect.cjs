// Regenerate the small AOSP shell helper payload. Normal Electron builds do not need an Android SDK.
// node scripts/build-wifi-saved-connect.cjs <JDK bin/javac> <Android build-tools/lib/d8.jar>
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');

const [javacArg, d8Arg] = process.argv.slice(2);
if (!javacArg || !d8Arg) throw new Error('Supply the JDK javac executable and Android build-tools lib/d8.jar.');
const javac = resolve(javacArg), d8 = resolve(d8Arg);
const java = join(dirname(javac), process.platform === 'win32' ? 'java.exe' : 'java');
const root = resolve(__dirname, '..');
const source = join(root, 'native', 'wifi-saved-connect', 'VeyloWifiSavedConnect.java');
const tempRoot = resolve(tmpdir());
const work = mkdtempSync(join(tempRoot, 'veylo-wifi-dex-'));

try {
  const run = (file, args) => execFileSync(file, args, { windowsHide: true, stdio: 'inherit' });
  run(javac, ['--release', '8', '-g:none', '-d', work, source]);
  run(java, ['-cp', d8, 'com.android.tools.r8.D8', '--release', '--min-api', '30', '--output', work, join(work, 'VeyloWifiSavedConnect.class')]);
  const dex = readFileSync(join(work, 'classes.dex'));
  if (dex.subarray(0, 4).toString() !== 'dex\n' || dex.length > 8192) throw new Error('Unexpected Wi-Fi helper payload.');
  const output = "// Generated from native/wifi-saved-connect/VeyloWifiSavedConnect.java.\n" +
    "// Regenerate with scripts/build-wifi-saved-connect.cjs. No credentials are embedded.\n" +
    `module.exports = '${dex.toString('base64')}';\n`;
  writeFileSync(join(root, 'electron', 'lib', 'wifi-saved-connect-payload.cjs'), output, 'utf8');
  console.log(`Wi-Fi saved-profile helper: ${dex.length} DEX bytes.`);
} finally {
  if (dirname(work) === tempRoot && basename(work).startsWith('veylo-wifi-dex-')) rmSync(work, { recursive: true, force: true });
}
