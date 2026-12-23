import test from 'node:test';
import assert from 'node:assert/strict';
import {orderProviders,updateProviderOrder} from '../src/components/ai-tools/aiProviderOrder.js';
import {quotaDisplay} from '../src/components/ai-tools/aiQuotaPolling.js';

test('only current measured quotas trigger a remaining balance alert',()=>{
  assert.equal(quotaDisplay({used:85,total:100}).remaining,15);
  assert.equal(quotaDisplay({used:85,total:100}).low,true);
  assert.equal(quotaDisplay({remaining:0},true).low,false);
  assert.equal(quotaDisplay({remaining:2,total:10}).low,false);
  assert.equal(quotaDisplay({used:15}).remaining,null);
  assert.equal(quotaDisplay({used:15}).low,false);
  assert.equal(quotaDisplay({remaining:0}).low,true);
});

test('current app and tool stay on top, favorites can be reordered without mutating provider data',()=>{
  const rows = ['a','b','c','d','e'].map(id=>({id}));
  let order={ids:[],favorites:[]};
  const view=()=>orderProviders(rows,order,'d','b');
  order=updateProviderOrder(view(),order,'c','pin');
  order=updateProviderOrder(view(),order,'e','pin');
  assert.deepEqual(view().map(r=>r.id),['d','b','c','e','a']);
  order=updateProviderOrder(view(),order,'e',-1);
  assert.deepEqual(view().map(r=>r.id),['d','b','e','c','a']);
  assert.equal(updateProviderOrder(view(),order,'a',-1),order);
  order=updateProviderOrder(view(),order,'e','pin');
  assert.deepEqual(view().map(r=>r.id),['d','b','c','e','a']);
  assert.deepEqual(rows.map(r=>r.id),['a','b','c','d','e']);
});
