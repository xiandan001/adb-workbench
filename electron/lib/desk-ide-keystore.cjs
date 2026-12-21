'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');

const fail = code => { throw Object.assign(Error(code), {code}); };
const field = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value);
const local = file => typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file) &&
  (process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(file));
const bin = process.platform === 'win32' ? '.exe' : '';

// Do not use PATH, local.properties, wrapper scripts, or paths supplied by a
// Gradle build for anything that receives a password.
async function trusted(file, root, directory = false) {
  if (!local(file)) return;
  const actual = await fs.realpath(file).catch(() => null);
  if (!actual || path.relative(file, actual)) return;
  if (root) {
    const relative = path.relative(root, actual);
    if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return;
  }
  const stat = await fs.lstat(actual).catch(() => null);
  if (directory ? stat?.isDirectory() : stat?.isFile() && stat.nlink === 1) return actual;
}

async function hostJava({studio, root}, env) {
  const homes = [env.JAVA_HOME];
  if (local(studio) && /[\\/]bin[\\/]studio64\.exe$/i.test(studio) && await trusted(studio,root))
    homes.push(path.join(path.dirname(studio),'..','jbr'));
  if (local(env.ProgramFiles)) homes.push(path.join(env.ProgramFiles,'Android','Android Studio','jbr'));
  if (local(env.JAVA_HOME) && /^java$/i.test(path.basename(path.dirname(env.JAVA_HOME))))
    for (const version of [17,21,25,11]) homes.push(path.join(env.JAVA_HOME,'..','jdk-'+version));
  for (const home of new Set(homes.filter(local))) {
    const java = await trusted(path.join(home,'bin','java'+bin),root);
    if (!java || !await trusted(path.join(home,'bin','javac'+bin),root)) continue;
    const release = await trusted(path.join(home,'release'),root);
    if (release && Number(/^JAVA_VERSION="(\d+)/m.exec(await fs.readFile(release,'utf8'))?.[1]) >= 11) return java;
  }
  fail('KEYSTORE_TOOLS');
}

async function signingTools(options, env = process.env) {
  const {root} = options;
  const java = await hostJava(options,env);
  const homes = [env.ANDROID_HOME,env.ANDROID_SDK_ROOT];
  if (local(env.LOCALAPPDATA)) homes.push(path.join(env.LOCALAPPDATA,'Android','Sdk'));
  if (local(env.JAVA_HOME) && /^java$/i.test(path.basename(path.dirname(env.JAVA_HOME))))
    homes.push(path.join(env.JAVA_HOME,'..','..','Android','Sdk'));
  for (const home of new Set(homes.filter(local))) {
    for (const base of [home,path.join(home,'sdk')]) {
      const dir = await trusted(path.join(base,'build-tools'),root,true);
      if (!dir) continue;
      const versions = (await fs.readdir(dir)).filter(value => /^\d+\.\d+\.\d+$/.test(value))
        .sort((a,b) => b.localeCompare(a,'en',{numeric:true}));
      for (const version of versions) {
        const apksigner = await trusted(path.join(dir,version,'lib','apksigner.jar'),root);
        if (apksigner) return {java,apksigner};
      }
    }
  }
  fail('KEYSTORE_TOOLS');
}

async function snapshot(file) {
  if (!local(file) || !/\.(?:jks|keystore)$/i.test(file) || await fs.realpath(file) !== file) fail('KEYSTORE');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 16 || stat.size > 16*1024*1024) fail('KEYSTORE');
  const handle = await fs.open(file,'r');
  try {
    const bytes = Buffer.alloc(stat.size);
    if ((await handle.read(bytes)).bytesRead !== stat.size) fail('KEYSTORE');
    const storeType = bytes.readUInt32BE(0) === 0xfeedfeed ? 'JKS' : bytes[0] === 0x30 ? 'PKCS12' : null;
    if (!storeType) fail('KEYSTORE');
    const digest = createHash('sha256').update(bytes).digest('hex');
    return {storeType,identity:[stat.dev,stat.ino,stat.birthtimeMs,stat.mtimeMs,digest].join(':')};
  } finally { await handle.close(); }
}

async function verifyKeystore({file,identity}) {
  const value = await snapshot(file).catch(() => fail('STALE'));
  if (identity !== value.identity) fail('STALE');
}

// Java source mode avoids parsing localized keytool output. This constant
// helper never requests a private key and never contains user input.
const inspector = String.raw`
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;

class Inspect {
  public static void main(String[] args) throws Exception {
    KeyStore store = KeyStore.getInstance(args[0]);
    char[] password = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)).readLine().toCharArray();
    boolean loaded = false;
    try (InputStream file = new FileInputStream(args[1])) {
      store.load(file, password);
      loaded = true;
    } catch (IOException ignored) {
      // Providers do not consistently distinguish a bad password from damage.
    } finally {
      Arrays.fill(password, (char) 0);
    }
    if (!loaded) System.exit(3);
    MessageDigest sha = MessageDigest.getInstance("SHA-256");
    for (String alias : Collections.list(store.aliases())) {
      if (!store.entryInstanceOf(alias, KeyStore.PrivateKeyEntry.class)) continue;
      java.security.cert.X509Certificate cert = (java.security.cert.X509Certificate) store.getCertificate(alias);
      String name = Base64.getEncoder().encodeToString(alias.getBytes(StandardCharsets.UTF_8));
      System.out.printf(Locale.ROOT, "%s %064x %d %d%n", name, new java.math.BigInteger(1,sha.digest(cert.getEncoded())),
        cert.getNotBefore().getTime(), cert.getNotAfter().getTime());
    }
  }
}
`;

function execute({java,args,input,signal,timeoutMs = 30000}, cwd, inspect) {
  return new Promise((resolve,reject) => {
    const env = {TEMP:cwd,TMP:cwd};
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot || 'C:\\Windows';
    const child = spawn(java,['-Dfile.encoding=UTF-8','-Duser.home='+cwd,'-Djava.io.tmpdir='+cwd,...args], {
      cwd,env,stdio:['pipe',inspect?'pipe':'ignore','ignore'],shell:false,windowsHide:true,signal,timeout:timeoutMs,
    });
    let stdout = '';
    child.on('error',reject);
    child.stdin.on('error',() => {});
    child.stdout?.on('data',chunk => {
      stdout += chunk.toString('ascii');
      if (stdout.length > 512*1024) child.kill();
    });
    child.once('close',code => {
      if (code === null || child.killed) reject(Error());
      else resolve({code,stdout});
    });
    child.stdin.end(input,'utf8');
  });
}

async function runJava(options, inspect = false) {
  if (options.signal?.aborted) fail('STALE');
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'veylo-sign-'));
  try {
    const helper = path.join(cwd,'Inspect.java');
    if (inspect) await fs.writeFile(helper,inspector,{flag:'wx',mode:0o600});
    const args = inspect ? [helper,...options.args] : options.args;
    if (options.signal?.aborted) fail('STALE');
    return await execute({...options,args},cwd,inspect);
  } catch { fail(options.signal?.aborted ? 'STALE' : 'KEYSTORE_TOOLS'); }
  finally { await fs.rm(cwd,{recursive:true,force:true,maxRetries:3}); }
}

async function inspectKeystore({file,storePassword,studio,root,signal}) {
  if (signal?.aborted) fail('STALE');
  if (!field(storePassword)) fail('KEYSTORE_PASSWORD');
  const {storeType,identity} = await snapshot(file).catch(() => fail('KEYSTORE'));
  const java = await hostJava({studio,root},process.env);
  const {code,stdout} = await runJava({java,args:[storeType,file],input:storePassword+'\n',signal},true);
  if (signal?.aborted) fail('STALE');
  await verifyKeystore({file,identity});
  if (code !== 0) fail(code === 3 ? 'KEYSTORE_PASSWORD' : 'KEYSTORE');
  const aliases = [], certificates = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    const tokens = /^([A-Za-z0-9+/]+=*) ([a-f0-9]{64}) (-?\d+) (-?\d+)$/.exec(line);
    if (!tokens) fail('KEYSTORE');
    const alias = Buffer.from(tokens[1],'base64').toString('utf8');
    if (field(alias)) {
      aliases.push({alias,fingerprint:tokens[2]});
      certificates.push({alias,fingerprint:tokens[2],validFrom:Number(tokens[3]),validTo:Number(tokens[4])});
    }
  }
  if (!aliases.length) fail('KEYSTORE_EMPTY');
  return {aliases,identity,storeType,certificates};
}

module.exports = { inspectKeystore, verifyKeystore, signingTools, runJava };
