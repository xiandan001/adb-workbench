import { useState } from 'react';
import { tr, formatNumber, useLocale } from '../shared/i18n.js';
import { tokenPrice, quote, readRates, saveRates, validRates } from '../shared/aiCost.js';

export function AiRateEstimate({estimate}) {
  useLocale();
  const id=estimate.costKey;
  const [rates,setRates]=useState(()=>readRates(id)||{currency:'CNY',input:'',output:''});
  const [failed,setFailed]=useState(false);
  const amount=quote(rates,estimate);
  const apply=next=>{
    setRates(next);
    setFailed(!saveRates(id,next));
  };
  return <details className="w-full">
    <summary className="cursor-pointer">
      {amount?tr('预计费用 {0} 至 {1}',{0:amount.low,1:amount.high}):tr('按模型单价估算费用')}
    </summary>
    <div className="mt-2 space-y-2">
      <p>{tr('按每百万 tokens 的单价估算，仅保存在本机，按供应商与模型区分。')}</p>
      <div className="flex flex-wrap items-center gap-2">
        {['CNY','USD'].map(currency=><button key={currency} type="button" aria-pressed={currency===rates.currency}
          className="rounded-lg border border-current/20 px-2 py-1 aria-pressed:bg-emerald-600/20"
          onClick={()=>apply({...rates,currency})}>{currency}</button>)}
        {['input','output'].map(field=><label className="flex items-center gap-1" key={field}>
          {field==='input'?tr('输入单价'):tr('输出单价')}
          <input inputMode="decimal" maxLength={14} value={rates[field]} placeholder="0.00"
            className="w-28 rounded-md border border-current/20 bg-transparent px-2 py-1"
            onChange={event=>apply({...rates,[field]:event.target.value.trim()})}/>
        </label>)}
      </div>
      {failed&&<p role="status">{tr('费率未能保存到本机。')}</p>}
      {rates.input&&rates.output&&!validRates(rates)&&<p>{tr('请输入非负单价，最多 6 位小数。')}</p>}
      <p className="opacity-80">{tr('预计汇总 {0} 次，按输出最多 {1} tokens 估算。实际请求数、缓存折扣和账单可能不同。',{0:estimate.summaries,1:formatNumber(estimate.outputLimit)})}</p>
    </div>
  </details>;
}

export function AiCostReceipt({report,cached}) {
  useLocale();
  const rates=readRates(report.costKey);
  if(cached)return <p className="mt-1 text-xs opacity-75">{tr('本次复用已验证回答，没有新增请求。')}</p>;
  if(!rates||!report.usage)return null;
  const amount=tokenPrice(rates,report.usage.inputTokens,report.usage.outputTokens);
  return amount?<p className="mt-1 text-xs opacity-75">{tr('按服务端返回的用量与当前单价估算：{0}，不含折扣。',{0:amount})}</p>:null;
}
