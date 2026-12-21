import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {issueId,openIssueKey,selectedIssueKey,previousIssue,resumeIssue} from '../src/shared/deskIssueScene.js';

const id=randomUUID();
const saved={id,project:'qa',phase:'review',title:'Private note',notes:'sensitive',deviceId:'board',action:'run'};

test('startup restores only the still-open issue ID; an explicit close keeps the overview suggestion',()=>{
  const values=new Map([[selectedIssueKey,id]]);
  const storage={getItem:key=>values.get(key)};
  assert.equal(previousIssue(null,storage),id);
  values.set(openIssueKey,'');
  assert.equal(previousIssue(null,storage),'');
  assert.equal(values.get(selectedIssueKey),id);
  values.set(openIssueKey,id);
  assert.deepEqual(resumeIssue(previousIssue(null,storage),'qa',[saved],[]),{id});
  for(const target of [randomUUID(),'overview','problems','monitor','new']){
    assert.equal(previousIssue({id:target},storage),'');
  }
  assert.equal(previousIssue(null,{getItem(){throw Error('storage disabled');}}),'');
});

test('a deleted, closed, cross-project or malformed issue cannot open an editor or replay commands',()=>{
  assert.equal(resumeIssue(id,'qa',[],[]),null);
  assert.equal(resumeIssue(id,'qa',[{...saved,phase:'closed'}],[]),null);
  assert.equal(resumeIssue(id,'other',[saved],[]),null);
  for(const input of ['draft:'+id,'backup:'+id,'new','tab:devices',JSON.stringify(saved),saved,'',null]){
    assert.equal(issueId(input),'');
    assert.equal(resumeIssue(input,'',[{...saved,id:input}],[]),null);
  }
});

test('pending drafts take precedence even after the first save changed the issue ID',()=>{
  const existing={key:'draft:'+id,issue:{project:'qa'}};
  const firstSave={key:'draft:'+randomUUID(),issue:{...saved}};
  for(const draft of [existing,firstSave]){
    assert.deepEqual(resumeIssue(id,'qa',[saved],[draft]),{reviewDraft:true});
  }
  assert.deepEqual(resumeIssue(id,'',[saved],[{key:'backup:'+id,issue:saved}]),{id});
  assert.deepEqual(resumeIssue(id,'',[saved],[{key:'draft:'+randomUUID(),issue:{id:randomUUID()}}]),{id});
});
