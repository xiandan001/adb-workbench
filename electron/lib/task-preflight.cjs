const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const MAX_INPUTS = 64;
const MAX_FILE_BYTES = 4 * 1024 ** 3;
const serialStep = step => step.type === 'rs232Query';
const ipProtocol = require('./task-ip-control.cjs');

async function inspectStationReview({ stationId, stationSerialConfirmation, steps, deviceIds }, { getStation, getSerialConnection, getStationPorts, getIpTarget = () => null }) {
  const failed = code => ({ issues: [{ code, section: 'station' }] });
  if (typeof stationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(stationId)) return failed('TASK_STATION_MISSING');
  let station;
  try { station = await getStation(stationId); } catch { return failed('TASK_STATION_READ'); }
  if (!station) return failed('TASK_STATION_MISSING');
  const needsSerial = steps.some(serialStep), needsDevice = !ipProtocol.protocolOnly(steps);
  let ports = [], serial = null;
  if (needsSerial) {
    try { ports = await getStationPorts(); } catch { return failed('TASK_STATION_SERIAL_READ'); }
    serial = await getSerialConnection();
  }
  const result = require('./test-stations.cjs').inspectStationTargets({ station, needsDevice, deviceIds, needsSerial, serial, ports, confirmation: stationSerialConfirmation });
  if (station.template && needsSerial) {
    const {protocol,ruleVersion,readback}=station.template;
    const serialSteps=steps.filter(serialStep);
    const prefix=protocol==='xbh' ? 'lango-' : protocol+'-';
    const mismatch=protocol!=='unknown' && serialSteps.some(step=>
      !step.rs232CommandId?.startsWith(prefix) || step.rs232Readback && !step.rs232Readback.queryId?.startsWith(prefix));
    if (ruleVersion!==1 || mismatch || (readback && serialSteps.some(step=>
      !step.rs232Readback && require('./task-rs232.cjs').compileTaskCommand(step)?.requiresConfirmation))) {
      result.issues.push({code:'TASK_STATION_PROTOCOL',section:'station'});
    }
  }
  if (steps.some(ipProtocol.ipStep) && !ipProtocol.stationMatches(station.ip, await getIpTarget())) result.issues.push({ code:'TASK_IP_STATION', section:'station' });
  const signature = createHash('sha256').update(JSON.stringify([station, result.signature])).digest('hex');
  return { issues: result.issues, station: { id: station.id, revision: station.revision, name: station.name, targets: result.targets, signature,
    ...(station.captureId && {captureId:station.captureId}),
    ...(station.template && {template:station.template}), ...(station.board && {board:station.board}) } };
}

function inputField(step) {
  if (step.type === 'installApk' || step.type === 'pushFile') return 'localPath';
  if (step.type === 'imageCompare') return step.baselinePath || !step.localPath ? 'baselinePath' : 'localPath';
  if (step.type === 'externalScript') {
    if (String(step.scriptPath || '').trim()) return 'scriptPath';
    return String(step.command || '').trim() || (step.adapter === 'maestro' && String(step.args || '').trim()) ? '' : 'scriptPath';
  }
  return '';
}

async function inspectInput(file, io) {
  if (typeof file !== 'string' || !file.trim()) return { code: 'TASK_FILE_REQUIRED' };
  // Do not turn previewing an imported script into an implicit UNC/device path access.
  if (!path.isAbsolute(file) || /^(?:\\{2}|\/{2})/.test(file) || file.length > 4000) return { code: 'TASK_FILE_LOCAL' };
  const fileName = path.basename(file).slice(0, 240);
  try {
    const stat = await io.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) return { code: 'TASK_FILE_UNREADABLE', fileName };
    await io.access(file, fs.constants.R_OK);
    return { fileName, identity: [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs] };
  } catch (error) { return { code: error.code === 'ENOENT' ? 'TASK_FILE_MISSING' : 'TASK_FILE_UNREADABLE', fileName }; }
}

async function taskInputFacts(steps, io = fs.promises) {
  return Promise.all(steps.flatMap((step, stepIndex) => {
    const field = inputField(step);
    return field ? [inspectInput(step[field], io).then(value => ({ ...value, stepIndex, field }))] : [];
  }));
}

const taskInputSignature = inputFacts => createHash('sha256').update(JSON.stringify(inputFacts)).digest('hex');

async function inspectTaskRun({ script, deviceIds = [], serialSessionId = '', stationId = '', stationSerialConfirmation = '' } = {}, {
  listDevices, isBusy = () => false, getSerialConnection = () => null, io = fs.promises,
  getStation = () => null, getStationPorts = () => [], getIpTarget = () => null,
} = {}) {
  const steps = Array.isArray(script?.steps) ? script.steps : [];
  const targets = Array.isArray(deviceIds) ? [...new Set(deviceIds)] : [];
  const issues = [], checked = { devices: 0, files: 0 };
  try {
    require('./task-loop-model.mjs').validateStepLoops(steps);
    if (steps.some(step=>step?.flow!=null)) require('./task-visual-flow.cjs').validateFlow(steps,script.mode);
  } catch(error) {
    return { ok:false, issues:[{code:'TASK_FLOW_INVALID',section:'steps',stepIndex:error.stepIndex||0}], checked, fingerprint:'' };
  }
  let rs232Commands = [];
  let ipCommands = [], ipTarget = null;
  if (steps.some(ipProtocol.ipStep)) {
    try {
      ipCommands = ipProtocol.validateIpPlan(script);
      ipTarget = ipProtocol.checkIpTarget(await getIpTarget(), ipCommands);
    } catch (error) {
      const section = error.code === 'TASK_IP_LIMIT' ? 'stress' : error.code === 'TASK_PROTOCOL_LOOP_LIMIT' ? 'steps' : 'ip';
      issues.push({ code:error.code || 'TASK_IP_CHANGED', section,
        ...(Number.isInteger(error.stepIndex) ? {stepIndex:error.stepIndex} : {}) });
    }
  }
  const requiredInputs = steps.map(inputField).filter(Boolean).length;
  if (!steps.length) issues.push({ code: 'TASK_STEPS_REQUIRED', section: 'steps' });
  if (requiredInputs > MAX_INPUTS) issues.push({ code: 'TASK_PREVIEW_INPUT_LIMIT', section: 'steps' });
  if (steps.some(serialStep)) {
    try {
      const serial = require('./task-rs232.cjs').validateSerialPlan(script);
      rs232Commands = (serial.commands || []).map(({ stepId, commandId, hex, title, requiresConfirmation, finalCheck, attempts, singleOnly, receiveOnly, transition, parentStepId, caseNumber, expected, format, readbackId }) => ({
        stepId, commandId, hex, title, requiresConfirmation, finalCheck, attempts, singleOnly: Boolean(singleOnly), receiveOnly: Boolean(receiveOnly),
        transition: Boolean(transition), stepIndex: steps.findIndex(step => step.id === (parentStepId || stepId)),
        ...(caseNumber ? { caseNumber, expected, format, readbackId } : {}),
      }));
    } catch (error) {
      const stress = error.code === 'TASK_RS232_LIMIT' ||
        error.code === 'TASK_RS232_SINGLE_ONLY' && !steps[error.stepIndex]?.loops?.length;
      issues.push({ code: error.code || 'TASK_RS232_QUERY', section: stress ? 'stress' : 'steps',
        ...(Number.isInteger(error.stepIndex) ? { stepIndex: error.stepIndex } : {}) });
    }
  }
  if (issues.length) return { ok: false, issues, checked, fingerprint: '' };

  const needsSerial = steps.some(serialStep), needsDevice = !ipProtocol.protocolOnly(steps);
  const inputs = await taskInputFacts(steps, io);

  const deviceIdentity = [];
  if (needsDevice) {
    if (!targets.length || targets.length > 32 || ((needsSerial || ipCommands.length) && targets.length !== 1)) issues.push({ code: needsSerial || ipCommands.length ? 'TASK_SERIAL_SINGLE_DEVICE' : 'TASK_TARGETS_REQUIRED', section: 'targets' });
    else {
      const listed = await listDevices();
      const indexed = new Map(listed.map(device => [device.id, device]));
      for (const id of targets) {
        const device = indexed.get(id);
        const code = device?.status === 'unauthorized' ? 'TASK_TARGET_UNAUTHORIZED' : device?.status === 'unconfirmed' ? 'TASK_TARGET_UNCONFIRMED'
          : device?.status !== 'device' ? 'TASK_TARGET_OFFLINE' : isBusy(id) ? 'TASK_TARGET_BUSY' : '';
        if (code) issues.push({ code, section: 'targets', deviceId: id });
        else { checked.devices++; deviceIdentity.push([id, device.generation ?? 0]); }
      }
    }
  }

  let serialIdentity = null;
  if (needsSerial) {
    const serial = await getSerialConnection();
    if (serial?.status !== 'connected' || !serial?.sessionId) issues.push({ code: 'TASK_SERIAL_DISCONNECTED', section: 'serial' });
    else if (serial.sessionId !== serialSessionId) issues.push({ code: 'TASK_SERIAL_CHANGED', section: 'serial' });
    else if (serial.busy) issues.push({ code: 'TASK_SERIAL_BUSY', section: 'serial' });
    else if (serial.blockedCommandIds?.length) issues.push({ code: 'TASK_SERIAL_AMBIGUOUS', section: 'serial' });
    else serialIdentity = [serial.sessionId, serial.path];
  }
  let station;
  if (stationId !== '') {
    const reviewed = await inspectStationReview({ stationId, stationSerialConfirmation, steps, deviceIds: targets }, { getStation, getSerialConnection, getStationPorts, getIpTarget });
    station = reviewed.station;
    issues.push(...reviewed.issues);
    if (serialIdentity && station?.targets.serial && station.targets.serial.sessionId !== serialSessionId) issues.push({ code: 'TASK_SERIAL_CHANGED', section: 'serial' });
  }
  for (const { code, stepIndex, fileName } of inputs) {
    if (code) issues.push({ code, section: 'steps', stepIndex, ...(fileName ? { fileName } : {}) });
    else checked.files++;
  }
  const ok = !issues.length;
  const fingerprint = ok ? createHash('sha256').update(JSON.stringify([script, deviceIdentity, serialIdentity, inputs, rs232Commands, ...(ipTarget ? [ipProtocol.binding(ipTarget)] : []), ...(station ? [station.signature] : [])])).digest('hex') : '';
  return { ok, issues, checked, fingerprint, ...(station ? { station } : {}), ...(ipTarget ? {ipTarget, ipCommands} : {}), ...(ok ? { deviceGenerations: deviceIdentity, inputSignature: taskInputSignature(inputs), rs232Commands } : {}) };
}

module.exports = { inspectTaskRun, inspectStationReview, taskInputFacts, taskInputSignature };
