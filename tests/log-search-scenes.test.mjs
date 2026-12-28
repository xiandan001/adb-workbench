import assert from 'node:assert/strict';
import test from 'node:test';
import { compileLogText, highlightParts } from '../src/shared/logSearchTerms.js';
import { createLogViewIndex } from '../src/shared/logWorkbenchModel.js';

test('field exclusions, AND precedence and highlight-only',()=>{
 const matches=compileLogText('ANR OR timeout AND NOT tag:Debug');
 assert.equal(matches({raw:'timeout',tag:'Debug'}),false);
 assert.equal(matches({raw:'ANR',tag:'Debug'}),true);
 assert.equal(matches({raw:'Timeout',tag:'System'}),true);
 assert.equal(compileLogText('pkg:abc OR pid:32')({pid:32}),true);
 assert.equal(compileLogText('NOT pkg:abc')({pkg:'com.abc'}),false);
 assert.deepEqual(highlightParts('aBc ABC','abc'),['','aBc',' ','ABC','']);
});
test('hiding repeat noise does not remove source rows',()=>{
 const index=createLogViewIndex();
 index.sync({reset:true,upsertRows:[1,2,3].map(id=>({id,raw:'hello',message:'hello',pid:id%2}))});
 assert.deepEqual(index.query({filter:{hideRepeats:true}}).ids,[1,2]);
 assert.deepEqual(index.query({filter:{}}).ids,[1,2,3]);
});
