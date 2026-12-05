import { useId, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { formatHex } from '../shared/serialFormat.js';
import { evaluateCustomReply, normalizeCustomReplyRule, rs232ReplyTemplateIdentity } from '../../electron/lib/rs232-custom-reply-rule.mjs';
import SelectMenu from './SelectMenu.jsx';

const defaults = {
  exact: { kind: 'exact', expectedHex: '' },
  payload: { kind: 'payload', minBytes: 1, maxBytes: 1, encoding: 'bytes' },
  range: { kind: 'range', min: 0, max: 255 },
};
const numberValue = value => value === '' ? '' : Number(value);
const opcodeValue = value => /^[0-9a-f]{2}$/i.test(value) ? Number.parseInt(value, 16) : value.toUpperCase();

export default function Rs232ReplyRuleEditor({ template, rule, onChange, replySamples = [], theme, isDark, disabled = false, taskMode = false }) {
  const locale = useLocale(), title = useId(), sampleSelect = useId();
  const [sample, setSample] = useState(''), [selected, setSelected] = useState(''), [trial, setTrial] = useState(null);
  const identity = rs232ReplyTemplateIdentity(template);
  const tcl = identity?.protocol === 'tcl';
  const normalized = rule && identity ? normalizeCustomReplyRule(rule, identity) : null;
  const enabled = Boolean(rule);
  const validTrial = trial && trial.template === template && trial.rule === rule;
  if (trial && !validTrial) setTrial(null);
  const result = validTrial ? trial.result : null;
  const field = `block w-full min-w-0 rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500 ${theme.input}`;
  const change = (key, value) => { setTrial(null); onChange({ ...rule, [key]: value }); };
  const pickRule = next => {
    setTrial(null);
    onChange(next ? { ...defaults[next], ...(tcl && next !== 'exact' && Number.isInteger(rule?.responseOpcode) ? { responseOpcode: rule.responseOpcode } : {}) } : undefined);
  };
  const setSampleText = value => { setSample(value); setSelected(''); setTrial(null); };
  const samples = replySamples.slice(0, 20).filter(({ hex }) => typeof hex === 'string' && /^(?:[\da-f]{2})+$/i.test(hex)
    && (tcl ? normalizeCustomReplyRule({ kind: 'exact', expectedHex: hex }, identity) : /^FE/i.test(hex)));
  const sampleOptions = samples.map(({ id, time, hex }) => ({ value: String(id), label: `#${id}${Number.isFinite(time) ? ` · ${new Date(time).toLocaleTimeString(locale)}` : ''} · ${formatHex(hex.slice(0, 24))}${hex.length > 24 ? ' …' : ''}` }));
  const pickSample = id => {
    const selectedSample = samples.find(item => String(item.id) === id);
    if (!selectedSample) return;
    setSampleText(formatHex(selectedSample.hex)); setSelected(id);
  };
  const trySample = () => {
    if (disabled || !normalized || !sample.trim()) return;
    setTrial({ rule, template, result: evaluateCustomReply(normalized, identity, sample) });
  };
  const numeric = (key, label, min, max) => <label className="grid min-w-0 gap-1.5 text-xs font-medium">
    <span>{label}</span><input type="number" inputMode="numeric" step="1" min={min} max={max} disabled={disabled}
      className={`${field} tabular-nums`} value={rule[key]} onChange={event => change(key, numberValue(event.target.value))} />
  </label>;
  const verdict = result?.status;
  const badge = verdict === 'pass' ? 'bg-emerald-700 text-white' : verdict === 'fail' ? 'bg-red-700 text-white' : `border border-current/20 ${theme.textMuted}`;
  const payloadMaximum = tcl ? 248 : 247;
  const finalOpcode = Number.isInteger(rule?.responseOpcode) ? rule.responseOpcode.toString(16).toUpperCase().padStart(2, '0') : rule?.responseOpcode ?? '';

  return <section aria-labelledby={title} className={`min-w-0 space-y-3 rounded-xl border border-slate-400/25 p-3 sm:p-4 ${theme.card}`}>
    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2"><ShieldCheck size={16} aria-hidden="true" className="text-emerald-500" />
          <h4 id={title} className="text-sm font-semibold">{tr('回包校验')}</h4>
          <span className={`rounded-full border border-current/15 px-2 py-0.5 text-[11px] ${normalized ? (isDark ? 'text-emerald-300' : 'text-emerald-700') : theme.textMuted}`}>{!enabled ? tr('未配置') : normalized ? tr('已配置') : tr('待完善')}</span>
        </div>
        <p className={`mt-1.5 text-xs leading-5 ${theme.textMuted}`}>{identity ? (taskMode ? tr('规则随任务步骤保存，选入时不会发送。') : tr('规则仅在手动发送后生效。')) : tr('仅支持同组同码的 XBHCMD 自定义命令和标准 TCL 短帧。')}
          {tcl && <> {tr('ACK 只表示已接收，最终回包才参与校验。')}</>}
        </p>
      </div>
      <label className={`inline-flex shrink-0 items-center gap-2 text-xs font-medium ${theme.textMuted}`}><input type="checkbox" checked={enabled} disabled={disabled || (!identity && !enabled)} className="size-4 accent-emerald-500"
        onChange={event => pickRule(event.target.checked ? 'exact' : '')} />{tr('开启回包校验')}</label>
    </header>

    {enabled && identity && <>
      <div role="group" aria-label={tr('校验类型')} className="flex flex-wrap gap-1 rounded-lg bg-slate-400/10 p-1">
        {[['exact', tr('固定回包')], ['payload', tr('数据长度')], ['range', tr('单字节范围')]].map(([kind, label]) => (
          <button key={kind} type="button" disabled={disabled} aria-pressed={rule.kind === kind} onClick={() => { if (rule.kind !== kind) pickRule(kind); }}
            className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-500 disabled:opacity-50 ${rule.kind === kind ? (isDark ? 'bg-emerald-500/20 text-emerald-200' : 'bg-emerald-100 text-emerald-900') : `${theme.textMuted} hover:bg-slate-400/10`}`}>{label}</button>
        ))}
      </div>
      {rule.kind === 'exact' && <label className="grid min-w-0 gap-1.5 text-xs font-medium"><span>{tr('预期回包')}</span>
        <textarea value={rule.expectedHex} onChange={event => change('expectedHex', event.target.value)} disabled={disabled} rows={2} maxLength={1024} spellCheck={false} className={`${field} resize-y font-mono`} />
        <span className={`font-normal leading-5 ${theme.textMuted}`}>{tcl ? tr('请填写 CRC 正确的完整 AB 最终回包，不能使用 ACK。') : tr('请填写同组同码的完整回包，不能使用发送帧。')}</span>
      </label>}
      {tcl && rule.kind !== 'exact' && <label className="grid min-w-0 gap-1.5 text-xs font-medium"><span>{tr('最终回包指令码')}</span>
        <input value={finalOpcode} onChange={event => change('responseOpcode', opcodeValue(event.target.value))} disabled={disabled} maxLength={2}
          placeholder="7B" autoCapitalize="characters" spellCheck={false} className={`${field} max-w-36 font-mono`} />
        <span className={`font-normal leading-5 ${theme.textMuted}`}>{tr('填写两位 HEX，例如 7B；不能使用 ACK 或通用完成指令码。')}</span>
      </label>}
      {rule.kind === 'payload' && <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">{numeric('minBytes', tr('最小字节数'), 1, payloadMaximum)}{numeric('maxBytes', tr('最大字节数'), 1, payloadMaximum)}</div>
        <label className={`inline-flex items-center gap-2 text-xs ${theme.textMuted}`}><input type="checkbox" checked={rule.encoding === 'ascii'} disabled={disabled} className="accent-emerald-500"
          onChange={event => change('encoding', event.target.checked ? 'ascii' : 'bytes')} />{tr('可打印 ASCII')}</label>
      </div>}
      {rule.kind === 'range' && <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">{numeric('min', tr('最小值'), 0, 255)}{numeric('max', tr('最大值'), 0, 255)}</div>
        <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('仅校验一个数据字节，填写 0–255 的十进制整数。')}</p>
      </div>}

      <div className="space-y-2.5 rounded-lg border border-slate-400/20 bg-slate-400/5 p-3">
        <div><h5 className="text-xs font-semibold">{tr('本地试判')}</h5><p className={`mt-1 text-[11px] ${theme.textMuted}`}>{tr('不连接、不发送，样例不会保存。')}</p></div>
        {sampleOptions.length > 0 && <div className="space-y-1.5">
          <label htmlFor={sampleSelect} className="text-xs font-medium">{tr('最近 RX')}</label>
          <SelectMenu id={sampleSelect} ariaLabel={tr('最近 RX')} options={sampleOptions} value={selected} placeholder={tr('选择回包样例')} isDark={isDark} compact disabled={disabled} onChange={pickSample} />
        </div>}
        <label className="grid min-w-0 gap-1.5 text-xs font-medium"><span>{tr('样例回包')}</span>
          <textarea value={sample} onChange={event => setSampleText(event.target.value)} placeholder={tr('粘贴完整回包 HEX')} disabled={disabled} rows={2} maxLength={1024} spellCheck={false} className={`${field} resize-y font-mono`} />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" disabled={disabled || !normalized || !sample.trim()} onClick={trySample} className={`rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-40 ${theme.button.secondary}`}>{tr('试判')}</button>
          {result && <div role="status" data-reply-trial-status={verdict} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
            <span className={`rounded px-1.5 py-0.5 font-semibold ${badge}`}>{verdict === 'pass' ? 'PASS' : verdict === 'fail' ? 'FAIL' : tr('无法判定')}</span>
            <span className={theme.textMuted}>{verdict === 'pass' ? tr('样例符合当前规则。') : verdict === 'fail' ? tr('样例不符合当前规则。')
              : tcl ? tr('不是匹配的 TCL 最终回包；ACK 和通用完成回执不参与校验。') : tr('不是同组同码的完整回包，或可能是发送回显。')}</span>
          </div>}
        </div>
      </div>
    </>}
  </section>;
}
