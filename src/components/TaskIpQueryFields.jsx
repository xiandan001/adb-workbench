import { useState } from 'react';
import { tr, useLocale } from '../shared/i18n';
import { listProtocolCommands } from '../shared/rs232Protocol.js';
import ids from '../../electron/lib/task-rs232-queries.json' with { type: 'json' };
import SelectMenu from './SelectMenu';

const approved = listProtocolCommands().filter(command => ids.includes(command.id));
export default function TaskIpQueryFields({ step, onChange, isDark, theme }) {
  const locale = useLocale();
  const [search, setSearch] = useState('');
  const options = approved.map(c => ({value:c.id,label:`${c.labels?.[locale] || c.name} · ${c.id}`,template:c.template}));
  const q = search.trim().toLocaleLowerCase();
  const visible = options.filter(c => c.value === step.ipCommandId || (c.label+' '+c.template).toLocaleLowerCase().includes(q));
  return <div className="space-y-2"><input type="search" value={search} onChange={e => setSearch(e.target.value)}
    aria-label={tr('搜索名称、命令码或 HEX')} placeholder={tr('搜索名称、命令码或 HEX')} className={`w-full rounded-lg border px-3 py-2 text-sm ${theme.input}`} />
    <SelectMenu value={step.ipCommandId || ''} options={visible} isDark={isDark} ariaLabel={tr('IP Control 只读查询')}
      placeholder={tr('请选择内置的 IP Control 只读查询。')} onChange={ipCommandId => onChange({ipCommandId})} className="w-full" />
    <p className={`text-xs ${theme.textMuted}`}>{tr('仅使用已连接的 IP Control 对端，不自动连接或重发。')}</p></div>;
}
