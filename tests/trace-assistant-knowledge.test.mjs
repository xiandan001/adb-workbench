import test from 'node:test';
import assert from 'node:assert/strict';
import {readSymbols,recognizeSymbols,relatedIssues,rememberSymbol} from '../src/shared/traceAssistantKnowledge.js';

test('local signatures distinguish project services, Binder interfaces, system components and uncertain attribution',()=>{
  const context={processes:['system_server','com.example.app:service'],labels:[
    'AIDL::com.example.app.IVideo#start','com.example.app.DrawService.render','android.os.Binder',
    'AIDL::com.vendor.IPlayback','com.example.app2.RenderService',
  ]};
  const list=recognizeSymbols(context,'com.example.app','scope',[]);
  const lookup=name=>list.find(item=>item.name===name);
  assert.equal(lookup('android.os.Binder').kind,'system');
  assert.equal(lookup('system_server').kind,'system');
  assert.equal(lookup('com.example.app:service').owned,true);
  assert.equal(lookup('com.example.app.IVideo').kind,'interface');
  assert.equal(lookup('com.example.app.DrawService').kind,'service');
  assert.equal(lookup('com.example.app2.RenderService').owned,false);
  let raw='';
  const storage={getItem:()=>raw,setItem:(_,value)=>{raw=value;}};
  const pick=lookup('com.vendor.IPlayback');
  rememberSymbol(storage,'scope',pick);
  assert.doesNotMatch(raw,/AIDL|Binder|system_server/);
  const known=readSymbols(storage);
  const owner=scope=>recognizeSymbols(context,'com.example.app',scope,known).find(row=>row.name===pick.name);
  assert.equal(owner('scope').confirmed,true);
  assert.equal(owner('other').confirmed,false);
  assert.throws(()=>rememberSymbol(storage,'scope',lookup('system_server')));
  assert.deepEqual(rememberSymbol(storage,'scope',owner('scope')),[]);
});

test('only matching project issues and package-verified cases appear, ranked by matching symbols',()=>{
  const sample={packageName:'com.qa',project:'demo',title:'general',updated:1000};
  const local=[{...sample,id:'a'},{...sample,id:'b',cause:'IPlayback',updated:10},
    {...sample,id:'excluded',project:'other'},{...sample,id:'foreign',packageName:'com.other'}];
  const cases=[{...sample,id:'c',name:'IPlayback',status:'verified',updatedAt:'2025-10-01'},
    {...sample,id:'unverified',status:'unverified'}];
  const rows=relatedIssues(local,cases,'demo','com.qa',[{name:'IPlayback'}]);
  assert.deepEqual(rows.map(row=>row.id),['c','b','a']);
  assert.deepEqual(relatedIssues(local,cases,null,'',[]),[]);
});
