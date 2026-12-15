import { tr, useLocale } from '../shared/i18n';

function ruleText(rule) {
  if (!rule || typeof rule !== 'object') return '';
  return ['kind', 'encoding', 'expectedHex', 'expectedPattern', 'min', 'max', 'minBytes', 'maxBytes', 'responseOpcode'].flatMap(key =>
    ['string', 'number'].includes(typeof rule[key]) ? [`${key}: ${rule[key]}`] : []).join(' · ');
}

export default function TaskAgentEvidence({ context }) {
  useLocale();
  const data = [
    [tr('已存判定'), context.status], ...(context.caseStatus || context.caseIndex != null ? [[tr('参数行读回验收'), context.caseStatus]] : []), [tr('证据引用'), context.evidenceRef],
    [tr('校验规则快照'), ruleText(context.rule)], [tr('期望值'), context.expected], [tr('实际值'), context.actual],
    [tr('计划指令（HEX）'), context.requestedHex], ['TX', context.tx], ['ACK', context.ack], [tr('完成控制帧'), context.completion],
    [tr('最终回包（RX）'), context.rx], [tr('观测到的其他 RX'), context.observedRx],
  ];
  return <section aria-label={tr('本机证据')} className="space-y-2 rounded-lg border border-current/15 bg-slate-500/5 p-3">
    <h5 className="break-words text-sm font-semibold">{tr('本机证据')} · {context.title || context.commandId || tr('未记录')}</h5>
    <p className="break-words text-xs opacity-75">{[Number.isInteger(context.targetIndex) && tr('目标 {0}', { 0: context.targetIndex + 1 }),
      context.medium, context.protocol, context.commandId, context.stepId, context.role, Number.isInteger(context.round) && tr('第 {0} 轮', { 0: context.round }),
      Number.isInteger(context.caseIndex) && tr('参数行 {0}', { 0: context.caseIndex })].filter(Boolean).join(' · ')}</p>
    <dl className="grid gap-1.5 text-xs">{data.map(([key, value]) => <div key={key} className="grid grid-cols-[minmax(6rem,auto)_1fr] items-baseline gap-2">
      <dt className="opacity-70">{key}</dt><dd className="min-w-0 select-text whitespace-pre-wrap break-all font-mono">{value == null || value === '' ? tr('未记录') : String(value)}</dd>
    </div>)}</dl>
    {!context.rx && (context.ack || context.completion) && <p className="text-xs text-amber-600">{context.completion
      ? tr('已留存控制回执，未留存最终数据回包。') : tr('仅留存 ACK，未留存最终回包。')}</p>}
    {context.ruleVersion && <p className="text-xs">{tr('规则版本：{0}', { 0: context.ruleVersion })}</p>}
    {Number.isInteger(context.mismatchIndex) && <p className="text-xs">{tr('不匹配的字节偏移：{0}', { 0: context.mismatchIndex })}</p>}
    {context.missing?.length > 0 && <p className="text-xs text-amber-600">{tr('缺少留存字段：{0}', { 0: context.missing.join('、') })}</p>}
    {context.truncated && <p className="text-xs text-amber-600">{tr('内容已截断')}</p>}
  </section>;
}
