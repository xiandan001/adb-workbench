import {tr} from './i18n.js';
import {insertSteps} from './taskVisualFlow.js';
import {taskPlatformForDevice} from './taskPlatform.js';

// Never parse instructions, coordinates or commands out of log text or an AI answer.
export function buildRetest(scope,createScript,createStep) {
  const platform=taskPlatformForDevice(scope.deviceId);
  const script=createScript(platform);
  const pkg=scope.packageName;
  const steps=[];
  if (/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(pkg)) {
    const launch=platform==='harmony'?{...createStep('launchApp',platform),packageName:pkg}
      :{...createStep('shell'),command:'monkey -p '+pkg+' 1'};
    steps.push({...launch,label:tr('启动应用'),critical:true});
  }
  steps.push({...createStep('delay',platform),label:tr('等待复现场景'),durationMs:3000},
    {...createStep('screenshot',platform),label:tr('保存现场截图')});
  return {...script,steps,mode:'stress',continueOnError:false,
    name:[tr('日志复测'),pkg,scope.question||scope.sourceLabel].filter(Boolean).join(' · ').slice(0,80),
    description:[scope.time,scope.notes,scope.verification,tr('每轮检查崩溃、ANR 并采集性能快照。')].filter(Boolean).join('\n').slice(0,500),
    loop:{...script.loop,count:1,continueOnError:false},
    acceptance:{...script.acceptance,failOnCrash:true,failOnAnr:true},
    report:{...script.report,includePerformance:true,includeAiSummary:false}};
}

const reusable = new Set(['tap','longPress','swipe','keyevent','input','delay','waitText','assertText',
  'waitLog','rs232Query','ipControlQuery','perfSnapshot']);
export function eligibleScenario(draft,script){
  return !!script?.id && script.id!==draft.id && !script.aiTargetDeviceId &&
    (draft.targetPlatform||'android')===(script.targetPlatform||'android') &&
    Array.isArray(script.steps) && script.steps.length>0 && script.steps.length<=200 &&
    script.steps.every(step=>!!step.id&&!step.flow&&reusable.has(step.type));
}

export function insertScenario(draft,script){
  if (!eligibleScenario(draft,script)) return draft.steps;
  const index=draft.steps.findIndex(step=>step.type==='delay');
  return insertSteps(draft.steps,index<0?draft.steps.length-1:index-1,script.steps);
}
