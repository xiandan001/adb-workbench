'use strict';

// LAN auto-run is a narrower capability than starting a local saved script.
// Unknown step kinds and operations with their own consent stay manual.
const ordinary = new Set(['delay', 'perfSnapshot', 'imageCompare', 'waitText', 'assertText',
  'waitLog', 'tap', 'longPress', 'swipe', 'input']);
const navigation = /^(?:3|4|19|20|21|22|23|66|67|82|(?:KEYCODE_)?(?:HOME|BACK|DPAD_(?:UP|DOWN|LEFT|RIGHT|CENTER)|ENTER|DEL|MENU))$/;
const policy = require('./task-rs232-policy.json');

// The legacy query list is also used by IP Control. Serial has additional
// built-in read operations saved as snapshots; only their canonical bytes
// may be sent unattended, never user-defined frames or write+readback pairs.
function knownReadFrame(command) {
  if (!command || policy[command.commandId] !== 'read' || !command.finalCheck ||
      command.requiresConfirmation || command.singleOnly || command.transition || command.receiveOnly) return false;
  const id = command.commandId;
  const canonical = require('./task-rs232.cjs').compileQuery(id);
  if (canonical) return canonical.hex === command.hex;
  const catalog = id.startsWith('tcl-') ? require('./rs232-protocol-tcl.json') : require('./rs232-protocol-catalog.json');
  const item = catalog.commands.find(row=>row.id===id);
  if (!item || item.referenceOnly || item.needsReview || item.hazardous) return false;
  return require('./rs232-custom-reply-rule.mjs').rs232ReplyTemplateIdentity(item.template)?.hex === command.hex;
}

// An advisory projection only: it must never replace the live queue checks.
function eligibilityHint(script) {
  if (!script.steps?.length) return 'manual';
  if (script.report?.includeAiSummary === true || script.aiTargetDeviceId) return 'ai';
  let hint='auto';
  const ordinaryScript=script.steps.every(step => {
    if (ordinary.has(step.type)) return true;
    switch (step.type) {
      case 'shell': return ['getprop ro.product.model','param get const.product.model'].includes(step.command);
      case 'keyevent': return navigation.test(String(step.keyCode).trim());
      case 'screenshot': return !step.localPath;
      case 'inspection': return step.includeAiSummary === false && !step.includeBugreport;
      case 'ipControlQuery': hint='protocol'; return true;
      case 'rs232Query': hint='protocol'; return !step.rs232Readback && policy[step.rs232CommandId]==='read';
      default: return false;
    }
  });
  return ordinaryScript?hint:'manual';
}

function autoEligible(script, check) {
  if (!check?.ok || !check.station || check.station.board) return false;
  const hint=eligibilityHint(script);
  if(hint!=='protocol')return hint==='auto';
  return script.steps.every(step=>{
    if(step.type==='ipControlQuery')return check.ipCommands?.some(cmd=>cmd.stepId===step.id && cmd.commandId===step.ipCommandId);
    if(step.type!=='rs232Query')return true;
    const command=check.rs232Commands?.find(row=>row.stepId===step.id);
    return command?.commandId===step.rs232CommandId && knownReadFrame(command);
  });
}

const busy = new Set(['TASK_TARGET_BUSY','TASK_SERIAL_BUSY','TASK_IP_BUSY']);
const stale = new Set(['TASK_SERIAL_CHANGED','TASK_STATION_DEVICE','TASK_STATION_MISSING',
  'TASK_STATION_SERIAL_IDENTITY','TASK_STATION_SERIAL_PORT','TASK_IP_STATION','TASK_PREFLIGHT_CHANGED']);
const reportable = new Set(['TASK_TARGET_OFFLINE','TASK_TARGET_UNAUTHORIZED','TASK_TARGET_UNCONFIRMED',
  'TASK_SERIAL_DISCONNECTED','TASK_SERIAL_AMBIGUOUS','TASK_STATION_SERIAL_CONFIRM','TASK_STATION_SERIAL_CONFIG',
  'TASK_IP_CHANGED','TASK_IP_UDP_AMBIGUOUS','RESOURCE_BUSY','STALE_BINDING','STATION_FORBIDDEN','MANUAL_REQUIRED']);

function failureCode(issues) {
  const codes=(issues||[]).map(issue=>issue.code);
  if (codes.length && codes.every(code=>busy.has(code))) return 'RESOURCE_BUSY';
  const code=codes.find(value=>!busy.has(value));
  if (reportable.has(code)) return code;
  if (stale.has(code)) return 'STALE_BINDING';
  if (code?.startsWith('TASK_FILE_')) return 'TASK_FILE_UNREADABLE';
  return 'PREFLIGHT_FAILED';
}

module.exports={ autoEligible, eligibilityHint, failureCode };
