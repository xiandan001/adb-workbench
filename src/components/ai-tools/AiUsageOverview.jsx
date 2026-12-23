import {useMemo, useState} from 'react';
import {ChevronLeft, ChevronRight, Settings2} from 'lucide-react';
import {tr,useLocale} from '../../shared/i18n.js';
import {quotaValue} from './aiToolsModel.js';
import AiToolsDialog from './AiToolsDialog.jsx';
import {priceId,priceFields,estimate,usageView,usageDays,loadPrices,validPrice,savePrices} from './aiSessionUsage.js';

const fieldNames=()=>({input:tr('输入'),output:tr('输出'),cached:tr('缓存读取'),cacheWrite:tr('缓存写入')});
function PriceDialog({row, prices, onSave, onClose, theme}) {
  useLocale();
  const labels=fieldNames();
  const [draft,edit]=useState(()=>({...prices[priceId(row)]}));
  const [error,setError]=useState('');
  const next=Object.fromEntries(priceFields.filter(key=>draft[key]!=null&&draft[key]!=='').map(key=>[key,Number(draft[key])]));
  const ready=Object.values(next).every(validPrice);
  const cost=estimate(row,{[priceId(row)]:next});
  function save(e){
    e.preventDefault();if(!ready)return;
    const updated={...prices};
    if(Object.keys(next).length)updated[priceId(row)]=next;
    else delete updated[priceId(row)];
    try {savePrices(updated);onSave(updated);onClose();}
    catch {setError(tr('未能保存本机单价'));}
  }
  return <AiToolsDialog theme={theme} title={tr('设置单价')} onClose={onClose}>
    <form onSubmit={save} className="space-y-4 text-sm">
      <strong className="break-words">{row.toolId} · {row.model}</strong>
      <p className={theme.textMuted}>{tr('美元 / 百万 Token，仅保存在本机。留空表示未知，免费请输入 0。')}</p>
      <div className="grid grid-cols-2 gap-3">
        {priceFields.map(key=><label key={key} className="min-w-0">{labels[key]}
          <input type="number" className="wb-field mt-1 w-full" value={draft[key]??''} min="0" max="1000000000" step="any"
            placeholder="—" onChange={e=>edit({...draft,[key]:e.target.value})}/>
        </label>)}
      </div>
      <p className={'text-xs '+theme.textMuted}>{tr('按已记录的用量估算，不含套餐、折扣和税费。Codex、Gemini 的输入先扣除已知缓存读取量。')}</p>
      {error&&<p role="alert">{error}</p>}
      <div className="wb-actions">
        <span className="mr-auto">{tr('估算费用')} · {cost==null?'—':'$'+quotaValue(cost)}</span>
        <button type="button" className="wb-btn" onClick={onClose}>{tr('取消')}</button>
        <button type="submit" disabled={!ready} className="wb-btn wb-primary">{tr('保存')}</button>
      </div>
    </form>
  </AiToolsDialog>;
}

export default function AiUsageOverview({ listing, toolName, theme }) {
  const locale=useLocale();
  const [prices,setPrices]=useState(loadPrices);
  const [editing,setEditing]=useState(null);
  const [limit,setLimit]=useState(7);
  const [page,setPage]=useState(0);
  const [dayPage,setDayPage]=useState(0);
  const [inspected,inspect]=useState('');
  const usage=listing.usage;
  const view=useMemo(()=>usageView(usage||{},prices),[usage,prices]);
  const {models,trend,shares,unpriced,total,amount}=view;
  const labels=fieldNames();
  const cursor=Math.min(page,Math.max(0,Math.ceil(models.length/25)-1));
  const {days,last}=useMemo(()=>usageDays(trend,limit,dayPage),[trend,limit,dayPage]);
  const peak=Math.max(1,...days.map(row=>row.total));
  const shown=days.find(row=>row.date===inspected)||days.at(-1);
  const fmt=new Intl.NumberFormat(locale,{style:'currency',currency:'USD',maximumFractionDigits:6});
  if(!listing.scannedAt || !models.length)return <div className="as-empty as-usage-section">
    {listing.scannedAt?tr('未从当前扫描文件中获得可确认的 Token 数据'):tr('点击扫描后显示会话列表')}
  </div>;
  return <div className="as-usage">
    <section className="as-usage-section as-usage-totals">
      <div><span>{tr('输入 + 输出')}</span><strong>{quotaValue(total)}</strong></div>
      <div><span>{tr('有用量记录的会话')}</span><strong>{quotaValue(usage.sessionsWithUsage)}</strong></div>
      <div><span>{unpriced?tr('已设价部分估算'):tr('估算费用')}</span><strong>{unpriced===models.length?'—':fmt.format(amount)}</strong></div>
    </section>
    <p>{usage.note || tr('本地文件中的 Token，不代表服务商余额、套餐额度或最终账单。')}
      {unpriced>0&&<span className="as-warning"> {tr('{0} 项缺少单价或用量，未计费。',{0:unpriced})}</span>}
      {(usage.incomplete||listing.incomplete)&&<span className="as-warning">{tr(' · 已达到扫描边界，结果不完整')}</span>}
    </p>
    <div className="as-usage-plots">
      <section className="as-usage-section">
        <header><strong>{tr('每日用量')}</strong>
          {[7,30].map(n=><button key={n} type="button" className="wb-btn wb-compact" aria-pressed={limit===n}
            onClick={()=>{setLimit(n);setDayPage(0);}}>{tr('{0} 天',{0:n})}</button>)}
          {last>0&&<>
            <button type="button" className="wb-icon-btn wb-compact" disabled={dayPage>=last} aria-label={tr('更早')}
              onClick={()=>setDayPage(Math.min(last,dayPage+1))}><ChevronLeft/></button>
            <button type="button" className="wb-icon-btn wb-compact" disabled={dayPage<=0} aria-label={tr('更新')}
              onClick={()=>setDayPage(Math.max(0,Math.min(last,dayPage)-1))}><ChevronRight/></button>
          </>}
        </header>
        {days.length?<><div className="as-bars">
          {days.map(row=><button type="button" key={row.date} title={row.date+' · '+quotaValue(row.total)}
            aria-label={row.date+' · '+quotaValue(row.total)} aria-pressed={shown===row}
            onMouseEnter={()=>inspect(row.date)} onFocus={()=>inspect(row.date)} onClick={()=>inspect(row.date)}>
            {row.total>0&&<i style={{height:(row.total/peak*100)+'%'}}/>}
          </button>)}
        </div>
        <div className="as-day-axis"><span>{days[0].date}</span><span>{days.at(-1).date}</span></div>
        <p>{shown.date} · {tr('输入 + 输出')} {quotaValue(shown.total)}</p></>:<p>{tr('没有带日期的用量记录')}</p>}
        {usage.undated>0&&<small>{tr('{0} 项缺少日期，未纳入趋势。',{0:usage.undated})}</small>}
      </section>
      <section className="as-usage-section">
        <header><strong>{tr('模型占比')}</strong><span>{tr('输入 + 输出')}</span></header>
        <div className="as-share-list">{shares.map(row=><div key={row.model} className="as-share">
          <div><span title={row.model}>{row.model}</span>
            <b>{total>0&&row.total!=null?(100*row.total/total).toFixed(1)+'%':'—'}</b></div>
          <div className="wb-meter"><i style={{width:(total?100*row.total/total:0)+'%'}}/></div>
        </div>)}</div>
      </section>
    </div>
    <section className="as-usage-section">
      <header><strong>{tr('工具 / 模型')}</strong><span>{tr('美元 / 百万 Token')}</span></header>
      <div className="as-rate-table"><table>
        <thead><tr>{[tr('工具 / 模型'),...Object.values(labels),tr('估算费用'),tr('单价')].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{models.slice(cursor*25,cursor*25+25).map(row=><tr key={priceId(row)}>
          <th>{toolName(row.toolId)} · {row.model}</th>
          {priceFields.map(key=><td key={key}>{quotaValue(row[key])}</td>)}
          <td>{row.cost==null?'—':fmt.format(row.cost)}</td>
          <td><button type="button" className="wb-btn wb-compact" onClick={()=>setEditing(row)}><Settings2/>{tr('设置单价')}</button></td>
        </tr>)}</tbody>
      </table></div>
      {models.length>25&&<div className="as-pagination">
        <button className="wb-icon-btn wb-compact" type="button" aria-label={tr('上一页 AI 本机用量')} disabled={!cursor} onClick={()=>setPage(cursor-1)}><ChevronLeft/></button>
        <span>{cursor+1} / {Math.ceil(models.length/25)}</span>
        <button className="wb-icon-btn wb-compact" type="button" aria-label={tr('下一页 AI 本机用量')} disabled={(cursor+1)*25>=models.length} onClick={()=>setPage(cursor+1)}><ChevronRight/></button>
      </div>}
    </section>
    {editing&&<PriceDialog row={editing} prices={prices} onSave={setPrices} onClose={()=>setEditing(null)} theme={theme}/>}
  </div>;
}
