import test from 'node:test';
import assert from 'node:assert/strict';
import { createIncidentShelf, incidentWindow } from '../src/shared/logIncidentEvents.js';
import { appendLogWindow } from '../src/shared/logStream.js';

const row = (n, deviceId='A') => ({id:String(n), raw:'msg'+n, receivedAt:n*1000, deviceId});
const rows = (...values) => values.map(n=>row(n));

test('F8 freezes unfiltered rolling evidence, appends future rows and retains simultaneous events separately',()=>{
  const events=createIncidentShelf();
  const initial=appendLogWindow([],rows(1,10,20,30,40));
  events.ingest(initial);
  events.mark({id:'1',at:40000,deviceId:'A'});
  events.mark({id:'2',at:41000,deviceId:'A',before:5,after:5});
  const next=appendLogWindow(initial,[row(43),row(44,'B'),row(46),row(47),row(50),row(51)]);
  events.ingest(next);
  events.finish(48000);
  assert.equal(events.snapshot()[0].complete,true);
  assert.equal(events.snapshot()[1].complete,false);
  events.finish(52000);
  const [b,a]=events.snapshot();
  assert.deepEqual(a.rows.map(r=>r.id),['10','20','30','40','43','46','47','50']);
  assert.deepEqual(b.rows.map(r=>r.id),['40','43','46']);
  events.ingest(rows(52));
  assert.equal(events.snapshot()[1].rows.length,8);
});

test('F8 interruption, eviction, caps and missing dates are explicit; bounded evidence is never silently replaced',()=>{
  const events=createIncidentShelf({maxBytes:15,maxRows:4,maxEvents:2});
  events.ingest(rows(3,11,12,13));
  events.mark({id:'x',deviceId:'A',at:13000});
  events.ingest(rows(15,16));
  events.finish(16000,true);
  const result=events.snapshot()[0];
  assert.ok(result.partial && result.interrupted && result.complete);
  assert.ok(result.rows.some(r=>r.id==='13'));
  assert.ok(result.bytes<=15);
  events.mark({id:'y',deviceId:'A',at:20000});
  assert.equal(events.mark({id:'z',deviceId:'A',at:21000}),false);
  events.remove('x');
  assert.equal(events.mark({id:'z',deviceId:'A',at:21000}),true);
  assert.deepEqual(incidentWindow(5000,900,NaN),{from:-115000,to:15000});
});

test('records received late are appended only if inside the same incident',()=>{
  const shelf=createIncidentShelf();
  shelf.ingest([]);
  shelf.mark({id:'a',at:1000,deviceId:'A'});
  shelf.ingest([row(0),row(1),{id:'x',raw:'clock missing'},row(11),row(13)]);
  shelf.finish(15100);
  assert.deepEqual(shelf.snapshot()[0].rows.map(r=>r.id),['0','1','11']);
  assert.ok(shelf.snapshot()[0].partial);
});
