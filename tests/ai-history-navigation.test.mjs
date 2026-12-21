import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationMatchIndex } from '../electron/lib/ai-message-search.mjs';

test('direct conversation find needs no history reference and ignores the report title and raw attachments',async()=>{
  const report={id:'report',name:'title only',preview:{question:'Search this dialog',entries:[{text:'private'}]},
    conversation:[{id:'old',question:'Earlier input',summary:'SEARCH in an earlier answer'}],
    result:{summary:'latest reply',limitations:['Search constraints']}};
  const index=await conversationMatchIndex(report,{query:' search '});
  assert.equal(index.initial,0);
  assert.equal(index.total,3);
  assert.equal(index.at(0).turnId,'old');
  assert.equal(index.at(1).field,'question');
  assert.equal(index.at(2).field,'limitations');
  for(const query of ['title only','private','  ','missing'])assert.equal(await conversationMatchIndex(report,{query}),null);
});

test('match navigation orders every literal occurrence in the current conversation, including folded sections',async()=>{
  const report={turnId:'newest',name:'a+b',conversation:[
    {id:'prior',question:'A+B A+b',summary:'first',nextSteps:['a+b']},
    {id:'later',question:'next',result:{summary:'AAAB',findings:[{title:'a+b',detail:'a+b a+b'}],
      verificationChecks:[{title:'A+B',expectedObservation:'a+b'}],limitations:['a+b']}},
  ],preview:{question:'last',entries:[{text:'A+B'}]},result:{summary:'a+b'}};
  const matches=await conversationMatchIndex(report,{query:'a+b',turnId:'later',field:'findings'});
  assert.equal(matches.initial,3);
  assert.equal(matches.total,10);
  assert.deepEqual(Array.from({length:matches.total},(_,n)=>{
    const {turnId,field,occurrence}=matches.at(n);
    return [turnId,field,occurrence];
  }),[
    ['prior','question',0],['prior','question',1],['prior','steps',0],
    ['later','findings',0],['later','findings',1],['later','findings',2],
    ['later','verification',0],['later','verification',1],['later','limitations',0],
    ['newest','summary',0],
  ]);
});

test('a custom report title is one anchor, and stale search or blank queries do not create navigation',async()=>{
  const report={id:'report',name:'冷启动对比',preview:{question:'运行测试'},result:{summary:'冷启动记录'}};
  const title={query:'冷启动',turnId:'report',field:'title'};
  const fromTitle=await conversationMatchIndex(report,title);
  assert.equal(fromTitle.total,2);
  assert.equal(fromTitle.at(0).field,'title');
  assert.equal(fromTitle.at(1).field,'summary');
  assert.equal(await conversationMatchIndex(report,{...title,query:'  '}),null);
  assert.equal(await conversationMatchIndex(report,{...title,turnId:'removed'}),null);
});

test('frequent keywords count without expanding into one object per match',async()=>{
  const report={id:'one',preview:{question:'搜'.repeat(3000)},result:{summary:'搜'.repeat(3000)}};
  const index=await conversationMatchIndex(report,{turnId:'one',query:'搜',field:'summary'});
  assert.equal(index.initial,3000);
  assert.equal(index.total,6000);
  assert.equal(index.at(5999).occurrence,2999);
});
