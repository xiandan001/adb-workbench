import test from 'node:test';
import assert from 'node:assert/strict';
import {draftTraceIssue,traceIssueHtml,evidenceImage} from '../src/shared/traceAssistantIssue.js';
import {issueRecord} from '../src/shared/deskBook.js';

const report={id:'test',packageName:'com.qa',reproductionId:'repro',model:'Fixture',refreshHz:90};
const selection={pid:12,startMs:30,endMs:50};
const analysis={findings:[
  {id:'a',kind:'binder',label:'selected call',pid:12,startMs:36,durationMs:6},
  {id:'b',kind:'anr',label:'not selected',pid:14,startMs:35,durationMs:10},
  {id:'c',kind:'frames',label:'outside',pid:12,startMs:100,durationMs:4},
]};

test('issue draft scopes findings, separates unverified hypotheses and links original trace, replay and AI turns',()=>{
  const preview={question:'Is binder slow?',evidence:{scope:selection,groups:[{kind:'binder',rows:[
    {numeric:{id:7,startMs:35,durationMs:9,pid:12},local:{label:'private result'}},
  ]}]}};
  const turn={historyId:'history',result:{hypotheses:['possible lock'],nextSteps:['repeat after change']}};
  const {issue}=draftTraceIssue({report,selection,analysis,preview,turn,packageName:'com.qa',project:{name:'test'}});
  const saved=issueRecord(issue);
  assert.match(saved.observed,/selected call/);
  assert.doesNotMatch(JSON.stringify(saved),/outside|not selected|private result/);
  assert.match(saved.cause,/possible lock/);
  assert.match(saved.verification,/repeat after change/);
  assert.match(saved.notes,/#7/);
  assert.deepEqual(saved.links.map(row=>row.id),['test','repro','history']);
  assert.equal(saved.phase,'new');
});

test('HTML issue escapes trace data, embeds only PNG images and needs no online assets',()=>{
  const {issue}=draftTraceIssue({report,selection,analysis});
  issue.title='</title><script>alert(1)</script>';
  issue.observed='<iframe src="file:///bad">';
  const html=traceIssueHtml(issue,[{url:'data:image/png;base64,YQ==',title:'timeline'},
    {url:'data:image/svg+xml,<script>bad</script>',title:'bad'},{url:'https://invalid/',title:'external'}]);
  assert.match(html,/data:image\/png;base64,YQ==/);
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>|<iframe|https:|svg\+xml/);
});

test('timeline screenshot uses available local canvas rails before rendering a metric fallback',t=>{
  const previous=globalThis.document;
  t.after(()=>{globalThis.document=previous;});
  const draws=[];
  const ctx={fillRect:()=>{},fillText:()=>{},drawImage:target=>draws.push(target)};
  globalThis.document={createElement:()=>({getContext:()=>ctx,toDataURL:()=>'data:image/png;base64,YQ=='})};
  const rail={width:100,clientWidth:100,getAttribute:()=>''};
  const draft=draftTraceIssue({report,analysis,selection});
  const screenshot=evidenceImage({querySelectorAll:()=>[rail]},draft);
  const fallback=evidenceImage(null,draft);
  assert.notEqual(screenshot.title,fallback.title);
  assert.deepEqual(draws,[rail]);
  assert.equal(evidenceImage(null,{events:[]}),null);
});
