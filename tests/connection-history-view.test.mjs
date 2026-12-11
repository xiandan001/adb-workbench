import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionHistoryView } from '../src/shared/connectionHistoryView.js';
const rows = Array.from({length:50}, (_,i) => {
  const ip='192.0.2.'+(i+1)+':5555';
  return {id:String(i),deviceId:ip,deviceName:ip,type:'wifi',ip};
});
rows[1]={id:'1',deviceId:'hdc:192.0.2.2:8710',deviceName:'Panel_ABC',type:'wifi',ip:'192.0.2.2:8710'};
rows[2]={id:'2',deviceId:'BOARD123DEF',deviceName:'Board',type:'usb',ip:null};
const paid={activated:true};
test('only the five visible entries are searchable before entitlement is confirmed',()=>{
  for(const status of [{activated:false},{reason:'loading'},null]) {
    const view=connectionHistoryView(rows,status,{},'192.0.2.50');
    assert.equal(view.visibleCount,5);assert.equal(view.lockedCount,45);
    assert.equal(view.matches.length,0);
  }
  const view=connectionHistoryView(rows,paid,{},'192.0.2.50');
  assert.equal(view.visibleCount,50);assert.equal(view.lockedCount,0);
  assert.equal(view.matches[0].item,rows[49]);
});
test('search preserves the original row and address across aliases, port, platform, ID and whitespace filters',()=>{
  const names={ [rows[1].deviceId]:'演示机' };
  const view=query=>connectionHistoryView(rows,paid,names,query);
  for (const query of [' 演示机  8710 ','PANEL_abc',':8710','hdc:192','harmony','Wi-Fi 8710']) {
    const result=view(query);
    assert.equal(result.matches.length,1,query);assert.equal(result.matches[0].item,rows[1]);
    assert.equal(result.matches[0].address,rows[1].ip);assert.equal(result.matches[0].title,'演示机');
  }
  assert.equal(view('Android usb 123def').matches[0].address,'');
  assert.equal(view('Android usb 123def').matches[0].identifier,'BOARD123DEF');
  assert.equal(view('   ').filtering,false);assert.equal(view('').matches[0].title,'');
  assert.deepEqual(view('').matches.map(x=>x.item),rows);
});
