import test from 'node:test';
import assert from 'node:assert/strict';
import { incidentChain } from '../src/shared/logIncidentChain.js';

const step=(id,message,more={})=>({id,message,raw:message,receivedAt:id*1000,deviceId:'A',pid:108,tid:18,source:'realtime',...more});
test('chain requires matching scope, clock, relation and process; co-occurrence alone cannot join',()=>{
  const logs=[
    step(0,'Binder transaction timeout'),step(1,'Main thread blocked'),
    step(2,'main thread blocked',{deviceId:'other'}),
    step(3,'main thread blocked',{source:'file'}),
    step(4,'Input dispatching timed out'),
    step(5,'ANR in com.test'),step(6,'Process terminated',{pid:999}),
    step(7,'Process terminated'),step(70,'Process terminated'),
  ];
  const result=incidentChain(logs,logs[5]);
  assert.deepEqual(result.nodes.map(n=>n.entry.id),[0,1,4,5,7]);
  assert.ok(result.nodes.every(n=>n.entry.raw));
  assert.equal(result.nodes[1].link,'thread');
  assert.equal(result.nodes[0].link,null);
  assert.equal(result.basis,'received');
  assert.ok(!result.proven);
});

test('unknown mixed or ambiguous evidence cannot generate a chain; long spans are bounded',()=>{
  const first=step(1,'Binder transaction timeout');
  const end=step(2,'ANR in example.app',{receivedAt:undefined});
  assert.equal(incidentChain([first,end],end).nodes.length,1);
  const other=step(3,'ANR in example.app',{sourceId:'another'});
  assert.equal(incidentChain([first,other],other).nodes.length,1);
  const same=step(3,'ANR in example.app');
  assert.equal(incidentChain([first,same,same],same).nodes.length,1);
  assert.ok(incidentChain([first,step(2,'nothing'),same],same,{radius:1}).limited);
});

test('package agreement permits cross-process evidence, conflicting package rejects recycled pids',()=>{
  const hang=step(4,'ANR in example.app',{pid:1,pkg:'android'});
  const cause=step(2,'Main thread blocked',{pkg:'example.app'});
  const mismatch=step(3,'Main thread blocked',{pkg:'unrelated',pid:1});
  const nodes=incidentChain([cause,mismatch,hang],hang).nodes;
  assert.deepEqual(nodes.map(n=>n.entry.id),[2,4]);
  assert.equal(nodes[1].link,'package');
});
