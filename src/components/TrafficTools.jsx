import { useMemo } from 'react';
import { Maximize2, Minimize2, Search, Workflow, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu.jsx';
import './TrafficTools.css';

export default function TrafficTools({filter, active, total, isDark, compare, onCompare, onChange, onReset, onCreateFlow, onMaximize, maximized, pending, partial}) {
  useLocale();
  const {criteria,rows,filtered,scanning} = filter;
  const maximize = maximized ? tr('还原收发区') : tr('展开收发区');
  const busy = pending || scanning;
  const hasTx = useMemo(()=>rows.some(row=>row.direction==='TX'),[rows]);
  const submit = onCreateFlow && hasTx;
  const caption = tr('搜索 HEX、文本或命令');
  return <div className="traffic-filter">
    <div className="traffic-search">
      <Search size={14} aria-hidden="true"/>
      <input className="wb-field wb-compact" value={criteria.query} aria-label={caption} placeholder={caption}
        disabled={!active} maxLength={256} onChange={e=>onChange({query:e.target.value})}
        onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing)onReset();}}/>
    </div>
    <div role="group" aria-label={tr('全部方向')} className="traffic-directions">
      {['','RX','TX'].map(v=><button key={v} type="button" aria-pressed={criteria.direction===v} onClick={()=>onChange({direction:v})}>{v||tr('全部')}</button>)}
    </div>
    <SelectMenu className="traffic-status" compact isDark={isDark} ariaLabel={tr('筛选记录')}
      value={criteria.status} onChange={status=>onChange({status})}
      options={[{value:'',label:tr('全部状态')},{value:'error',label:tr('仅异常')},{value:'linked',label:tr('已关联')},
        {value:'pass',label:'PASS'},{value:'fail',label:'FAIL'},{value:'timeout',label:tr('回包超时')}]} />
    {filtered&&<button type="button" aria-label={tr('清除筛选')} title={tr('清除筛选')} onClick={onReset} className="wb-icon-btn wb-compact wb-ghost"><X/></button>}
    {onCompare&&<button type="button" className="wb-btn wb-compact" title={tr('HEX 与 ASCII 对照')} aria-pressed={compare}
      onClick={()=>onCompare(!compare)}>{tr('HEX / ASCII')}</button>}
    {submit&&<button type="button" className="wb-btn wb-compact" disabled={!active||busy}
      onClick={()=>onCreateFlow(rows)}><Workflow/>{tr('转为任务')}</button>}
    {onMaximize&&<button type="button" className="wb-icon-btn wb-compact wb-ghost" aria-label={maximize} title={maximize}
      aria-pressed={maximized} onClick={onMaximize}>{maximized?<Minimize2/>:<Maximize2/>}</button>}
    {(filtered||partial||pending)&&<span className="traffic-count" role="status">
      {busy ? tr('搜索中…') : tr('已保留 {0} 条，匹配 {1} 条',{0:total,1:rows.length})}
      {partial&&' · '+tr('仅读取到部分记录')}
    </span>}
  </div>;
}
