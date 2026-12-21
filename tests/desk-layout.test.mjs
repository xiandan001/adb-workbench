import {test} from 'node:test';
import assert from 'node:assert/strict';
import {splitTab,validTab,widthFor,pageSlots} from '../src/shared/deskLayout.js';
import {fit} from '../electron/lib/workbench-bounds.cjs';
test('pages split once; untrusted tab values cannot mount a new route',()=>{
  for(const id of pageSlots){
    assert.equal(splitTab('page:'+id,id),'');
    assert.equal(splitTab('page:'+id,'different'),id);
  }
  assert(!validTab('page:arbitrary'));
  assert.equal(widthFor(1111),1024);
  assert.equal(widthFor(-20),285);
});
test('detached page at a removed monitor returns inside an active monitor',()=>{
  const display={getDisplayMatching:()=>({workArea:{x:-1280,y:0,width:1280,height:720}})};
  assert.deepEqual(fit({x:2300,y:800,width:1440,height:520},display),{x:-1280,y:200,width:1280,height:520});
});
