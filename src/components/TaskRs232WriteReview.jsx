import { AlertTriangle } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { formatHex } from '../shared/serialFormat.js';

// Describe only validated fixed-size byte fields. For other/modified layouts keep the exact HEX visible.
function writeParameters(hex, definition) {
  if (!definition?.parameters?.length || !/^(?:[\da-f]{2})+$/i.test(hex)) return '';
  const bytes = hex.toUpperCase().match(/../g), tokens = definition.template.toUpperCase().split(/\s+/);
  if (bytes.length !== tokens.length) return '';
  const values = [];
  for (const [i, token] of tokens.entries()) {
    if (token === bytes[i]) continue;
    const param = definition.parameters.find(entry => token === `{${entry.key.toUpperCase()}}` && entry.type === 'byte');
    const value = parseInt(bytes[i], 16);
    if (!param || value < param.min || value > param.max) return '';
    values.push(String(value));
  }
  return values.join(' / ');
}

export default function TaskRs232WriteReview({ commands, confirmed, onChange, disabled, theme, commandName, definitions }) {
  useLocale();
  if (!commands.length) return null;
  return <fieldset disabled={disabled} className={`space-y-2 rounded-xl border border-amber-500/40 p-3 ${theme.input}`}>
    <legend className="inline-flex items-center gap-1.5 px-1 text-sm font-semibold"><AlertTriangle aria-hidden="true" size={15} className="text-amber-500" />{tr('逐条确认 RS232 写入指令')}</legend>
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('这些指令可能改变设备状态。请核对本次串口、实际发送字节、最多发送次数或运行时长。确认只对本次运行有效。')}</p>
    {commands.some(command => command.singleOnly) && <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('仅限单次的指令还会逐条弹窗确认；取消任一条都不会启动任务。')}</p>}
    <div className="divide-y divide-current/10">
      {commands.map(command => {
        const values = command.caseNumber && writeParameters(command.hex, definitions?.get(command.commandId));
        const title = command.caseNumber ? tr('第 {0} 行：{1} → {2} = {3}', { 0: command.caseNumber,
          1: [commandName(command), values].filter(Boolean).join(' '), 2: commandName({ commandId: command.readbackId }), 3: `${command.expected} (${command.format})` }) : commandName(command);
        const bytes = <code className={`block max-h-24 overflow-auto break-all ${theme.textMuted}`}>{formatHex(command.hex)}</code>;
        return <div key={command.stepId} className="py-2 text-xs"><label className="flex cursor-pointer items-start gap-2">
        <input type="checkbox" aria-label={tr('确认第 {0} 步写入：{1}', { 0: command.stepIndex + 1, 1: title })} className="mt-0.5 accent-amber-600"
          checked={confirmed.includes(command.stepId)} onChange={event => onChange(command.stepId, event.target.checked)} />
        <span className="min-w-0 flex-1 break-words"><strong>{!command.caseNumber && `${command.stepIndex + 1}. `}{title}</strong> · {command.attempts === null
          ? tr('按本次压测时长发送') : tr('本次最多发送 {0} 次', { 0: command.attempts })}</span>
        </label>{values ? <details className="ml-5 mt-1"><summary className="cursor-pointer">{tr('查看实际发送字节')}</summary>{bytes}</details> : <div className="ml-5 mt-1">{bytes}</div>}</div>;
      })}
    </div>
  </fieldset>;
}
