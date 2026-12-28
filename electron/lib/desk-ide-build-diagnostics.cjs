'use strict';
const fs = require('node:fs');
const path = require('node:path');

// These messages are reconstructed even when reading old history. Gradle
// output can contain source excerpts, passwords, init scripts and private URLs.
const messages = {
  SOURCE_ENCODING:'Source contains invalid UTF-8 or NUL bytes. Check encoding and source access for this JDK.',
  JAVA:'Java compilation failed.',
  KOTLIN:'Kotlin compilation failed.',
  RESOURCE:'Android resource processing failed.',
  DEPENDENCY:'Could not resolve dependency',
  JDK:'Check the Gradle JDK and Java toolchain.',
  SDK:'Check the Android SDK location and installed platforms.',
  SIGNING:'Check the signing configuration and keystore.',
  CONFIG:'Gradle project configuration failed.',
  BUILD:'Gradle build failed.'
};

function validFile(file) {
  return typeof file === 'string' && file.length <= 310 && /\.(?:java|kt|kts|xml|aidl|gradle)$/i.test(file) &&
    !/(?:^|[/.])(?:jks|keystore|p12|pfx|pem|key|cer|crt|der|password|passwd|storePassword|keyPassword|token|credentials?|secrets?)(?:[./]|$)/i.test(file) &&
    file.split('/').every(part => /^[\p{L}\p{N}_$@-][\p{L}\p{N}_$@. -]{0,159}$/u.test(part) && !/[. ]$/.test(part)
      && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

function normalizeBuildProblem(value) {
  const code = value?.code;
  if (typeof code !== 'string' || !Object.hasOwn(messages,code)) return null;
  const located = Number.isInteger(value.line) && value.line > 0 && value.line <= 99999999 && validFile(value.file);
  const base = {code,file:located ? value.file : '',line:located ? value.line : 0,message:messages[code]};
  if (base.file && typeof value.message === 'string') base.message = safeReason(value.message.slice(0,128),base);
  return base;
}

function relativeSource(root, location) {
  let file = location.replaceAll('\\','/');
  if (/^file:/i.test(file)) {
    if (!/^file:(?:\/{3}|\/(?!\/))[^/]/i.test(file) || /[?#]|%2f|%5c/i.test(file)) return '';
    try { file = decodeURIComponent(file.replace(/^file:\/{1,3}/i,'/')); }
    catch { return ''; }
    if (/^\/[a-z]:\//i.test(file)) file = file.slice(1);
  }
  if (file.startsWith('//') || file.split('/').includes('..')) return '';
  const localRoot = root.replaceAll('\\','/').replace(/\/$/,'');
  const windows = /^[a-z]:\//i.test(localRoot);
  if (/^(?:\/|[a-z]:)/i.test(file)) {
    const base = localRoot + '/';
    if (windows ? !file.toLowerCase().startsWith(base.toLowerCase()) : !file.startsWith(base)) return '';
    file = file.slice(base.length);
  }
  file = file.replace(/^\.\//,'');
  return validFile(file) ? file : '';
}

const warning = /^(?:w|warning|note|警告|注|注意|警告信息|경고|참고)\s*[:：]/i;
const error = /^(?:e|error|错误|錯誤|失败|失敗|エラー|오류)\s*[:：]/i;

function encodingError(value) {
  return /unmappable character|malformed input|invalid byte sequence|不可映射(?:的)?字[符元]|(?:无|無)法(?:映射|對應)的?字[符元]|マップできない文字|매핑할 수 없는 문자/i.test(value)
    || /(?:非法字[符元]|無效字元|illegal character|不正な文字|잘못된 문자).*(?:\\u0000|\\0|\x00)/i.test(value);
}

function locationOf(value) {
  const prefix = error.exec(value);
  const body = prefix ? value.slice(prefix[0].length).trimStart() : value;
  const source = /^(.+?\.(?:kt|kts|java|xml|gradle|aidl))\s*[:：]\s*\(?(\d{1,8})(?:[:,：，]\s*(\d{1,6}))?(?=[\s):：\-]|$)/i.exec(body);
  if (source && +source[2]) {
    const reason = body.slice(source[0].length).replace(/^[\s):：-]+/, '');
    if (warning.test(reason)) return {warning:true};
    // If the locale label was lost in transit, the charset/byte code or
    // escaped NUL is still ASCII. Require an actual file:line before using it.
    const encoding = encodingError(reason) || /UTF[-_]?8.{0,96}[(（]0x[\da-f]{2}[)）]|['‘’"](?:\\u0000|\x00)['‘’"]|^compiler\.err\.illegal\.char(?:\.for\.encoding|:\s*\\u0000)/i.test(reason);
    if (!(encoding || prefix || error.test(reason) || /\bAAPT\b|^compiler\.err\./i.test(reason))) return null;
    return {path:source[1],line:+source[2],column:+source[3] || 0,encoding};
  }
  const config = /^(?:(?:Build|Settings) file|Script) '([^']+\.gradle(?:\.kts)?)' line: (\d{1,8})\b/i.exec(value);
  return config && +config[2] ? {path:config[1],line:+config[2]} : null;
}

function classify(value, location) {
  if (location?.encoding || encodingError(value)) return 'SOURCE_ENCODING';
  if (location) {
    if (/\.java$/i.test(location.path)) return 'JAVA';
    if (/\.kt$/i.test(location.path)) return 'KOTLIN';
    if (/\.(?:gradle|kts)$/i.test(location.path)) return 'CONFIG';
    return 'RESOURCE';
  }
  if (/JAVA_HOME|requires (?:at least )?Java \d+|UnsupportedClassVersionError|Unsupported class file major version|No matching toolchains|invalid source release|invalid target release/i.test(value)) return 'JDK';
  if (/SDK location not found|failed to find target with hash string|failed to find Build Tools|Failed to install the following Android SDK packages|licenses? (?:have )?not been accepted/i.test(value)) return 'SDK';
  if (/Signing (?:configuration|variant|certificate|override)|validateSigning.*FAILED|Keystore|Failed to read key|SigningConfig.*missing/i.test(value)) return 'SIGNING';
  if (/Could not (?:GET|HEAD|resolve|find |download)|Could not transfer artifact|PKIX path building failed|UnknownHostException|Could not determine the dependencies/i.test(value)) return 'DEPENDENCY';
  if (/Android resource linking failed|AAPT[2]?: error|Manifest merger failed|Resource compilation failed/i.test(value)) return 'RESOURCE';
  if (/^e: |compile\w*Kotlin FAILED/i.test(value)) return 'KOTLIN';
  if (/compile\w*JavaWithJavac FAILED/i.test(value)) return 'JAVA';
  if (/A problem occurred (?:evaluating|configuring)|Plugin .* was not found/i.test(value)) return 'CONFIG';
  if (/^Execution failed for task|^BUILD FAILED\b|^FAILURE: Build failed/i.test(value)) return 'BUILD';
}

function safeReason(value, problem) {
  if (problem.code === 'JAVA' || problem.code === 'KOTLIN') {
    if (/cannot find symbol|找不到符号/i.test(value)) return 'Cannot find symbol.';
    if (/unresolved reference|未解析的引用/i.test(value)) return 'Unresolved reference.';
    if (/type mismatch|incompatible types|不兼容的类型|类型不匹配/i.test(value)) return 'Incompatible types.';
    if (/package .+ does not exist|程序包.+不存在/i.test(value)) return 'Package does not exist.';
    if (/duplicate class|重复的类/i.test(value)) return 'Duplicate class.';
  }
  return problem.message;
}

// A failed task can precede its actual cause. Keep the first location at
// equal specificity, and never let final boilerplate hide a compiler error.
function scoreOf(problem) {
  if (problem.code === 'SOURCE_ENCODING') return problem.file ? 30 : 8;
  if (problem.file) return problem.code === 'CONFIG' ? 6 : 10;
  if (problem.code === 'BUILD') return 1;
  if (['JAVA','KOTLIN','CONFIG'].includes(problem.code)) return 2;
  return 4;
}

function createBuildDiagnostics(root, { signed = false } = {}) {
  let best = null, priority = 0;
  const checked = new Map();
  function trusted(file) {
    if (!signed || !file) return file;
    if (checked.has(file)) return checked.get(file);
    if (checked.size >= 4) return '';
    // Check at most four distinct candidates, never the full stream. Reject
    // symlinks, junctions and hard links, including links in parent folders.
    let valid = false;
    if (path.isAbsolute(root) && !/^[\\/]{2}/.test(root)) {
      let target = root;
      const parts = file.split('/');
      try {
        valid = parts.length <= 32 && parts.every((part,i) => {
          target = path.join(target,part);
          const stat = fs.lstatSync(target);
          return i === parts.length-1 ? stat.isFile() && stat.nlink === 1 : stat.isDirectory();
        });
      } catch { /* An unverifiable path must not escape in a signed build. */ }
    }
    checked.set(file,valid ? file : '');
    return checked.get(file);
  }
  function accept(raw) {
    if (typeof raw !== 'string' || !raw || priority >= 30) return '';
    const value = raw.slice(0,2048).replace(/\x1b\[[\d;]*m/g,'').trim()
      .replace(/^(?:\[(?:javac|ant:javac|stderr|error)\]\s*)+/i,'');
    if (!value || warning.test(value)) return '';
    const location = locationOf(value);
    if (location?.warning) return '';
    const code = classify(value,location);
    if (!code) return '';
    const file = location ? trusted(relativeSource(root,location.path)) : '';
    const problem = normalizeBuildProblem({code,file,line:location?.line});
    const score = scoreOf(problem);
    if (score <= priority) return '';
    priority = score;
    if (file) problem.message = safeReason(value,problem);
    best = problem;
    if (!file) return '> ' + problem.message;
    const column = location.column ? ':' + location.column : '';
    return file + ':' + problem.line + column + ': error: ' + problem.message;
  }
  return { accept, result:() => best && {...best} };
}

module.exports = { createBuildDiagnostics, normalizeBuildProblem };
