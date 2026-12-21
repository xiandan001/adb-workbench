import test from 'node:test';
import assert from 'node:assert/strict';
import { readRates, saveRates, tokenPrice, validRates, quote } from '../src/shared/aiCost.js';
import { analysisEstimate } from '../electron/lib/ai-analysis-scope.cjs';

const rates={currency:'USD',input:'0.15',output:'0.6'};
test('records model-specific rates without guessing prices and prices reported usage in exact micros',()=>{
  const map=new Map();
  const store={setItem:(id,row)=>map.set(id,row),getItem:id=>map.get(id),removeItem:id=>map.delete(id)};
  const id='a'.repeat(64);
  assert.equal(saveRates(id,rates,store),true);
  assert.deepEqual(readRates(id,store),rates);
  assert.equal(readRates('b'.repeat(64),store),null);
  assert.equal(readRates('__proto__',store),null);
  assert.equal(tokenPrice(rates,1200000,1000),'USD 0.180600');
  assert.equal(tokenPrice(rates,0,0),'USD 0.000000');
  assert.equal(tokenPrice(rates,NaN,2),null);
  assert.equal(validRates({...rates,input:'-0.4'}),false);
  assert.equal(validRates({...rates,output:'1e12'}),false);
  saveRates(id,{...rates,input:''},store);
  assert.equal(readRates(id,store),null);
});
test('full estimate includes reductions and subtracts completed maps and completed intermediate merges',()=>{
  const estimate=analysisEstimate({scope:'full'},73,730000,{replay:41,reusedMaps:40});
  assert.equal(estimate.calls,33);
  assert.equal(estimate.summaries,3);
  assert.equal(estimate.outputLimit,108000);
  assert.equal(estimate.min,66000);
  const q=quote(rates,estimate);
  assert.equal(q.low,'USD 0.009900');
  assert.equal(q.high,tokenPrice(rates,estimate.max+estimate.summaryInput,estimate.outputLimit));
  assert.equal(quote(null,estimate),null);
});
