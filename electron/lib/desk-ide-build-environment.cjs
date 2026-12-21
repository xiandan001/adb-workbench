'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

const local = file => typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file);
const outside = (root,file) => {
  const relative = path.relative(root,file);
  return relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
};
async function regular(file, folder = false) {
  try {
    if (await fs.realpath(file) !== file) return false;
    const stat = await fs.lstat(file);
    return folder ? stat.isDirectory() : stat.isFile() && stat.nlink === 1;
  } catch { return false; }
}
async function metadata(file) {
  if (!await regular(file)) return '';
  const handle = await fs.open(file,'r');
  try {
    const buffer = Buffer.alloc(128*1024);
    const {bytesRead} = await handle.read(buffer);
    return buffer.toString('utf8',0,bytesRead);
  } finally { await handle.close(); }
}

// Project files supply version hints only, never executable locations.
async function versions(root) {
  const [wrapper,...definitions] = await Promise.all(['gradle/wrapper/gradle-wrapper.properties',
    'build.gradle','build.gradle.kts','gradle/libs.versions.toml'].map(file => metadata(path.join(root,file))));
  const version = /^\s*distributionUrl\s*=.*gradle-(\d+)\.(\d+)(?:\.\d+)?-(?:all|bin)\.zip\s*$/m.exec(wrapper);
  const gradle = version ? +version[1]*100 + +version[2] : 0;
  const plugin = /(?:com\.android\.tools\.build:gradle:|com\.android\.application['"]\)?\s+version\s*['"]|^\s*agp\s*=\s*['"])(\d+)\./m.exec(definitions.join('\n'));
  const agp = plugin ? +plugin[1] : Math.floor(gradle/100);
  const minimum = gradle >= 900 || agp >= 8 ? 17 : agp === 7 ? 11 : 0;
  return {gradle,minimum};
}

async function jdk(home) {
  if (!local(home) || !await regular(path.join(home,'bin','java.exe')) ||
      !await regular(path.join(home,'bin','javac.exe'))) return 0;
  return Number(/^JAVA_VERSION="(?:1\.)?(\d+)/m.exec(await metadata(path.join(home,'release')))?.[1]) || 0;
}

async function javaHome(root,studio,env) {
  const {gradle,minimum} = await versions(root);
  if (!minimum) return;
  // Minimum Gradle runtime for each Java version 17..27.
  const supported = [703,705,706,803,805,808,810,814,901,904,908];
  const compatible = java => java >= minimum && (!gradle || java < 17 || gradle >= supported[java-17]);
  if (compatible(await jdk(env.JAVA_HOME))) return;
  const candidates = [];
  if (local(env.JAVA_HOME)) {
    const parent = path.dirname(env.JAVA_HOME);
    if (parent !== path.dirname(parent)) for (const major of [11,17,21,25]) candidates.push(path.join(parent,'jdk-'+major));
  }
  if (local(studio) && /[\\/]bin[\\/]studio64\.exe$/i.test(studio) && await regular(studio))
    candidates.push(path.join(path.dirname(studio),'..','jbr'));
  for (const home of candidates) {
    if (!outside(root,home)) continue;
    const java = await jdk(home);
    if (compatible(java) && (gradle || java === minimum)) return home;
  }
}

async function sdkHome(root,env) {
  if (await fs.lstat(path.join(root,'local.properties')).catch(() => null)) return;
  const candidates = [env.ANDROID_HOME,env.ANDROID_SDK_ROOT];
  if (local(env.LOCALAPPDATA)) candidates.push(path.join(env.LOCALAPPDATA,'Android','Sdk'));
  if (local(env.JAVA_HOME) && /^java$/i.test(path.basename(path.dirname(env.JAVA_HOME))))
    candidates.push(path.join(env.JAVA_HOME,'..','..','Android','Sdk'));
  const dirs = candidates.filter(local);
  for (const dir of [...dirs,...dirs.map(base => path.join(base,'sdk'))]) {
    if (outside(root,dir) && await regular(path.join(dir,'platforms'),true) &&
      await regular(path.join(dir,'build-tools'),true)) return dir;
  }
}

async function buildEnvironment(root,studio,env = process.env) {
  const [java,sdk] = await Promise.all([javaHome(root,studio,env),sdkHome(root,env)]);
  const result = {...env};
  if (java) result.JAVA_HOME = java;
  if (sdk) {
    result.ANDROID_HOME = sdk;
    if (env.ANDROID_SDK_ROOT) result.ANDROID_SDK_ROOT = sdk;
  }
  return result;
}

module.exports = { buildEnvironment };
