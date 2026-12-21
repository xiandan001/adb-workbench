import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Loader2 } from 'lucide-react';
import { anomalyPageSize } from '../../electron/lib/performance-trace-anomaly.mjs';
import { tr, useLocale } from '../shared/i18n.js';

export function TraceAnomalyPages({data,page,onPage,disabled}) {
  const locale=useLocale();
  if(data.loading)return <div className="trace-page-state trace-muted" role="status">
    <Loader2 size={15} className="animate-spin"/>{tr('正在准备异常列表…')}
  </div>;
  if(data.error)return <div className="trace-page-state trace-caution" role="alert">
    {data.error}<button type="button" className="trace-link" onClick={data.retry}>{tr('重试')}</button>
  </div>;
  const {total,start,items}=data;
  if(!total)return <div className="trace-page-state trace-muted">{tr('当前指标没有可显示的异常事件。')}</div>;
  const pages=Math.ceil(total/anomalyPageSize);
  const number=n=>n.toLocaleString(locale);
  const move=n=>{if(n!==page&&n>=1&&n<=pages&&!disabled)onPage(n);};
  return <div className="trace-pages">
    <span className="trace-muted" role="status">{tr('第 {0}–{1} 条，共 {2} 条',{
      0:number(start+1),1:number(start+items.length),2:number(total)
    })}</span>
    {pages>1&&<div>
      <button type="button" data-trace-first disabled={disabled||page<=1} aria-label={tr('第一页')} title={tr('第一页')}
        onClick={()=>move(1)}><ChevronsLeft size={16}/></button>
      <button type="button" data-trace-prev disabled={disabled||page<=1} aria-label={tr('上一页')} title={tr('上一页')}
        onClick={()=>move(page-1)}><ChevronLeft size={16}/></button>
      <input key={page} data-trace-page defaultValue={page} disabled={disabled} inputMode="numeric"
        aria-label={tr('跳至页码')} title={tr('跳至页码')} maxLength={String(pages).length}
        onFocus={e=>e.target.select()} onBlur={e=>{e.target.value=String(page);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==='Escape')e.target.blur();
          if(e.key!=='Enter')return;
          e.preventDefault();
          const value=Number(e.target.value);
          if(Number.isInteger(value)&&value>=1&&value<=pages)move(value);
          else e.target.value=String(page);
        }}/>
      <span className="trace-muted">/ {number(pages)}</span>
      <button type="button" data-trace-next disabled={disabled||page>=pages} aria-label={tr('下一页')} title={tr('下一页')}
        onClick={()=>move(page+1)}><ChevronRight size={16}/></button>
      <button type="button" data-trace-last disabled={disabled||page>=pages} aria-label={tr('最后一页')} title={tr('最后一页')}
        onClick={()=>move(pages)}><ChevronsRight size={16}/></button>
    </div>}
  </div>;
}
