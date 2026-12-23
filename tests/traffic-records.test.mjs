import test from 'node:test';
import assert from 'node:assert/strict';
import { compileTrafficSearch, filterTraffic, readIpHistory, replyLinks } from '../src/shared/trafficRecords.js';
import { byteColumns } from '../src/shared/trafficBytes.js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useTrafficFilter } from '../src/shared/useTrafficFilter.js';

const tx = { direction:'TX', sessionId:'a', id:1, hex:'AA01FF', path:'COM4' };
const rx = { direction:'RX', sessionId:'a', id:2, hex:'4F4B0D0A', text:'OK\r\n' };
const pass = { sessionId:'a', id:23, commandId:'custom',commandName:'Read input',txRecordId:1,rxRecordId:2,
  status:'matched',writeState:'written',elapsedMs:44,replyCheck:{status:'pass'} };
const match = (criteria, rows=[tx,rx], transactions=[pass]) => filterTraffic(rows,transactions,criteria,compileTrafficSearch(criteria.query),'zh-CN');
test('the initial traffic view accepts an empty snapshot before the first device read',()=>{
  function Filter() {
    const filter=useTrafficFilter({entries:[],transactions:[],locale:'zh-CN',active:true});
    return String(filter.rows.length);
  }
  assert.equal(renderToStaticMarkup(React.createElement(Filter)),'0');
});
test('traffic searches match aligned hex, text and localized command metadata; preserve original byte order',()=>{
  assert.deepEqual(match({query:'aa 01'}).rows,[tx]);
  const serial={...tx,hex:'aa01ff'};
  assert.deepEqual(match({query:'AA 01'},[serial],[]).rows,[serial]);
  const network={...rx,text:undefined};
  assert.deepEqual(match({query:'ok'},[network],[]).rows,[network]);
  assert.deepEqual(match({query:'0xAA 0x01'}).rows,[tx]);
  assert.deepEqual(match({query:'a0'}).rows,[]);
  assert.deepEqual(match({query:'ok'}).rows,[rx]);
  assert.deepEqual(match({query:'READ'}).rows,[tx,rx]);
  assert.deepEqual(match({query:'COM4'}).rows,[tx]);
  assert.deepEqual(match({query:'READ',direction:'RX'}).rows,[rx]);
  assert.deepEqual(match({query:'read',direction:'TX'}).transactions,[pass]);
  assert.deepEqual(match({query:'OK',direction:'TX'}).transactions,[]);
  assert.deepEqual(match({query:'#23'}).rows,[tx,rx]);
});
test('network rows without decoded text match the endpoint or UTF-8 bytes; no same-id bleed between sessions',()=>{
  const udp={direction:'RX',id:1,hex:'E5B18FE5B995',peerHost:'127.0.0.1',peerPort:8192};
  assert.deepEqual(match({query:'屏幕'},[udp],[]).rows,[udp]);
  assert.deepEqual(match({query:'8192'},[udp],[]).rows,[udp]);
  assert.deepEqual(match({status:'pass'},[tx,{...rx,sessionId:'b'}]).rows,[tx]);
  assert.deepEqual(match({status:'error'}).rows,[]);
  assert.deepEqual(match({status:'error'},[tx,rx],[{...pass,status:'timeout',rxRecordId:0,replyCheck:{status:'unverified'}}]).rows,[tx]);
});
test('confirmed replies expose bidirectional IDs with measured duration, never guessing from adjacent data',()=>{
  const links=replyLinks([pass],[tx,rx],'a');
  assert.deepEqual(links.get(1),[{target:2,direction:'RX',elapsedMs:44,transaction:23}]);
  assert.deepEqual(links.get(2),[{target:1,direction:'TX',elapsedMs:44,transaction:23}]);
  for(const status of ['ambiguous','timeout','waiting','session-ended','write-failed','reply-before-write']) {
    assert.equal(replyLinks([{...pass,status}],[tx,rx],'a').size,0);
  }
  assert.equal(replyLinks([pass],[tx,{...rx,sessionId:'b'}],'a').size,0);
  assert.equal(replyLinks([pass],[tx,rx],'b').size,0);
  assert.equal(replyLinks([pass],[tx],'a').size,0);
  assert.equal(replyLinks([pass],[tx,{...rx,direction:'TX'}],'a').size,0);
  const acl={...pass,protocol:'tcl',ackRecordId:2,rxRecordId:0,status:'accepted'};
  assert.equal(replyLinks([acl],[tx,rx],'a').get(1)[0].elapsedMs,undefined);
});
test('one network chunk may contain several replies; link every reported transaction, not one arbitrary neighbor',()=>{
  const rows=[tx,{...tx,id:2},{...rx,id:3}].map(row=>({...row,sessionId:undefined}));
  const data=[{...pass,rxRecordId:3},{...pass,id:24,txRecordId:2,rxRecordId:3,elapsedMs:0}];
  assert.deepEqual(replyLinks(data,rows,'a').get(3).map(item=>[item.target,item.elapsedMs]),[[1,44],[2,0]]);
});
test('hex and ASCII columns preserve byte alignment including NULL, spaces, UTF8 and high bytes',()=>{
  const sample='00090A0D1F20212E417E7F80FFC3A95C4142';
  const first=byteColumns(sample,0);
  assert.equal(first.hex,'00 09 0A 0D 1F 20 21 2E 41 7E 7F 80 FF C3 A9 5C');
  assert.equal(first.ascii,'····· !.A~·····\\');
  assert.equal(first.ascii.length,16);
  assert.deepEqual(byteColumns(sample,16),{hex:'41 42',ascii:'AB'});
  assert.deepEqual(byteColumns('',0),{hex:'',ascii:''});
  assert.deepEqual(byteColumns('FF'.repeat(65536),65520),{hex:Array(16).fill('FF').join(' '),ascii:'·'.repeat(16)});
});

test('network archive search reads immutable pages on demand, skips malformed or changed sessions',async()=>{
  const rows=Array.from({length:280},(_,i)=>({...tx,id:i+1,at:i+1,sessionId:undefined}));
  const snapshot={sessionId:'ip',recordEpoch:2,entries:rows.slice(-100),firstId:1,transactionRevision:6};
  const calls=[];
  const read=async args=>{
    calls.push(args);return {ok:true,sessionId:'ip',recordEpoch:2,entries:rows.slice(args.after,args.after+100)};
  };
  const result=await readIpHistory(snapshot,read);
  assert.deepEqual(result.entries,rows);
  assert.deepEqual(calls.map(c=>c.after),[0,100]);
  assert.equal(calls[0].recordEpoch,2);
  assert.equal(calls[0].sessionId,'ip');
  assert.equal(calls[0].transactionRevision,6);
  const stale=await readIpHistory(snapshot,async args=>({...await read(args),recordEpoch:3}));
  assert.equal(stale.partial,true);
  assert.deepEqual(stale.entries,snapshot.entries);
  const cancelled=await readIpHistory(snapshot,read,()=>false);
  assert.equal(cancelled,null);
});
