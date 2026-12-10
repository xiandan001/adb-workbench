'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pipe, workerToken, createFirmwareStationServer } = require('./firmware-mcp-local.cjs');
const { createFirmwareMcpRunner } = require('./firmware-mcp-runner.cjs');
const { createHeadlessFirmwareAdapters } = require('./firmware-mcp-adapters.cjs');

const maxManifest = 64 * 1024;
const maxHistory = 2 * 1024 * 1024;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

async function canonicalLocal(input, directory) {
  if (typeof input !== 'string' || input.length > 1024 || !/^[a-z]:[\\/]/i.test(input) || input.slice(2).includes(':')) {
    throw Error('Use an absolute local station path.');
  }
  const expected = path.resolve(input);
  const [actual, info] = await Promise.all([fs.realpath(expected), fs.lstat(expected)]);
  if (actual.toLowerCase() !== expected.toLowerCase() || info.isSymbolicLink() ||
      !(directory ? info.isDirectory() : info.isFile() && info.size <= maxManifest)) throw Error('Invalid station path.');
  return actual;
}

async function readApprovedProfiles(filename, digest) {
  const contents = await fs.readFile(await canonicalLocal(filename, false));
  if (contents.length > maxManifest || !/^[a-f\d]{64}$/i.test(digest || '') ||
      createHash('sha256').update(contents).digest('hex') !== digest.toLowerCase()) throw Error('Station catalog digest mismatch.');
  const value = JSON.parse(contents);
  if (!value || value.version !== 1 || !Array.isArray(value.profiles) ||
      Object.keys(value).some(key => !['version', 'profiles'].includes(key))) throw Error('Invalid station catalog.');
  return value.profiles;
}

async function openStationJournal(directory) {
  const file = path.join(directory, 'requests-v1.log');
  const fd = await fs.open(file, 'a+', 0o600);
  try {
    if ((await fd.stat()).size > maxHistory) throw Error('Station journal limit reached.');
    const history = await fd.readFile('utf8');
    const requests = history ? history.slice(0, -1).split('\n') : [];
    if (history && (!history.endsWith('\n') || requests.some(id => !uuid.test(id)))) throw Error('Station journal is not intact.');
    const seen = new Set(requests.map(id => id.toLowerCase()));
    let size = Buffer.byteLength(history);
    if (seen.size !== requests.length) throw Error('Duplicate station journal entry.');
    return {
      async reserveRequest(id) {
        if (!uuid.test(id)) return false;
        const key = id.toLowerCase();
        if (seen.has(key)) return false;
        if (size + 37 > maxHistory) throw Error('Station journal limit reached.');
        seen.add(key);
        await fd.appendFile(key + '\n', 'utf8');
        await fd.sync();
        size += 37;
        return true;
      },
      close: () => fd.close(),
    };
  } catch (error) { await fd.close(); throw error; }
}

async function isElevatedStation() {
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe');
  const { stdout } = await promisify(execFile)(system, ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 2500 });
  return /"S-1-16-(?:12288|16384)"/.test(stdout);
}

async function launch({ manifest, digest }) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !workerToken() || !await isElevatedStation()) {
    throw Error('The station runner needs a provisioned key and an elevated Windows x64 process.');
  }
  const profiles = await readApprovedProfiles(manifest, digest);
  const directory = await canonicalLocal(path.join(process.env.ProgramData || 'C:\\ProgramData', 'Veylo', 'FirmwareStation'), true);
  // A second worker must never share a station. A crash deliberately leaves
  // the lease in place until an administrator verifies that writing has stopped.
  const leasePath = path.join(directory, 'worker.lock');
  const lease = await fs.open(leasePath, 'wx', 0o600);
  let journal, server, runner;
  const release = async () => {
    await journal?.close();
    await lease.close();
    await fs.unlink(leasePath);
  };
  try {
    await lease.writeFile(String(process.pid));
    await lease.sync();
    journal = await openStationJournal(directory);
    runner = createFirmwareMcpRunner({ profiles, adapters: createHeadlessFirmwareAdapters({ stagingBase: directory }),
      reserveRequest: journal.reserveRequest });
    server = createFirmwareStationServer(workerToken(), runner);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(pipe, () => { server.removeListener('error', reject); resolve(); });
    });
  } catch (error) { await release(); throw error; }
  let stopping;
  const close = () => stopping ||= (async () => {
    const closed = new Promise(resolve => server.close(resolve));
    runner.dispose?.();
    await runner.whenIdle();
    await closed;
    await release();
  })();
  return { close };
}

if (require.main === module) {
  const [manifest, digest, file] = process.argv.slice(2);
  const start = manifest === '--digest' ? async () => {
    if (!['rk', 'mtk'].includes(digest) || !file) throw Error('Specify a supported platform and local firmware file.');
    const { prepareDirectFirmware } = require('./firmware-direct-receipt.cjs');
    console.log((await prepareDirectFirmware(digest, file)).sha256);
    return null;
  } : () => launch({ manifest, digest });
  start().then(station => {
    if (!station) return;
    console.log('Firmware station ready.');
    const stop = () => { void station.close().catch(() => { process.exitCode = 1; }); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }).catch(() => { console.error('Firmware station could not start. Check host, provisioning, catalog and station lease.'); process.exitCode = 1; });
}

module.exports = { openStationJournal };
