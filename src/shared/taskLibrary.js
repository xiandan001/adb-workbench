import { tr } from './i18n.js';
import { prepareSavedTaskRun } from './taskQuickRun.js';
import { decodeRecordedSwipePath } from './taskRecorderGesture.js';
import rs232Queries from '../../electron/lib/task-rs232-queries.json' with { type: 'json' };
import rs232Policy from '../../electron/lib/task-rs232-policy.json' with { type: 'json' };
import singleCatalog from '../../electron/lib/task-rs232-single.json' with { type: 'json' };
import { validReadbackDraft } from './taskRs232Readback.js';

export const TASK_PACKAGE_PLACEHOLDER = '__PACKAGE_NAME__';
const MONKEY_LAUNCH = /^(\s*monkey\s+-p\s+)([^\r\n;|&<>"']+?)(\s+1\s*)$/i;
const ANDROID_PACKAGE = /^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/;

export function taskApplicationTarget(deviceIds, packageName) {
  if (deviceIds.length !== 1 || deviceIds[0].startsWith('hdc:') || typeof packageName !== 'string' ||
      packageName.length > 240 || !ANDROID_PACKAGE.test(packageName)) return null;
  return { deviceId: deviceIds[0], packageName };
}

export function prefillTaskApplication(script, target) {
  if (!target || script.targetPlatform === 'harmony' ||
      (script.aiTargetDeviceId && script.aiTargetDeviceId !== target.deviceId)) return script;
  const fields = getTaskRequiredFields(script).filter(field => field.name === 'packageName' && !field.value);
  if (!fields.length) return script;
  const steps = script.steps.slice();
  for (const field of fields) steps[field.index] = { ...steps[field.index], ...field.patch(target.packageName) };
  return { ...script, steps };
}

export function getTaskRequiredFields(script) {
  const fields = [];
  (script.steps || []).forEach((step, index) => {
    const add = (name, label, value, patch, missing = !String(value || '').trim()) => {
      fields.push({ key: `step-${index}-${name}`, index, name, label, value: value || '', patch, missing });
    };
    const harmony = script.targetPlatform === 'harmony';
    if (step.type === 'installApk') {
      add('localPath', harmony ? tr('HAP/HSP 路径') : tr('APK 路径'), step.localPath, localPath => ({ localPath }));
    } else if (step.type === 'imageCompare') {
      add('baselinePath', tr('基准图路径'), step.baselinePath, baselinePath => ({ baselinePath }));
    } else if (step.type === 'launchApp') {
      add('packageName', tr('Bundle 名称'), step.packageName, packageName => ({ packageName }));
    } else if (!harmony && step.type === 'shell') {
      const match = MONKEY_LAUNCH.exec(step.command || '');
      if (match) {
        const value = match[2].trim();
        const missing = !ANDROID_PACKAGE.test(value);
        add('packageName', tr('应用包名'), value === TASK_PACKAGE_PLACEHOLDER ? '' : value, input => ({ command: `${match[1]}${input.replace(/[\r\n;|&<>"']/g, '').trim() || TASK_PACKAGE_PLACEHOLDER}${match[3]}` }), missing);
      }
    }
  });
  return fields;
}

export function getTaskReadiness(script, deviceIds, devices) {
  const issue = getTaskRequiredFields(script).find(field => field.missing);
  if (issue) return { ready: false, issue };
  const missingIp = (script.steps || []).findIndex(step => step.type === 'ipControlQuery' && !rs232Queries.includes(step.ipCommandId));
  if (missingIp >= 0) return {ready:false, issue:{key:`edit-step-${missingIp}`, label:tr('请选择内置的 IP Control 只读查询。')}};
  const missingProtocol = (script.steps || []).findIndex(step => step.type === 'rs232Query' && !hasTaskProtocolSelection(step));
  if (missingProtocol >= 0) return { ready: false, issue: { key: `edit-step-${missingProtocol}`, label: tr('请选择可用于任务的 RS232 指令') } };
  const invalidTable = (script.steps || []).findIndex(step => step.type === 'rs232Query' && !validReadbackDraft(step));
  if (invalidTable >= 0) return { ready: false, issue: { key: `edit-step-${invalidTable}`, label: tr('读回参数表无效，请核对每行的动作、只读查询和期望值。') } };
  const invalidSwipe = (script.steps || []).findIndex(step => {
    if (step.type !== 'swipe') return false;
    const stored = step.points || step.curvePoints || step.pathPoints;
    const hasPath = typeof stored === 'string' ? Boolean(stored.trim()) : Boolean(stored?.length);
    if (hasPath) return decodeRecordedSwipePath(stored).length < 2;
    return [step.x, step.y, step.endX, step.endY].some(value => value === '' || value == null || !Number.isFinite(Number(value)));
  });
  if (invalidSwipe >= 0) return { ready: false, issue: { key: `edit-step-${invalidSwipe}`, label: tr('请填写滑动坐标或修正曲线路径。') } };
  try {
    prepareSavedTaskRun({ script, deviceIds, devices });
  } catch (failure) {
    const key = failure.message === tr('请先添加测试步骤。') ? 'steps' : 'targets';
    return { ready: false, issue: { key, label: failure.message } };
  }
  return { ready: true, issue: null };
}

function hasTaskProtocolSelection(step) {
  const id = step.rs232CommandId;
  if (!Object.hasOwn(step, 'rs232Command')) return rs232Queries.includes(id);
  const command = step.rs232Command;
  if (!command || command.id !== id || typeof command.hex !== 'string') return false;
  const single = Object.hasOwn(singleCatalog, id) ? singleCatalog[id] : null;
  if (single?.kind === 'receive') return command.hex === '';
  return Boolean(command.hex.trim() && (['read', 'write'].includes(rs232Policy[id]) ||
    (single && (single.kind !== 'review' || command.reviewed === true)) ||
    (/^custom-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) && command.replyCheck)));
}
