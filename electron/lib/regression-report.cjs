const { tr } = require('./localization.cjs');
// Regression difference reports: capture reusable baselines and compare current devices.

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const packageManager = require('./package-manager.cjs');
const performanceMonitor = require('./performance-monitor.cjs');
const { measuredFps } = require('./performance-fps.mjs');
const { getAppVersion } = require('./version.cjs');
const { runAdb: runRuntimeAdb } = require('./adb-runtime.cjs');
const { isHarmonyDevice, devicePlatform } = require('./device-platform.cjs');
const { checkHarmonyDevice, collectHarmonyQualitySnapshot } = require('./harmony-quality-native.cjs');
const { harmonyMetricValues, compareHarmonyQuality } = require('./harmony-quality-data.cjs');

const SETTINGS_FILE = 'settings.json';
const QUALITY_CENTER_DIR = 'quality-center';
const BASELINE_DIR = 'regression-baselines';
const REPORT_DIR = 'regression-reports';
const COMMAND_TIMEOUT_MS = 20000;
const LOG_TIMEOUT_MS = 30000;
const baselineIndex = require('./baseline-index.cjs').createBaselineIndex();

const { randomUUID, createHash } = require('node:crypto');
const { resolveDeviceRef } = require('./device-registry.cjs');
const { sources, coverage, finalize } = require('./regression-completeness.cjs');
const retries = new Map();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function retryIdentity(deviceId) {
  try {
    const ref = resolveDeviceRef(deviceId);
    const boot = isHarmonyDevice(deviceId)
      ? await require('./hdc-runtime.cjs').runHdc(deviceId, ['shell','cat','/proc/sys/kernel/random/boot_id'],{deviceRef:ref, timeoutMs:3000})
      : await runAdb(['-s',deviceId,'shell','cat','/proc/sys/kernel/random/boot_id'],3000);
    const value = boot.ok && boot.stdout?.trim();
    if (value && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) && !/^[0-]+$/.test(value)) {
      return digest([deviceId,ref.generation,ref.transportId,value]);
    }
  } catch { /* Without boot proof a new attempt must not reuse an older snapshot. */ }
  return null;
}

function rememberRetry(result, identity, baselineDigest, owner, deadline) {
  if (!identity || !result.diff.coverage.some(row => row.current === 'error' && row.baseline === 'collected')) return;
  for (const [id,item] of retries) if (item.deadline <= Date.now()) retries.delete(id);
  if (retries.size >= 32) retries.delete(retries.keys().next().value);
  const token = randomUUID();
  retries.set(token,{owner,identity,baselineDigest,deadline,deviceId:result.deviceId,baselinePath:result.baseline.path,
    file:result.summaryPath, snapshotDigest:digest(result.current),id:result.id});
  result.retryId = token;
}

const PROP_KEYS = [
  'ro.product.brand',
  'ro.product.manufacturer',
  'ro.product.model',
  'ro.product.device',
  'ro.product.name',
  'ro.build.version.release',
  'ro.build.version.sdk',
  'ro.build.display.id',
  'ro.build.fingerprint',
  'ro.product.cpu.abi',
  'ro.serialno'
];

function register(ipcMain) {
  const pendingLists = new Map();
  ipcMain.handle('regression:cancelBaselines', (event, id) => {
    const job = pendingLists.get(event.sender);
    if (job && job.id===id) job.controller.abort();
    return {ok:true};
  });
  ipcMain.handle('regression:listBaselines', async (event, args) => {
    const owner=event.sender;
    pendingLists.get(owner)?.controller.abort();
    const job = {id:args?.requestId, controller:new AbortController()};
    pendingLists.set(owner, job);
    const abort=()=>job.controller.abort();
    owner.once?.('destroyed',abort);
    try {
      const page = await listBaselines(args,job.controller.signal);
      return {ok:true,...page};
    } catch (error) {
      return {ok:false,cancelled:error.name==='AbortError',baselines:[],
        error:error.message==='STALE_CURSOR' ? tr('列表已变化，请重新加载。') : tr('无法读取基线目录或文件')};
    } finally {
      owner.off?.('destroyed',abort);
      if (pendingLists.get(owner)===job) pendingLists.delete(owner);
    }
  });

  ipcMain.handle('regression:captureBaseline', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    if (!deviceId) return { ok: false, error: 'device_required' };
    try {
      const baseline = await captureBaseline(deviceId, {
        name: args?.name,
        project: args?.project,
        includePerformance: args?.includePerformance !== false
      });
      return { ok: true, baseline };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('regression:deleteBaseline', async (event, args) => {
    const baselinePath = normalizeBaselinePath(args?.baselinePath);
    if (!baselinePath) return { ok: false, error: 'baseline_required' };
    try {
      await fs.promises.unlink(baselinePath);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('regression:run', async (event, args) => {
    const deviceId = normalizeDeviceId(args?.deviceId);
    const baselinePath = normalizeBaselinePath(args?.baselinePath);
    if (!deviceId) return { ok: false, error: 'device_required' };
    if (!baselinePath) return { ok: false, error: 'baseline_required' };
    try {
      const result = await runRegression(deviceId, baselinePath, {
        name: args?.name, retryId: args?.retryId, owner: event.sender?.id,
        includePerformance: args?.includePerformance !== false
      });
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
}

async function captureBaseline(deviceId, options = {}) {
  await ensureDeviceOnline(deviceId);
  const snapshot = await collectSnapshot(deviceId, options);
  const baseline = {
    version: 2,
    id: `baseline-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    project: typeof options.project === 'string' ? options.project.trim().slice(0,80) : '',
    name: String(options.name || '').trim() || tr("{0} 基线", { 0: snapshot.device.model || deviceId }),
    appVersion: getAppVersion(),
    deviceId,
    ...(snapshot.platform === 'harmony' ? { platform: 'harmony' } : {}),
    capturedAt: new Date().toISOString(),
    snapshot
  };
  const baselinePath = path.join(getBaselineBaseDir(), `${sanitizeName(baseline.name)}-${sanitizeName(deviceId)}-${randomUUID()}.json`);
  await fs.promises.mkdir(path.dirname(baselinePath), { recursive: true });
  await writeJson(baselinePath, baseline);
  return toPublicBaseline(baselinePath, baseline);
}

async function runRegression(deviceId, baselinePath, options = {}) {
  const pending = retries.get(options.retryId);
  if (options.retryId) {
    retries.delete(options.retryId);
    if (!pending || pending.owner !== options.owner || pending.deviceId !== deviceId ||
        pending.baselinePath !== baselinePath || pending.deadline <= Date.now()) throw new Error(tr('补采条件已变化，请重新运行回归。'));
  }
  await ensureDeviceOnline(deviceId);
  const baseline = readJson(baselinePath);
  if (!baseline?.snapshot) throw new Error('baseline_invalid');
  if ((baseline.snapshot.platform || 'android') !== devicePlatform(deviceId)) throw new Error(tr('基线与当前设备平台不同，未生成跨平台回归结论。'));
  if ((baseline.deviceId || baseline.snapshot.deviceId) !== deviceId) throw new Error('baseline_invalid');
  const identity = await retryIdentity(deviceId);
  const baselineDigest = digest(baseline);
  let previous;
  if (pending) {
    if (pending.identity !== identity || pending.baselineDigest !== baselineDigest) throw new Error(tr('补采条件已变化，请重新运行回归。'));
    previous = JSON.parse(await fs.promises.readFile(pending.file,'utf8')).current;
    if (digest(previous) !== pending.snapshotDigest || pending.deadline <= Date.now()) throw new Error(tr('补采条件已变化，请重新运行回归。'));
  }
  const current = await collectSnapshot(deviceId, {previous, includePerformance:previous ? !previous.performanceSkipped : options.includePerformance});
  if (identity && (identity !== await retryIdentity(deviceId) || pending && pending.deadline <= Date.now())) {
    throw new Error(tr('补采条件已变化，请重新运行回归。'));
  }
  const comparedAt = new Date();
  const id = 'regression-' + randomUUID();
  const outputDir = path.join(getReportBaseDir(), id);
  await fs.promises.mkdir(outputDir, { recursive: true });

  const diff = compareSnapshots(baseline.snapshot, current);
  const status = diff.status;
  const result = {
    version: 2,
    id, ...(pending ? {parentRunId:pending.id} : {}),
    name: String(options.name || '').trim() || tr("{0} 回归差异报告", { 0: current.device.model || deviceId }),
    appVersion: getAppVersion(),
    status,
    baseline: {
      checks: baseline.snapshot.checks,
      name: baseline.name || path.basename(baselinePath),
      path: baselinePath,
      deviceId: baseline.deviceId || baseline.snapshot.deviceId || '',
      capturedAt: baseline.capturedAt || baseline.snapshot.capturedAt || ''
    },
    deviceId,
    ...(current.platform === 'harmony' ? { platform: 'harmony' } : {}),
    comparedAt: comparedAt.toISOString(),
    outputDir,
    diff,
    current
  };
  const summaryPath = path.join(outputDir, 'regression-result.json');
  const reportPath = path.join(outputDir, 'regression-report.md');
  await writeJson(summaryPath, result);
  await fs.promises.writeFile(reportPath, buildRegressionReport(result), 'utf8');
  const saved = { ...result, reportPath, summaryPath };
  rememberRetry(saved,identity,baselineDigest,options.owner,pending?.deadline ?? Date.now()+120000);
  return saved;
}

async function collectSnapshot(deviceId, options = {}) {
  const previous = options.previous;
  const need = key => !previous || previous.checks[key]?.state === 'error';
  const started = new Date().toISOString();
  const checks = { ...previous?.checks };
  function mark(key, ok, error, skipped = false, from = started) {
    const code = skipped || ok ? '' : /timeout|timed out|超时/i.test(error || '') ? 'timeout' : key + '_unavailable';
    checks[key] = { state: skipped ? 'skipped' : ok ? 'collected' : 'error', required:!skipped,
      code, from, to:new Date().toISOString(), ref: ['logcat','crash'].includes(key) ? 'logSamples/' + key : key };
  }
  if (isHarmonyDevice(deviceId)) {
    const data = await collectHarmonyQualitySnapshot(deviceId, options);
    if (need('props')) mark('props', !data.propertyErrors?.length && Object.keys(data.props).length > 0, data.propertyErrors?.join());
    if (need('packages')) mark('packages', !data.packageError && !data.versionMetadataIncomplete, data.packageError);
    if (need('logcat')) mark('logcat', !data.logError, data.logError);
    mark('crash', false, '', true);
    if (need('performance')) mark('performance', !!data.performance && !data.performanceError, data.performanceError, data.performanceSkipped);
    return { ...data, checks, logSamples:{logcat:data.logs} };
  }
  const data = { ...previous, deviceId, checks, logSamples:{...previous?.logSamples} };
  const collect = async (key, read, assign) => {
    if (!need(key)) return;
    const from = new Date().toISOString();
    try {
      const value = await read();
      assign(value);
      mark(key,true,'',false,from);
    } catch (error) {
      assign(null);
      mark(key,false,error.message,false,from);
    }
  };
  const adb = async (args,timeout) => {
    const result = await runAdb(['-s',deviceId,...args], timeout);
    if (!result.ok) throw new Error(result.error);
    return result.stdout;
  };
  data.performanceSkipped = options.includePerformance === false;
  if (data.performanceSkipped) mark('performance',false,'',true);
  await Promise.all([
    collect('props',async () => {
      const props = parseGetprop(await adb(['shell','getprop'], COMMAND_TIMEOUT_MS));
      if (!PROP_KEYS.some(key=>props[key])) throw new Error(tr('未取得可验证的数据'));
      return props;
    }, props => { data.props = props || {}; data.device = buildDeviceInfo(data.props); }),
    collect('packages', async () => {
      const list = await packageManager.listPackages(deviceId);
      if (!Array.isArray(list)) throw new Error(tr('未取得可验证的数据'));
      return list;
    }, packages => { data.packages = packages || []; }),
    collect('logcat',()=>adb(['logcat','-d','-v','threadtime','-t','600'], LOG_TIMEOUT_MS),
      text => { data.logSamples.logcat = text === null ? null : analyzeLogs(text); }),
    collect('crash',()=>adb(['logcat','-b','crash','-d','-v','threadtime','-t','200'], LOG_TIMEOUT_MS),
      text => { data.logSamples.crash = text === null ? null : analyzeLogs(text); }),
    !data.performanceSkipped && collect('performance',async () => {
      const sample = await performanceMonitor.collectSnapshot(deviceId, false, {timeoutMs:12000,includeFps:true,fallbackToLegacy:true});
      if (!sample || sample.sampleError || ![sample.cpu?.usage,sample.memory?.usage].some(Number.isFinite)) {
        throw new Error(sample?.sampleError || 'no_metrics');
      }
      return sample;
    }, snapshot => { data.performance = snapshot; })
  ]);
  const samples = Object.values(data.logSamples).filter(Boolean);
  const issues = [...new Map(samples.flatMap(sample=>sample.issues).map(item=>[item.label,item])).values()];
  data.logs = {lineCount:samples.reduce((sum,sample)=>sum+sample.lineCount,0), issueCount:issues.length, issues};
  data.packageError = checks.packages.code;
  data.performanceError = checks.performance.code;
  data.logError = [checks.logcat.code,checks.crash.code].filter(Boolean).join('; ');
  data.capturedAt = new Date().toISOString();
  return data;
}

function compareSnapshots(baseline, current) {
  if ((baseline.platform || 'android') !== (current.platform || 'android')) throw new Error(tr('基线与当前设备平台不同，未生成跨平台回归结论。'));
  const rows = coverage(baseline,current);
  const ok = key => rows.some(row=>row.key === key && row.verdict === 'passed');
  if (current.platform === 'harmony') {
    const diff = compareHarmonyQuality(baseline, current, ok('packages') ? comparePackages : () => ({added:[],removed:[],changed:[]}), metricDelta);
    return finalize(diff,rows,current);
  }
  const propDiffs = ok('props') ? compareProps(baseline.props, current.props) : [];
  const packageDiff = ok('packages') ? comparePackages(baseline.packages, current.packages) : {added:[], removed:[], changed:[]};
  const performanceDiff = ok('performance') ? comparePerformance(baseline.performance, current.performance) : {metrics:[],warnings:[],skipped:current.performanceSkipped === true};
  const logIssues = current.logs?.issues || [];
  const findings = [];

  propDiffs.forEach(item => findings.push({ severity: isCriticalProp(item.key) ? 'high' : 'medium', label: tr("系统属性变化：{0}", { 0: item.key }), detail: `${item.before || '-'} -> ${item.after || '-'}` }));
  packageDiff.removed.slice(0, 30).forEach(item => findings.push({ severity: item.system ? 'high' : 'medium', label: tr("应用减少：{0}", { 0: item.packageName }), detail: item.versionCode ? `versionCode ${item.versionCode}` : item.path || '' }));
  packageDiff.added.slice(0, 30).forEach(item => findings.push({ severity: item.system ? 'medium' : 'low', label: tr("应用新增：{0}", { 0: item.packageName }), detail: item.versionCode ? `versionCode ${item.versionCode}` : item.path || '' }));
  packageDiff.changed.slice(0, 50).forEach(item => findings.push({ severity: item.system ? 'medium' : 'low', label: tr("应用变化：{0}", { 0: item.packageName }), detail: item.changes.map(change => `${change.key}: ${change.before || '-'} -> ${change.after || '-'}`).join('; ') }));
  performanceDiff.warnings.forEach(item => findings.push({ severity: item.severity, label: item.label, detail: item.detail }));
  logIssues.slice(0, 30).forEach(item => findings.push({ severity: item.severity, label: tr("日志异常：{0}", { 0: item.label }), detail: item.detail }));

  const highCount = findings.filter(item => item.severity === 'high').length;
  const mediumCount = findings.filter(item => item.severity === 'medium').length;
  return finalize({
    summary: findings.length === 0 ? tr("未发现回归差异") : tr("发现 {0} 项差异或风险", { 0: findings.length }),
    highCount,
    mediumCount,
    lowCount: findings.length - highCount - mediumCount,
    propDiffs:propDiffs.map(item=>({...item,severity:isCriticalProp(item.key)?'high':'medium'})),
    packageDiff,
    performanceDiff,
    logIssues,
    findings
  },rows,current);
}

function compareProps(before, after) {
  return PROP_KEYS
    .map(key => ({ key, before: before[key] || '', after: after[key] || '' }))
    .filter(item => item.before !== item.after);
}

function comparePackages(before, after) {
  const beforeMap = new Map(before.map(item => [item.packageName, item]));
  const afterMap = new Map(after.map(item => [item.packageName, item]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const item of after) {
    if (!beforeMap.has(item.packageName)) added.push(item);
  }
  for (const item of before) {
    if (!afterMap.has(item.packageName)) removed.push(item);
  }
  for (const [packageName, oldItem] of beforeMap.entries()) {
    const nextItem = afterMap.get(packageName);
    if (!nextItem) continue;
    const changes = ['versionCode', 'path', 'system', 'enabled']
      .map(key => ({ key, before: oldItem[key], after: nextItem[key] }))
      .filter(change => String(change.before ?? '') !== String(change.after ?? ''));
    if (changes.length) changed.push({ packageName, system: nextItem.system === true || oldItem.system === true, changes });
  }
  return { added, removed, changed };
}

function comparePerformance(before, after) {
  const warnings = [];
  if (!after) return { warnings: [{ severity: 'low', label: tr("当前性能快照未生成"), detail: tr("请检查设备状态或 ADB 连接") }], metrics: [] };
  const metrics = [
    metricDelta('CPU', before?.cpu?.usage, after?.cpu?.usage, '%', 30),
    metricDelta('内存', before?.memory?.usage, after?.memory?.usage, '%', 20),
    metricDelta('存储空间', getDataUsage(before), getDataUsage(after), '%', 10),
    metricDelta('温度', getTemperature(before), getTemperature(after), '°C', 8),
    metricDelta('前台 FPS', measuredFps(before?.fps?.foreground), measuredFps(after?.fps?.foreground), ' FPS', -15)
  ].filter(Boolean);
  metrics.forEach(item => {
    if (item.regressed) warnings.push({ severity: item.severity, label: tr("性能回退：{0}", { 0: item.label }), detail: `${item.beforeText} -> ${item.afterText}` });
  });
  (after.warnings || []).forEach(item => warnings.push({ severity: 'medium', label: tr("性能告警：{0}", { 0: item.label }), detail: item.type || '' }));
  return { warnings, metrics };
}

function metricDelta(label, before, after, suffix, threshold) {
  if (after == null || after === '' || !Number.isFinite(Number(after))) return null;
  const beforeNum = before != null && before !== '' && Number.isFinite(Number(before)) ? Number(before) : null;
  const afterNum = Number(after);
  const delta = beforeNum == null ? null : Number((afterNum - beforeNum).toFixed(1));
  let regressed = false;
  if (delta != null && threshold >= 0) regressed = delta >= threshold;
  if (delta != null && threshold < 0) regressed = delta <= threshold;
  return {
    label: tr(label),
    before: beforeNum,
    after: afterNum,
    delta,
    beforeText: beforeNum == null ? '-' : `${beforeNum}${suffix}`,
    afterText: `${afterNum}${suffix}`,
    regressed,
    severity: label === 'CPU' || label === '内存' || label === '温度' ? 'medium' : 'low'
  };
}

function analyzeLogs(text) {
  const source = String(text || '');
  const patterns = [
    { label: 'Java Crash', severity: 'high', regex: /FATAL EXCEPTION|AndroidRuntime.*FATAL|java\.lang\.\w+Exception|NullPointerException/i },
    { label: 'ANR', severity: 'high', regex: /ANR in |Application Not Responding|am_anr/i },
    { label: 'Native Crash', severity: 'high', regex: /Fatal signal|SIGSEGV|SIGABRT|tombstone|backtrace:/i },
    { label: 'OOM', severity: 'medium', regex: /OutOfMemoryError|Failed to allocate|lowmemorykiller/i },
    { label: 'Watchdog', severity: 'medium', regex: /Watchdog|watchdog.*killed|Blocked in handler/i }
  ];
  const lines = source.split(/\r?\n/).filter(Boolean);
  const issues = [];
  for (const pattern of patterns) {
    const line = lines.find(item => pattern.regex.test(item));
    if (line) issues.push({ label: pattern.label, severity: pattern.severity, detail: trim(line, 220) });
  }
  return { lineCount: lines.length, issueCount: issues.length, issues };
}

function buildRegressionReport(result) {
  const { diff, baseline, current } = result;
  const missing = key => diff.coverage.some(c => c.key === key && c.verdict === 'unverified');
  const stateLabel = { collected:tr('已采集'), error:tr('采集失败'), skipped:tr('已跳过'), unknown:tr('未知') };
  const lines = [
    tr("# 回归差异报告"),
    '',
    tr("## 概要"),
    '',
    tr("- 状态：{0}", { 0: statusText(result.status) }),
    tr("- 结论：{0}", { 0: diff.summary }),
    tr("- 当前设备：{0}", { 0: result.deviceId }),
    tr("- 当前型号：{0}", { 0: current.device.model || '-' }),
    tr("- 基线：{0}", { 0: baseline.name || '-' }),
    tr("- 基线设备：{0}", { 0: baseline.deviceId || '-' }),
    tr("- 基线时间：{0}", { 0: baseline.capturedAt || '-' }),
    tr("- 对比时间：{0}", { 0: result.comparedAt }),
    tr("- 应用版本：{0}", { 0: result.appVersion }),
    '',
    ...(result.parentRunId ? ['- parentRunId: ' + result.parentRunId] : []),
    ...diff.coverage.map(row => `- ${row.label}：${stateLabel[row.baseline]} → ${stateLabel[row.current]} / ${statusText(row.verdict)} ${row.reason}` +
      (row.from ? ` (${row.from} – ${row.to})` : '') + (row.code ? ' [' + row.code + ']' : '')),
    '',
    tr("## 风险汇总"),
    '',
    tr("- 高风险：{0}", { 0: diff.highCount }),
    tr("- 中风险：{0}", { 0: diff.mediumCount }),
    tr("- 低风险：{0}", { 0: diff.lowCount }),
    ''
  ];
  if (current.platform === 'harmony') lines.push(tr('- 设备平台：Harmony/OpenHarmony'), tr('- 系统版本：{0}', { 0: current.device.systemVersion || '-' }), '');

  if (diff.findings.length === 0) {
    lines.push(diff.coverageMissing ? diff.summary : tr("- 未发现差异或风险"), '');
  } else {
    diff.findings.forEach(item => lines.push(`- [${item.severity}] ${item.label}：${item.detail || '-'}`));
    lines.push('');
  }

  lines.push(tr("## 系统属性变化"), '');
  if (missing('props')) lines.push(tr('未验证'));
  else if (diff.propDiffs.length === 0) lines.push(tr("- 无"));
  else {
    lines.push(tr("| 属性 | 基线 | 当前 |"), '| --- | --- | --- |');
    diff.propDiffs.forEach(item => lines.push(`| ${escapeTable(item.key)} | ${escapeTable(item.before || '-')} | ${escapeTable(item.after || '-')} |`));
  }

  lines.push('', tr("## 应用包变化"), '');
  if (missing('packages')) lines.push(tr('未验证'));
  else {
  lines.push(tr("- 新增：{0}", { 0: diff.packageDiff.added.length }));
  lines.push(tr("- 删除：{0}", { 0: diff.packageDiff.removed.length }));
  lines.push(tr("- 变化：{0}", { 0: diff.packageDiff.changed.length }), '');
  appendPackageRows(lines, tr("新增应用"), diff.packageDiff.added);
  appendPackageRows(lines, tr("删除应用"), diff.packageDiff.removed);
  appendChangedPackageRows(lines, diff.packageDiff.changed);
  }

  lines.push('', tr("## 性能变化"), '');
  if (diff.performanceDiff.skipped) lines.push(tr('已跳过'));
  else if (diff.performanceDiff.metrics.length === 0) {
    lines.push(tr("- 当前性能数据不足，未生成对比"));
  } else {
    lines.push(tr("| 指标 | 基线 | 当前 | 变化 |"), '| --- | ---: | ---: | ---: |');
    diff.performanceDiff.metrics.forEach(item => {
      lines.push(`| ${item.label} | ${item.beforeText} | ${item.afterText} | ${item.delta == null ? '-' : item.delta} |`);
    });
  }
  if (diff.performanceDiff.warnings.length) {
    lines.push('', tr("### 性能告警"), '');
    diff.performanceDiff.warnings.forEach(item => lines.push(`- [${item.severity}] ${item.label}：${item.detail || '-'}`));
  }

  lines.push('', tr("## 当前日志异常"), '');
  if (diff.logIssues.length === 0 && (missing('logcat') || missing('crash'))) lines.push(tr('未验证'));
  else if (diff.logIssues.length === 0) lines.push(tr("- 未在当前日志尾部发现 Crash/ANR/OOM 等关键异常"));
  else diff.logIssues.forEach(item => lines.push(`- [${item.severity}] ${item.label}：${item.detail}`));

  lines.push('', tr("## 当前设备信息"), '');
  Object.entries(current.device).forEach(([key, value]) => lines.push(`- ${key}：${value || '-'}`));
  lines.push('');
  return lines.join('\n');
}

function appendPackageRows(lines, title, rows) {
  lines.push(`### ${title}`, '');
  if (!rows.length) {
    lines.push(tr("- 无"), '');
    return;
  }
  lines.push(tr("| 包名 | versionCode | 类型 | 路径 |"), '| --- | ---: | --- | --- |');
  rows.slice(0, 80).forEach(item => {
    lines.push(`| ${escapeTable(item.packageName)} | ${escapeTable(item.versionCode || '-')} | ${item.system === null ? tr('未验证') : item.system ? tr("系统") : tr("用户")} | ${escapeTable(item.path || '-')} |`);
  });
  if (rows.length > 80) lines.push(tr("| ... | 还有 {0} 项 | | |", { 0: rows.length - 80 }));
  lines.push('');
}

function appendChangedPackageRows(lines, rows) {
  lines.push(tr("### 变化应用"), '');
  if (!rows.length) {
    lines.push(tr("- 无"), '');
    return;
  }
  lines.push(tr("| 包名 | 变化 |"), '| --- | --- |');
  rows.slice(0, 100).forEach(item => {
    lines.push(`| ${escapeTable(item.packageName)} | ${escapeTable(item.changes.map(change => `${change.key}: ${change.before || '-'} -> ${change.after || '-'}`).join('; '))} |`);
  });
  if (rows.length > 100) lines.push(tr("| ... | 还有 {0} 项 |", { 0: rows.length - 100 }));
  lines.push('');
}

async function listBaselines(raw = {}, signal) {
  const options = {};
  for (const key of ['deviceId','project','platform','query','cursor','selectedPath','source']) {
    if (typeof raw?.[key] === 'string' && raw[key]) options[key]=raw[key].slice(0,4096);
  }
  options.limit = raw?.limit;
  options.refresh = raw?.refresh === true;
  const page = await baselineIndex.query(getBaselineBaseDirs(),options,signal);
  const issue = {invalid:tr('基线文件损坏或格式无效'),denied:tr('无法读取基线目录或文件'),missing:tr('基线文件已移除')};
  const row = item=>{
    const {checks,performanceSkipped,stamp: _stamp,time: _time,token: _token,...data}=item;
    const coverage = sources({platform:item.platform,performanceSkipped,checks},true);
    return {...data,coverage,coverageMissing:coverage.filter(c=>c.required && c.state!=='collected').length,
      packageCount:coverage.some(c=>c.key==='packages' && c.state==='collected') ? data.packageCount : null};
  };
  return {...page,baselines:page.baselines.map(row),selected:page.selected && row(page.selected),
    issues:page.issues.map(item=>({path:item.path,reason:issue[item.kind]}))};
}

function toPublicBaseline(filePath, data) {
  const coverage = sources(data.snapshot);
  return {
    id: data.id || filePath,
    name: data.name || path.basename(filePath),
    path: filePath,
    deviceId: data.deviceId || data.snapshot?.deviceId || '',
    model: data.snapshot?.device?.model || '',
    ...(data.snapshot?.platform === 'harmony' ? { platform: 'harmony', systemVersion: data.snapshot.device.systemVersion || '', apiVersion: data.snapshot.device.apiVersion ?? null }
      : { android: data.snapshot?.device?.android || '' }),
    build: data.snapshot?.device?.build || '',
    coverage, coverageMissing: coverage.filter(c=>c.required && c.state !== 'collected').length,
    packageCount: coverage.find(c=>c.key==='packages').state === 'collected' ? data.snapshot.packages.length : null,
    capturedAt: data.capturedAt || data.snapshot?.capturedAt || ''
  };
}

async function ensureDeviceOnline(deviceId) {
  if (isHarmonyDevice(deviceId)) {
    const result = await checkHarmonyDevice(deviceId);
    if (!result.ok) throw new Error(result.error || tr('所选鸿蒙设备不在线或不可用。'));
    return;
  }
  const state = await runAdb(['-s', deviceId, 'get-state'], COMMAND_TIMEOUT_MS);
  if (!state.ok || String(state.stdout || '').trim() !== 'device') {
    throw new Error(`device_offline:${deviceId}`);
  }
}

function parseGetprop(text) {
  const props = {};
  String(text || '').split(/\r?\n/).forEach(line => {
    const match = line.match(/^\[([^\]]+)\]:\s*\[(.*)\]$/);
    if (match) props[match[1]] = match[2];
  });
  return props;
}

function buildDeviceInfo(props) {
  return {
    brand: props['ro.product.brand'] || '',
    manufacturer: props['ro.product.manufacturer'] || '',
    model: props['ro.product.model'] || '',
    device: props['ro.product.device'] || '',
    product: props['ro.product.name'] || '',
    android: props['ro.build.version.release'] || '',
    sdk: props['ro.build.version.sdk'] || '',
    build: props['ro.build.display.id'] || '',
    fingerprint: props['ro.build.fingerprint'] || '',
    abi: props['ro.product.cpu.abi'] || '',
    serial: props['ro.serialno'] || ''
  };
}

function isCriticalProp(key) {
  return ['ro.build.fingerprint', 'ro.build.display.id', 'ro.build.version.release', 'ro.build.version.sdk'].includes(key);
}

function getDataUsage(snapshot) {
  if (snapshot?.platform === 'harmony') return harmonyMetricValues(snapshot).dataUsed;
  const disks = snapshot?.disk || [];
  return disks.find(item => item.mount === '/data')?.usage ?? null;
}

function getTemperature(snapshot) {
  if (snapshot?.platform === 'harmony') return harmonyMetricValues(snapshot).batteryTemp;
  return snapshot?.battery?.temperature ?? snapshot?.thermal?.hottest ?? null;
}

function normalizeBaselinePath(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const resolved = path.resolve(text);
  const allowed = getBaselineBaseDirs().map(item => path.resolve(item));
  return allowed.some(base => resolved === base || resolved.startsWith(`${base}${path.sep}`)) && fs.existsSync(resolved) ? resolved : '';
}

function runAdb(args, timeoutMs = COMMAND_TIMEOUT_MS) {
  return runRuntimeAdb(args, { timeoutMs }).then((res) => ({
    ok: res.ok,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.ok ? undefined : (res.stderr || res.error || 'ADB command failed')
  }));
}

function getBaselineBaseDir() {
  return path.join(getQualityCenterBaseDir(), BASELINE_DIR);
}

function getReportBaseDir() {
  return path.join(getQualityCenterBaseDir(), REPORT_DIR);
}

function getBaselineBaseDirs() {
  return uniquePaths([
    getBaselineBaseDir(),
    path.join(app.getPath('userData'), BASELINE_DIR)
  ]);
}

function getQualityCenterBaseDir() {
  return readQualityCenterPath() || path.join(app.getPath('userData'), QUALITY_CENTER_DIR);
}

function readQualityCenterPath() {
  try {
    const settingsFilePath = path.join(app.getPath('userData'), SETTINGS_FILE);
    if (!fs.existsSync(settingsFilePath)) return '';
    const settings = JSON.parse(fs.readFileSync(settingsFilePath, 'utf8'));
    return String(settings.qualityCenterPath || '').trim();
  } catch {
    return '';
  }
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

async function writeJson(filePath, data) {
  await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function normalizeDeviceId(value) {
  return String(value || '').trim();
}

function sanitizeName(value) {
  return String(value || 'item').replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_').slice(0, 80) || 'item';
}

function formatStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function uniquePaths(values) {
  return Array.from(new Set(values.map(item => String(item || '').trim()).filter(Boolean).map(item => path.resolve(item))));
}

function trim(value, max) {
  const text = String(value || '').trim();
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function escapeTable(value) {
  return String(value ?? '').replace(/\|/g, '\\|');
}

function statusText(status) {
  if (status === 'unverified') return tr('未验证');
  if (status === 'skipped') return tr('已跳过');
  return status === 'passed' ? tr("通过") : status === 'attention' ? tr("需关注") : tr("未通过");
}

// Read only a generated report ID. Neither a device target nor a filesystem
// path can be provided by the client. A regression alone is not a stress
// sample: even a valid comparison cannot release an unverified build.
async function readAgentRegression(reportId) {
  if (typeof reportId !== 'string' || !/^regression-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(reportId)) return null;
  const root = getReportBaseDir();
  if (!path.isAbsolute(root) || /^[\\/]{2}/.test(root)) return null;
  const file = path.join(root,reportId,'regression-result.json');
  try {
    const stat=await fs.promises.lstat(file);
    if (!stat.isFile() || stat.nlink!==1 || stat.size>16*1024*1024 || path.relative(file,await fs.promises.realpath(file))) return null;
    const data=JSON.parse(await fs.promises.readFile(file,'utf8'));
    const diff=data?.diff, rows=diff?.coverage, keys=['props','packages','logcat','crash','performance'];
    if (data?.version!==2 || data.id!==reportId || !Array.isArray(rows) || rows.length!==keys.length ||
        !['passed','unverified','attention','failed'].includes(data.status) || data.status!==diff.status ||
        rows.some((row,i)=>row.key!==keys[i] || typeof row.required!=='boolean' ||
          !['passed','unverified','attention','failed','skipped'].includes(row.verdict))) return null;
    const missing=rows.filter(row=>row.required && (row.baseline!=='collected'||row.current!=='collected'||row.verdict==='unverified')).map(row=>row.key);
    const failed=rows.filter(row=>row.verdict==='failed').map(row=>row.key);
    if (failed.length && data.status!=='failed' || missing.length && !['failed','unverified'].includes(data.status))return null;
    const {decide,createQualityPolicy}=require('./quality-trends.cjs');
    const policy=await createQualityPolicy(app.getPath('userData')).read();
    const gate=decide({actual:0,success:0,failed:0,cancelled:0,uncovered:0,issues:missing,hardBlock:data.status==='failed'},policy);
    const removed=missing.includes('packages')||!Array.isArray(diff.packageDiff?.removed)?null:diff.packageDiff.removed.length;
    return {ok:true,area:'quality',reportId,status:data.status,decision:gate.decision,ruleVersion:policy.revision,
      outcome:missing.length?'incomplete':'reviewed',missing,failed,removed,
      coverage:rows.map(({key,verdict})=>({key,verdict})),next:missing.length?'verify_missing_sources':'check_stress_gate'};
  } catch {return null;}
}
module.exports = { register, captureBaseline, runRegression, listBaselines, readAgentRegression };
