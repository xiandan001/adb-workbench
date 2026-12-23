const key = 'ai.session.usage.prices.v1';
export const priceFields = ['input','output','cached','cacheWrite'];
export const priceId = row => JSON.stringify([row.toolId,row.model]);
export function loadPrices(){
  try {
    const stored=JSON.parse(localStorage.getItem(key));
    if(stored && typeof stored==='object'&&!Array.isArray(stored))return stored;
  } catch { /* No saved rates. */ }
  return {};
}
export function savePrices(prices){localStorage.setItem(key, JSON.stringify(prices));}
export const validPrice=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1e9;
export function tokenCount(row){
  const known=[row.input,row.output].filter(Number.isSafeInteger);
  return known.length?known.reduce((sum,n)=>sum+n,0):null;
}
export function estimate(row,prices){
  if(!Number.isSafeInteger(row.input)||!Number.isSafeInteger(row.output))return null;
  const rates=prices[priceId(row)];
  if(!rates)return null;
  let cost=0;
  for(const field of priceFields){
    let tokens=row[field];
    if(field==='input'&&['codex','gemini'].includes(row.toolId))tokens-=row.cached || 0;
    if(!tokens)continue;
    if(!validPrice(rates[field])||tokens<0)return null;
    cost+=tokens*rates[field]/1e6;
  }
  return cost;
}
export function usageView(usage,prices){
  const models=(usage.models||[]).map(row=>({...row,total:tokenCount(row),cost:estimate(row,prices)}))
    .sort((a,b)=>(b.total||0)-(a.total||0));
  const days=new Map();
  for(const row of usage.daily||[]){
    const tokens=tokenCount(row);
    if(tokens!==null)days.set(row.date,(days.get(row.date)||0)+tokens);
  }
  const trend=Array.from(days,([date,total])=>({date,total})).sort((a,b)=>a.date.localeCompare(b.date));
  const modelTotals = new Map();
  for (const row of models) {
    if (row.total !== null) modelTotals.set(row.model, (modelTotals.get(row.model) || 0) + row.total);
  }
  const shares = Array.from(modelTotals, ([model,total]) => ({model,total})).sort((a,b)=>b.total-a.total);
  return {models,trend,shares,unpriced:models.filter(model=>model.cost===null).length,
    total:shares.length ? shares.reduce((sum,row)=>sum+row.total,0) : null,
    amount:models.reduce((sum,row)=>sum+(row.cost||0),0)};
}

// Group by local date keys, then step through calendar days without DST drift.
// Empty days are gaps, not evidence of zero usage. Allocate at most one page.
export function usageDays(trend, size, page) {
  if (!trend.length) return { days: [], last: 0 };
  const first = Date.parse(trend[0].date);
  const latest = Date.parse(trend.at(-1).date);
  if (!Number.isFinite(first) || !Number.isFinite(latest)) return { days: [], last: 0 };
  const day = 86400000;
  const last = Math.floor((latest - first) / (size * day));
  const end = latest - Math.min(page, last) * size * day;
  const start = Math.max(first, end - (size-1) * day);
  const values = new Map(trend.map(item=>[item.date,item]));
  const days = [];
  for (let t=start; t<=end; t+=day) {
    const date = new Date(t).toISOString().slice(0,10);
    days.push(values.get(date) || {date,total:null});
  }
  return { days, last };
}
