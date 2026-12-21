const RATE=/^(?:0|[1-9]\d{0,6})(?:\.\d{1,6})?$/;
const MILLION=1000000n;
const key=id=>/^[a-f0-9]{64}$/.test(id||'')?'ai-rates-v1:'+id:null;
export function validRates(value) {
  return !!value&&['USD','CNY'].includes(value.currency)&&['input','output'].every(k=>
    typeof value[k]==='string'&&RATE.test(value[k]));
}
export function readRates(id,store) {
  if (!key(id))return null;
  try {
    const row=JSON.parse((store||window.localStorage).getItem(key(id)));
    if(validRates(row))return row;
  }catch{/* Private mode or no previous rates. */}
  return null;
}
export function saveRates(id,rates,store) {
  if(!key(id))return false;
  try{
    const storage=store||window.localStorage;
    if(validRates(rates))storage.setItem(key(id),JSON.stringify(rates));
    else storage.removeItem(key(id));
    return true;
  }catch{return false;}
}
function micros(rate) {
  const [whole,fraction='']=rate.split('.');
  return BigInt(whole)*MILLION+BigInt(fraction.padEnd(6,'0'));
}
// Rates are per million tokens. Use integer micros until the last rounding
// step, so very large inputs and sub-cent charges add up consistently.
export function tokenPrice(rates,input,output) {
  if(!validRates(rates)||![input,output].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
  const value=(micros(rates.input)*BigInt(input)+micros(rates.output)*BigInt(output)+MILLION/2n)/MILLION;
  return rates.currency+' '+(value/MILLION)+'.'+String(value%MILLION).padStart(6,'0');
}
export function quote(rates,estimate) {
  if(!validRates(rates))return null;
  const low=tokenPrice(rates,estimate.min,0);
  const high=tokenPrice(rates,estimate.max+estimate.summaryInput,estimate.outputLimit);
  return low&&high?{low,high}:null;
}
