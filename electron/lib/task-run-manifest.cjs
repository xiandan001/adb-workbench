const { tr } = require('./localization.cjs');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const digest = value=>crypto.createHash('sha256').update(canonicalJson(value)).digest('hex');

function verifiedStation(station,proof) {
  if (!station) return null;
  const { template,targets }=station;
  const context={stationId:station.id,revision:station.revision,protocol:template?.protocol,
    ruleVersion:template?.ruleVersion,serial:targets?.serial?.actualConfig || null,ipMode:targets?.ip?.mode || '',
    policy:template ? digest(template) : ''};
  if (!station.board && !proof) return context;
  if (!template || !station.board || !proof || proof.digest!==station.board.digest ||
      typeof proof.firmware!=='string' || !/^[^\x00-\x1f\x7f]{1,128}$/.test(proof.firmware) || !proof.firmware.trim()) {
    throw new Error(tr('请重新核对实物板号和固件版本。'));
  }
  return {...context,asset:station.board.digest,source:'board-label',verifiedAt:new Date().toISOString(),firmware:proof.firmware.trim()};
}

function comparisonContext(script,station) {
  const steps=script.steps || [];
  const protocol=steps.filter(s=>['rs232Query','ipControlQuery'].includes(s.type));
  const protocolOnly=protocol.length>0 && steps.every(s=>s.type==='delay'||protocol.includes(s));
  return {version:1,protocolOnly,planned:script.mode==='stress' ? script.loop?.count || null : null,
    parameters:digest(protocol.map(s=>s.rs232Readback?.rows || [])),
    rules:digest(protocol.map(s=>[s.rs232CommandId,s.rs232Command,s.ipCommandId,s.rs232Readback?.queryId,s.rs232Readback?.format])),
    ...station};
}

function createRunComparisonIdentity(script, options = {}) {
  const content = {
    mode: script.mode || 'replay',
    steps: (script.steps || []).map(step => {
      // Default values for newly added guards must not invalidate an otherwise
      // unchanged manually authored script's pre-4.7.9 comparison identity.
      const value = { ...step };
      if (value.requireUnique === false) delete value.requireUnique;
      if (value.packageName === '') delete value.packageName;
      if (value.selector?.packageName === '') { value.selector = { ...value.selector }; delete value.selector.packageName; }
      return value;
    }),
    continueOnError: options.continueOnError ?? script.continueOnError ?? true,
    concurrency: Math.max(1, Math.min(Number(options.concurrency) || 1, 4))
  };
  if (script.targetPlatform === 'harmony') content.targetPlatform = 'harmony';
  return {
    ...(script.targetPlatform === 'harmony' ? { targetPlatform: 'harmony' } : {}),
    comparisonVersion: 1,
    comparisonContext:comparisonContext(script,options.verifiedStation),
    ...(script.mode === 'stress' && { stressPolicyHash: crypto.createHash('sha256').update(canonicalJson({
      loop:script.loop, acceptance:script.acceptance, includePerformance:script.report?.includePerformance === true
    })).digest('hex') }),
    scriptId: script.id || '',
    scriptHash: crypto.createHash('sha256').update(canonicalJson(content)).digest('hex'),
    scriptSteps: content.steps.map(step => ({ id: step.id, type: step.type, label: step.label })),
    ...(options.rerunSnapshot ? { inputHash: Array.isArray(options.rerunSnapshot.inputs) && options.rerunSnapshot.inputs.every(input => input.state === 'available')
      ? crypto.createHash('sha256').update(canonicalJson(options.rerunSnapshot.inputs)).digest('hex') : null,
      inputFileCount: options.rerunSnapshot.inputs?.length || 0 } : {})
  };
}

function deviceComparisonIdentity(identity) {
  if (identity?.transport === 'hdc') {
    const value = String(identity.harmonyUdid || '').trim().toLowerCase();
    return { transport: 'hdc', ...(/^[a-f\d]{8,128}$/.test(value) && !/^0+$/.test(value)
      ? { harmonyUdid: crypto.createHash('sha256').update(`hdc:harmonyUdid:${value}`).digest('hex') } : {}) };
  }
  const result = {};
  for (const key of ['androidId', 'wifiMac', 'roBootSerialno', 'roSerialno']) {
    const value = String(identity?.[key] || '').trim();
    const lower = value.toLowerCase();
    if (!value || ['null', 'unknown', '<unknown>', 'undefined', '0123456789abcdef', '1234567890'].includes(lower) || /^0+$/.test(lower)) continue;
    if (key === 'androidId' && (lower === '9774d56d682e549c' || !/^[a-f0-9]{16}$/.test(lower))) continue;
    if (key === 'wifiMac' && (!/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/.test(lower) || ['00:00:00:00:00:00', '02:00:00:00:00:00'].includes(lower))) continue;
    result[key] = crypto.createHash('sha256').update(`${key}:${key === 'wifiMac' || key === 'androidId' ? lower : value}`).digest('hex');
  }
  return result;
}

function writeRunManifest(record, { rerunSnapshot } = {}) {
  const outputDir = record.artifactDir || (record.artifactBaseDir
    ? path.join(record.artifactBaseDir, `run-${String(record.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`)
    : '');
  if (!outputDir) throw new Error(tr("任务缺少证据目录"));
  fs.mkdirSync(outputDir, { recursive: true });
  const runResultPath = path.join(outputDir, 'run-result.json');
  const manifest = {
    schemaVersion: 1,
    id: record.id,
    scriptName: record.scriptName,
    ...(record.targetPlatform === 'harmony' ? { targetPlatform: 'harmony' } : {}),
    comparisonVersion: record.comparisonVersion,
    ...(record.comparisonContext && {comparisonContext:record.comparisonContext}),
    scriptId: record.scriptId || '',
    scriptHash: record.scriptHash || '',
    ...(record.stressPolicyHash && {stressPolicyHash:record.stressPolicyHash}),
    scriptSteps: record.scriptSteps || [],
    ...(record.inputHash !== undefined ? { inputHash: record.inputHash, inputFileCount: record.inputFileCount } : {}),
    ...(record.analysisOrigin ? { analysisOrigin: record.analysisOrigin } : {}),
    ...(record.aiTargetDeviceId ? { aiTargetDeviceId: record.aiTargetDeviceId } : {}),
    ...(record.parentTaskId ? { parentTaskId: record.parentTaskId } : {}),
    ...(rerunSnapshot ? { rerunSnapshot } : {}),
    mode: record.mode || 'replay',
    status: record.status,
    ...(record.stressSummary ? { stressSummary: record.stressSummary } : {}),
    ...(record.protocolReview ? { protocolReview:record.protocolReview } : {}),
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    error: record.error || '',
    completedSteps: record.completedSteps || 0,
    failedSteps: record.failedSteps || 0,
    unverifiedSteps:record.unverifiedSteps||0, cancelledSteps:record.cancelledSteps||0,
    outcomes: require('./rs232-task-outcomes.mjs').outcomeCounts(record),
    totalSteps: record.totalSteps || 0,
    artifactDir: outputDir,
    runResultPath,
    stressReportPath: record.stressReportPath || '',
    stressResultPath: record.stressResultPath || '',
    logs: record.logs || [],
    deviceRuns: record.deviceRuns || [],
    devices: (record.deviceRuns || []).map(run => ({ deviceId: run.deviceId, status: run.status }))
  };
  fs.writeFileSync(runResultPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  record.artifactDir = outputDir;
  record.runResultPath = runResultPath;
  return manifest;
}

module.exports = { writeRunManifest, createRunComparisonIdentity, deviceComparisonIdentity, verifiedStation };
