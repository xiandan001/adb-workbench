const { resolveDeviceRef } = require('./device-registry.cjs');
const { channelProof, PROFILE } = require('./device-channel-link.cjs');
const { readMirrorIdentity } = require('./mirror-device-identity.cjs');

const appName = name => typeof name === 'string' && /^[a-zA-Z_][\w]*(?:\.[a-zA-Z_][\w]*){0,60}$/.test(name) && name.length <= 240 ? name : '';
const field = value => typeof value === 'string' ? value.trim().split(/[\x00-\x1f]/)[0].slice(0,128) : '';

function currentTarget(id, binding) {
  return resolveDeviceRef(id, { deviceRef: binding, requireBinding: true });
}

const versionCommand = name => 'cmd package list packages --show-versioncode ' + name;
function androidVersion(text, packageName) {
  if (!packageName) return '';
  // The package filter matches substrings, not just the requested application.
  for (const row of text.split(/\r?\n/)) {
    const match = /^(?:app=)?package:(\S+)\s+versionCode:(\d+)\s*$/.exec(row);
    if (match?.[1] === packageName) return match[2];
  }
  return '';
}

// The first valid foreground sample may identify the app after binding.
async function readAppVersion(id, binding, name, {
  resolve = currentTarget, adb = require('./adb-runtime.cjs').runAdb, hdc = require('./hdc-runtime.cjs').runHdc
} = {}) {
  const packageName = appName(name);
  if (!binding || !packageName) return '';
  const ref = resolve(id, binding);
  const options = { deviceRef: ref, timeoutMs: 2000, maxBuffer: 16384, queue: false };
  const harmony = ref.transport === 'hdc';
  const reply = harmony
    ? await hdc(id, ['shell','bm','dump','-n',packageName], { ...options, maxBuffer: 512 * 1024 })
    : await adb(['-s', id, 'shell', versionCommand(packageName)], options);
  resolve(id, ref);
  if (!reply.ok) return '';
  if (!harmony) return androidVersion(reply.stdout, packageName);
  const bundle = require('./harmony-bundles.cjs').parseBundleDetail(reply.stdout, packageName);
  return field(bundle.versionCode || bundle.versionName);
}

// Never accept identity or version claims from the renderer.
async function bindTarget(id, binding, requestedApp, {
  resolve = currentTarget, adb = require('./adb-runtime.cjs').runAdb, hdc = require('./hdc-runtime.cjs').runHdc
} = {}) {
  const ref = resolve(id, binding);
  const options = { deviceRef: ref, timeoutMs: 2500, maxBuffer: 16384, queue: false };
  const packageName = appName(requestedApp);
  let conditions;
  if (ref.transport === 'hdc') {
    const read = async args => {
      const reply = await hdc(id, args, options);
      return reply.ok ? reply.stdout : '';
    };
    const [identity, build, appVersion] = await Promise.all([
      readMirrorIdentity(id, ref, { runHdc: (target, args) => hdc(target, args, options) }),
      read(['shell','param','get','const.product.software.version']),
      readAppVersion(id, ref, packageName, { resolve, hdc }).catch(() => '')
    ]);
    conditions = { assetKey: identity.harmonyUdid || '', firmware: field(build), packageName, appVersion };
  } else {
    const command = packageName ? PROFILE + "; printf '\\napp='; " + versionCommand(packageName) : PROFILE;
    const reply = await adb(['-s', id, 'shell', command], options);
    const text = reply.ok ? reply.stdout : '';
    const { assetKey, boot, android, version } = channelProof(text);
    conditions = { assetKey, boot, android, firmware: version, packageName, appVersion: androidVersion(text, packageName) };
  }
  resolve(id, ref);
  return { ref, conditions };
}

function identityRelation(first, second) {
  if (first?.assetKey && second?.assetKey) return first.assetKey === second.assetKey ? 'same' : 'different';
  if (first?.android && second?.android && first.android !== second.android) return 'different';
  // Boot identity proves continuity even on boards with a placeholder hardware serial.
  if (first?.boot && first.boot === second?.boot) return 'same';
  return 'unknown';
}

module.exports = { bindTarget, currentTarget, readAppVersion, identityRelation, appName };
