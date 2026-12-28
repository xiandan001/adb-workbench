'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { X509Certificate } = require('node:crypto');
const { verifyApk } = require('./desk-ide-shared.cjs');

const refuse = (code = 'SIGNING') => { throw Object.assign(new Error(code), {code}); };
const identifier = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(value);
const capitalize = name => name[0].toUpperCase() + name.slice(1);

function checkVariant({buildType,flavor = '',variant}) {
  if (!identifier(buildType) || flavor !== '' && !identifier(flavor) ||
      variant !== (flavor ? flavor + capitalize(buildType) : buildType)) refuse('INVALID');
}

function overrideRequested(target) {
  const {signingConfig} = target;
  if (signingConfig === undefined || signingConfig === '') return false;
  if (typeof signingConfig !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(signingConfig)) refuse('INVALID');
  checkVariant(target);
  return true;
}

function scriptPath(temp) {
  const file = path.join(temp,'signing.gradle');
  if (process.platform === 'win32' && (!/^[A-Za-z]:\\/.test(file) || /[%!&|^<>"()\p{Cc}]/u.test(file))) refuse();
  return file;
}

// A JVM predating this invocation can signal reuse in the private task
// directory. Never print anything (including process details) while signing.
const reuseCheck = `
  def initFile = gradle.startParameter.initScripts.find { it.name == 'signing.gradle' }
  if (initFile && java.lang.management.ManagementFactory.runtimeMXBean.startTime < initFile.lastModified()) {
    try { new File(initFile.parentFile, 'daemon-reused').createNewFile() } catch (IOException ignored) {}
  }`;

// External keys are never handed to Gradle. Direct this one application
// module's build into scratch space so normal signed outputs remain intact.
async function unsignedScript(target,temp) {
  checkVariant(target);
  const {module,variant,buildType,flavor = '',flavorNames = flavor ? [flavor] : []} = target;
  if (!Array.isArray(flavorNames) || flavorNames.length > 8 || !flavorNames.every(identifier) ||
      flavorNames.map((name,i) => i ? capitalize(name) : name).join('') !== flavor) refuse('INVALID');
  const file = scriptPath(temp);
  const task = (module === ':' ? ':' : module + ':') + 'package' + capitalize(variant);
  const source = `
if (gradle.parent == null) {
${reuseCheck}
  def selected = false
  def scratch = new File(gradle.startParameter.initScripts.find { it.name == 'signing.gradle' }.parentFile, 'module')
  gradle.beforeProject { p ->
    if (p.path != '${module}' || p.rootDir.canonicalFile != gradle.startParameter.currentDir.canonicalFile) return
    p.layout.buildDirectory.set(scratch)
    p.pluginManager.withPlugin('com.android.application') {
      def components = p.extensions.getByName('androidComponents')
      components.finalizeDsl { android ->
        // AGP may expose overloaded legacy and modern setters. A dynamically
        // typed null argument alone is ambiguous for the Groovy runtime.
        def clearSigning = { owner ->
          def setter = owner.getClass().methods.find { m ->
            m.name == 'setSigningConfig' && m.parameterCount == 1 && m.parameterTypes[0].name.startsWith('com.android.build.api.dsl.')
          }
          if (!setter) throw new GradleException('Signing configuration setter unavailable')
          setter.invoke(owner, [null] as Object[])
        }
        clearSigning(android.defaultConfig)
        clearSigning(android.buildTypes.getByName('${buildType}'))
        for (def item in ${JSON.stringify(flavorNames)}) clearSigning(android.productFlavors.getByName(item))
      }
      components.onVariants(components.selector().all()) { v ->
        if (v.name != '${variant}') return
        if (v.buildType != '${buildType}' || (v.flavorName ?: '') != '${flavor}' ||
            p.layout.buildDirectory.get().asFile.canonicalFile != scratch.canonicalFile)
          throw new GradleException('Unexpected build target')
        selected = true
      }
    }
  }
  gradle.taskGraph.whenReady { graph ->
    if (!selected || !graph.hasTask('${task}')) throw new GradleException('Missing application package task')
  }
}
`;
  await fs.writeFile(file,source,{flag:'wx',mode:0o600});
  return file;
}

// Only validated names are interpolated. Gradle resolves the selected DSL
// object locally; only its public certificate fingerprint leaves this process.
async function initScript({module,variant,buildType,flavor = '',signingConfig}, temp) {
  const file = scriptPath(temp);
  const source = `
if (gradle.parent == null) {
${reuseCheck}
  def selected = null
  def proof = new File(gradle.startParameter.initScripts.find { it.name == 'signing.gradle' }.parentFile, 'certificate.sha256')
  gradle.beforeProject { p ->
    if (p.path != '${module}' || p.rootDir.canonicalFile != gradle.startParameter.currentDir.canonicalFile) return
    p.pluginManager.withPlugin('com.android.application') {
      def components = p.extensions.getByName('androidComponents')
      components.onVariants(components.selector().all()) { v ->
        if (v.name != '${variant}') return
        if (selected != null || v.buildType != '${buildType}' || (v.flavorName ?: '') != '${flavor}') {
          throw new GradleException('Signing variant mismatch')
        }
        selected = p.extensions.getByName('android').signingConfigs.findByName('${signingConfig}')
        if (selected == null) throw new GradleException('Signing configuration missing')
        v.signingConfig.setConfig(selected)
      }
    }
    p.tasks.configureEach { task ->
      if (task.name != 'assemble${capitalize(variant)}') return
      task.doLast {
        char[] protection = null
        try {
          def store = java.security.KeyStore.getInstance(selected.storeType ?: java.security.KeyStore.defaultType)
          protection = selected.storePassword.toCharArray()
          selected.storeFile.withInputStream { stream -> store.load(stream, protection) }
          def certificate = store.getCertificate(selected.keyAlias)
          proof.setText(java.security.MessageDigest.getInstance('SHA-256').digest(certificate.encoded).encodeHex().toString(), 'US-ASCII')
        } catch (Exception ignored) {
          throw new GradleException('Signing certificate unavailable')
        } finally {
          if (protection != null) java.util.Arrays.fill(protection, (char) 0)
        }
      }
    }
  }
  gradle.taskGraph.whenReady {
    if (selected == null) throw new GradleException('Signing override not applied')
  }
}
`;
  await fs.writeFile(file,source,{flag:'wx',mode:0o600});
  return file;
}

async function certificate(temp) {
  const file = path.join(temp,'certificate.sha256');
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size !== 64 || stat.nlink !== 1 || await fs.realpath(file) !== file) refuse();
  const digest = await fs.readFile(file,'utf8');
  if (!/^[a-f0-9]{64}$/.test(digest)) refuse();
  return digest;
}

async function verifySigner(blob, metadata, expected, signal) {
  const v1 = metadata.entries.some(entry => /^META-INF\/[^/]+\.(?:RSA|DSA|EC)$/i.test(entry.name));
  let validity;
  const result = await verifyApk(blob,metadata,v1,() => { if (signal.aborted) refuse('STALE'); },der=>{
    try {
      const cert = new X509Certificate(der);
      validity = {signerValidFrom:Date.parse(cert.validFrom),signerValidTo:Date.parse(cert.validTo)};
    } catch { /* Optional metadata, independent of signature verification. */ }
  });
  if (signal.aborted) refuse('STALE');
  const hashes = new Set(result.signatures.map(s => s.hash.replaceAll(':','')));
  // Defaults may be unsigned, legacy or unsupported. Never turn a failed
  // integrity check into a successful build just because no key was chosen.
  if (!expected && (['unsigned','v1','unsupported'].includes(result.status) ||
      result.status === 'verified' && hashes.size > 1)) return {};
  if (result.status === 'v1') refuse('SIGNING_V1');
  if (result.status !== 'verified' || hashes.size !== 1 || expected && !hashes.has(expected)) refuse();
  return {signerSha256:[...hashes][0],...validity};
}

module.exports = { overrideRequested, initScript, unsignedScript, certificate, verifySigner };
