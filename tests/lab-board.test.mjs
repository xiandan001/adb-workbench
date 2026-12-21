import test from 'node:test';
import assert from 'node:assert/strict';
import { boardRows,boardPage,boardLayout } from '../src/shared/labBoard.js';

test('public board shows aggregate evidence and urgent exceptions before activity without leaking station identities',()=>{
  const peers=Array.from({length:64},(_,i)=>({peerId:'secret'+i,stationId:'test-'+i,stationName:'sensitive-'+i,name:'secret',
    address:'192.168.0.1',online:i!==50,status:i===45?'running':'idle',progress:{total:4,completed:3}}));
  const reports=[{station:'test-61',at:21,status:'failed',counts:{failed:1},privateData:'sensitive'},
    {station:'test-61',at:10,status:'completed',counts:{passed:12}}];
  const view=boardRows(peers,[{peerId:'secret40',status:'paused'},{peerId:'secret45',status:'queued'}],reports);
  assert.doesNotMatch(JSON.stringify(view),/secret|192\.168|test-|sensitive/);
  assert.equal(view.waiting,1);
  assert.equal(view.alerts.length,3);
  assert.equal(view.rows[0].index,62);
  assert.equal(view.rows[0].result.failed,1);
  assert.equal(view.rows[3].status,'running');
  for(const [width,height] of [[320,480],[1024,768],[2000,1200],[3440,1440]]){
    const {capacity}=boardLayout(width,height);
    const {pages}=boardPage(view.rows,0,capacity);
    const sequence=Array.from({length:pages},(_,page)=>boardPage(view.rows,page,capacity).visible).flat();
    assert.deepEqual(sequence,view.rows);
    assert.equal(boardPage(view.rows,-1,capacity).page,pages-1);
    assert.equal(boardPage(view.rows,pages,capacity).page,0);
    assert.ok(capacity<=25);
  }
});
test('unknown states and arbitrary metrics are not rendered as labels or injected text',()=>{
  const projection=boardRows([{stationName:'private',online:true,status:'private',progress:{total:'private',completed:5}}],[],[]);
  assert.equal(projection.alerts[0].status,'unknown');
  assert.doesNotMatch(JSON.stringify(projection),/private/);
  assert.deepEqual(boardPage([],12,1).visible,[]);
});
