import test from 'node:test';
import assert from 'node:assert/strict';
import { priceId, estimate, usageView, usageDays } from '../src/components/ai-tools/aiSessionUsage.js';
import { sessionDateGroup, sessionContext, sessionHighlight, nextMatch } from '../src/components/ai-tools/aiSessionView.js';

test('group local dates by calendar, keep original message context without mixing real requests',()=>{
  const at = (day,hour) => new Date(2026,11,day,hour).getTime();
  const now = at(22,1);
  assert.deepEqual([22,21,20,16,15].map(day=>sessionDateGroup(at(day,0),now)),['today','yesterday','week','week','older']);
  assert.equal(sessionDateGroup(at(21,23),now),'yesterday');
  assert.equal(sessionDateGroup(undefined,now),'older');
  assert.equal(sessionContext({role:'user',text:'Review AGENTS.md'}),false);
  for (const message of [{role:'system'},{role:'tool'},{role:'user',context:true}]) assert.equal(sessionContext(message),true);
});

test('highlight the exact occurrence on a later message page, including repeat hits and emoji',()=>{
  const page = {offset:50,messageIndex:51,offsetInMessage:6,matchIndex:2,messages:[{text:'API'},{text:'😀Api API result'}]};
  assert.deepEqual(sessionHighlight(page,1,'api'),['😀Api ','API',' result']);
  assert.equal(sessionHighlight(page,0,'api'),null);
  assert.equal(sessionHighlight(page,1,'other'),null);
  assert.equal(nextMatch(0,3,-1),2);
  assert.equal(nextMatch(2,3,1),0);
  assert.equal(nextMatch(-1,3,1),0);
  assert.equal(nextMatch(-1,0,-1),0);
});

test('local prices do not bill cached input twice or invent rates for missing fields',()=>{
  const row={toolId:'codex',model:'engine',input:1e6,output:1e6,cached:5e5};
  const rates={input:2,output:3,cached:1};
  assert.equal(estimate(row,{}),null);
  assert.equal(estimate(row,{[priceId(row)]:{input:2,output:3}}),null);
  assert.equal(estimate(row,{[priceId(row)]:rates}),4.5);
  const other={...row,toolId:'claude'};
  assert.equal(estimate(other,{[priceId(other)]:rates}),5.5);
  const view=usageView({models:[row,other],daily:[{...row,date:'2026-11-03'},{...other,date:'2026-11-03'}]}, {[priceId(row)]:rates});
  assert.equal(view.total,4000000);
  assert.deepEqual(view.trend,[{date:'2026-11-03',total:4000000}]);
  assert.equal(view.unpriced,1);
  assert.equal(view.amount,4.5);
});

test('daily pages preserve gaps and group the same model across tools without merging their prices',()=>{
  const daily=[{input:5,date:'2026-03-07'},{input:9,date:'2026-03-15'}];
  const models=[{model:'same',toolId:'a',input:2},{model:'same',toolId:'b',input:3},{model:'unknown'}];
  const {trend,shares}=usageView({daily,models},{});
  assert.deepEqual(shares,[{model:'same',total:5}]);
  const page=usageDays(trend,7,0);
  assert.equal(page.days.length,7);
  assert.equal(page.last,1);
  assert.deepEqual(page.days[0],{date:'2026-03-09',total:null});
  assert.deepEqual(usageDays(trend,7,1).days[0],{date:'2026-03-07',total:5});
  assert.equal(usageView({models:[{model:'unknown'}]},{}).total,null);
});
