const { posix } = require('node:path');
const { shellQuote } = require('./device-platform.cjs');
const { tr } = require('./localization.cjs');

async function listAndroidDirectory(deviceId, directory, read) {
  if (typeof directory !== 'string' || !directory.startsWith('/') || /[\u0000-\u001f\u007f]/u.test(directory)) {
    throw new Error(tr('设备目录无效。'));
  }
  const currentPath = posix.resolve('/', directory);
  // The trailing slash lists the contents even when the directory is an alias, such as /sdcard.
  const output = await read(['-s', deviceId, 'shell', 'ls', '-la', shellQuote(currentPath === '/' ? '/' : currentPath + '/')]);
  const items = [];
  for (const line of output.split(/\r?\n/)) {
    const entry = /^(\S+)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s(.+)$/u.exec(line);
    if (!entry) continue;
    const [, mode, bytes, displayName] = entry;
    const isLink = mode.startsWith('l');
    const name = isLink ? displayName.split(' -> ', 1)[0] : displayName;
    if (!name || name.includes('/') || /[\u0000-\u001f\u007f]/u.test(name)) continue;
    const isDirectory = mode.startsWith('d');
    items.push({ name, path: posix.join(currentPath, name), isDirectory, isLink, size: isDirectory ? null : bytes });
  }
  return { success: true, currentPath, items };
}

module.exports = { listAndroidDirectory };
