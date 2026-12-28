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

// Never execute the wrapper or Gradle scripts for version detection.
async function versions(root) {
  const [wrapper,...definitions] = await Promise.all(['gradle/wrapper/gradle-wrapper.properties',
    'build.gradle','build.gradle.kts','gradle/libs.versions.toml'].map(file => metadata(path.join(root,file))));
  const version = /^\s*distributionUrl\s*=.*gradle-((\d+)\.(\d+)(?:\.\d+)?)-(?:all|bin)\.zip\s*$/m.exec(wrapper);
  const gradle = version ? +version[2]*100 + +version[3] : 0;
  const plugin = /(?:com\.android\.tools\.build:gradle:|com\.android\.application['"]\)?\s+version\s*['"]|^\s*agp\s*=\s*['"])(\d+)\./m.exec(definitions.join('\n'));
  const agp = plugin ? +plugin[1] : Math.floor(gradle/100);
  const minimum = gradle >= 900 || agp >= 8 ? 17 : agp === 7 ? 11 : 0;
  return {gradle,minimum,gradleVersion:version?.[1] || ''};
}

async function jdk(home) {
  if (!local(home) || !await regular(path.join(home,'bin','java.exe')) ||
      !await regular(path.join(home,'bin','javac.exe'))) return 0;
  return Number(/^JAVA_VERSION="(?:1\.)?(\d+)/m.exec(await metadata(path.join(home,'release')))?.[1]) || 0;
}

function localPath(value,env,studio) {
  if (!value) return '';
  const full = value.replace(/&amp;/g,'&').replace(/\\([\\: ])/g,'$1')
    .replace(/^\$USER_HOME\$(?=[\\/])/,() => env.USERPROFILE || '$USER_HOME$')
    .replace(/^\$APPLICATION_HOME_DIR\$(?=[\\/])/,() => studio ? path.dirname(path.dirname(studio)) : '$APPLICATION_HOME_DIR$');
  if (!local(full) || /[\x00-\x1f"<>|?*%!]/.test(full) || /(^|[\\/])\.\.?([\\/]|$)/.test(full)) return '';
  if (process.platform==='win32' && !/^[a-z]:[\\/][^:]+$/i.test(full)) return '';
  return path.resolve(full);
}
const same = (left,right) => Boolean(left && right && path.relative(left,right)==='');
const option = (xml,name) => new RegExp('<option\\s+name="'+name+'"\\s+value="([^"]+)"').exec(xml)?.[1];
async function studioPreferences(root,studio,env) {
  const files = ['.idea/gradle.xml','.gradle/config.properties'].map(file => path.join(root,file));
  const [project,properties] = await Promise.all(files.map(file => metadata(file)));
  if (!project && !properties) return {};
  const linked = project.match(/<GradleProjectSettings>[\s\S]*?<\/GradleProjectSettings>/g);
  const xml = linked ? linked.find(item => option(item,'externalProjectPath')==='$PROJECT_DIR$') || '' : project;
  const key = option(xml,'gradleJvm');
  const config = /^\s*java\.home\s*[:=]\s*([^\r\n]+)$/m.exec(properties)?.[1]?.trim();
  const resolve = value => localPath(value,env,studio);
  const google = local(env.APPDATA) && path.join(env.APPDATA,'Google');
  let jdks = '', service = '';
  if (google && outside(root,google) && await regular(google,true)) {
    const profiles = (await fs.readdir(google)).filter(name => /^AndroidStudio(?:Preview)?\d+(?:\.\d+)*$/.test(name));
    const profile = profiles.sort((a,b) => b.localeCompare(a,'en',{numeric:true}))[0];
    if (profile) {
      const options = path.join(google,profile,'options');
      const [table,settings] = await Promise.all(['jdk.table.xml','gradle.settings.xml'].map(file => metadata(path.join(options,file))));
      jdks = table;
      service = resolve(option(settings,'serviceDirectoryPath'));
    }
  }
  const registered = new Map();
  for (const match of jdks.matchAll(/<jdk\b[^>]*>([\s\S]*?)<\/jdk>/g)) {
    const name = /<name value="([^"]+)"/.exec(match[1])?.[1];
    const home = resolve(/<homePath value="([^"]+)"/.exec(match[1])?.[1]);
    if (name && home) registered.set(name,home);
  }
  const bundled = local(studio) && /[\\/]bin[\\/]studio64\.exe$/i.test(studio) && outside(root,studio) &&
    await regular(studio) ? path.join(path.dirname(studio),'..','jbr') : '';
  const home = !key || key==='#GRADLE_LOCAL_JAVA_HOME' ? resolve(config) || (key && bundled)
    : key==='#JAVA_HOME' || key==='JAVA_HOME' ? resolve(env.JAVA_HOME)
    : registered.get(key) || (/^jbr(?:-\d+)?$/i.test(key) ? bundled : resolve(key));
  const managed = local(env.USERPROFILE) && path.join(env.USERPROFILE,'.jdks');
  // A checkout cannot nominate a random java.exe, nor an arbitrary cache with init scripts.
  const trusted = home && outside(root,home) && (same(path.dirname(home),managed)
    || same(home,env.JAVA_HOME) || same(home,bundled) || [...registered.values()].some(item=>same(item,home)));
  const requested = resolve(option(xml,'myGradleHome'));
  const sibling = requested && service && /^gradle-\d+(?:\.\d+)*$/.test(path.basename(requested))
    && /^gradle-\d+(?:\.\d+)*$/.test(path.basename(service)) && same(path.dirname(requested),path.dirname(service));
  // myGradleHome can also be a distribution. Only reuse an existing user cache.
  const candidates = [sibling && requested, service];
  for (const dir of candidates) {
    if (!dir || !outside(root,dir) || !await regular(dir,true)) continue;
    if ((await Promise.all(['caches','wrapper/dists','daemon'].map(name=>regular(path.join(dir,name),true)))).every(Boolean))
      return {java:trusted ? home : '',cache:dir};
  }
  return {java:trusted ? home : ''};
}

async function javaHome(root,studio,env,{gradle,minimum},preferred) {
  if (!minimum) return;
  // Minimum Gradle runtime for each Java version 17..27.
  const supported = [703,705,706,803,805,808,810,814,901,904,908];
  const compatible = java => java >= minimum && (!gradle || java < 17 || gradle >= supported[java-17]);
  if (preferred) {
    const major = await jdk(preferred);
    if (compatible(major) && (gradle || major===minimum)) return {home:preferred,major,source:'studio'};
  }
  const current = await jdk(env.JAVA_HOME);
  if (compatible(current)) return {home:env.JAVA_HOME,major:current,source:'environment'};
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
    if (compatible(java) && (gradle || java === minimum)) return {home,major:java,source:'fallback'};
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

async function resolveBuildEnvironment(root,studio,env = process.env) {
  const [version,preferences,sdk] = await Promise.all([versions(root),studioPreferences(root,studio,env).catch(()=>({})),sdkHome(root,env)]);
  const java = await javaHome(root,studio,env,version,preferences.java);
  const result = {...env};
  // The Gradle daemon can drop empty values from inherited Git -c overrides,
  // leaving an invalid COUNT/KEY/VALUE tuple for the project's Git commands.
  // Keep the user's Git config files; only isolate the parent command context.
  for (const key of Object.keys(result)) {
    if (/^GIT_(CONFIG_(COUNT|(?:KEY|VALUE)_\d+|PARAMETERS)|DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)$/i.test(key))
      delete result[key];
  }
  if (java) result.JAVA_HOME = java.home;
  if (preferences.cache) result.GRADLE_USER_HOME = preferences.cache;
  if (sdk) {
    result.ANDROID_HOME = sdk;
    if (env.ANDROID_SDK_ROOT) result.ANDROID_SDK_ROOT = sdk;
  }
  return {env:result,javaSource:java?.source || 'environment',javaMajor:java?.major || 0,gradleVersion:version.gradleVersion,
    gradleSource:preferences.cache ? 'studio' : env.GRADLE_USER_HOME ? 'environment' : 'default'};
}

async function buildEnvironment(root,studio,env = process.env) {
  return (await resolveBuildEnvironment(root,studio,env)).env;
}

module.exports = { buildEnvironment,resolveBuildEnvironment };
