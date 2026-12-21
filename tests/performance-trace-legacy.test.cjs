const test=require('node:test');
const assert=require('node:assert/strict');
const {field,packet,sample}=require('./helpers/perfetto-sample.cjs');
const {parseTrace}=require('../electron/lib/performance-trace-parser.cjs');

const join=(...items)=>Buffer.concat(items);
const expand=bytes=>Buffer.from(bytes.toString('latin1').replaceAll('\n','\r\n'),'latin1');
const start=(time,cookie)=>packet(time,76,field(4,join(field(1,cookie),field(4,11),field(6,4))));
const end=(time,cookie)=>packet(time,76,field(5,field(1,cookie)));
const name=packet(1,2,field(1,join(field(1,11),field(3,'test\r\nthread'))));

test('native binary CRLF survives and the original bytes always take priority',()=>{
  const native=join(name,start(10,1),end(60,1));
  // A valid unknown fixed32 field that begins with the legacy signature.
  const headed=join(Buffer.from([13,10,0,0,0]),native);
  for(const bytes of [native,headed]){
    const before=Buffer.from(bytes),summary=parseTrace(bytes);
    assert.equal(summary.recoveredLineEndings,undefined);
    assert.equal(summary.clipped,false);
    assert.equal(summary.events[0].thread,'test  thread');
    assert.deepEqual(bytes,before);
  }
});

test('complete CRLF-expanded binary is recovered once with all original packet offsets and focus',()=>{
  const native=join(name,start(10,1),end(60,1),sample());
  const legacy=expand(native),before=Buffer.from(legacy);
  const clean=parseTrace(native),summary=parseTrace(legacy);
  assert.equal(summary.recoveredLineEndings,true);
  assert.equal(summary.clipped,false);
  assert.equal(summary.eventCount,clean.eventCount);
  assert.deepEqual(summary.events,clean.events.map(e=>({...e,offset:expand(native.subarray(0,e.offset)).length})));
  for(const focus of summary.events){
    const detail=parseTrace(legacy,{focus});
    assert.ok(detail.events.some(e=>e.kind===focus.kind&&e.offset===focus.offset&&e.startMs===focus.startMs));
  }
  assert.deepEqual(legacy,before);
});

test('legacy gaps require verified boundaries and cannot close a frame from a preceding segment',()=>{
  const gap=Buffer.from([0xff,0x77,0,0x23]);
  const first=join(name,start(10,1),end(20,1),start(30,2));
  const middle=join(end(500,2),start(600,3),end(630,3));
  const last=join(name,start(900,4),end(940,4));
  const prefix=join(first,gap,middle,gap);
  const bytes=expand(join(prefix,last)),summary=parseTrace(bytes);
  assert.equal(summary.recoveredLineEndings,true);
  assert.equal(summary.clipped,true);
  assert.equal(summary.packets,10);
  assert.deepEqual(summary.events.map(e=>e.durationMs),[40,30,10]);
  const focus=summary.events[0];
  assert.equal(focus.offset,expand(join(prefix,name)).length);
  assert.deepEqual(parseTrace(bytes,{focus}).events,[focus]);
  const partial=parseTrace(expand(join(first,gap,start(500,2),end(600,2))));
  assert.equal(partial.clipped,true);
  assert.equal(partial.eventCount,1,'two isolated packet-like fragments are insufficient to resync');
});

test('do not unescape mixed or junk data, or invent records from an incomplete last packet',()=>{
  const mixed=join(expand(name),start(1,1),end(5,1));
  assert.throws(()=>parseTrace(mixed),/unreadable_trace/);
  assert.throws(()=>parseTrace(expand(join(Buffer.from([10,255,255]),sample()))),/unreadable_trace/);
  const cut=expand(join(name,start(1,1),end(20,1),start(25,2),end(50,2)));
  const summary=parseTrace(cut.subarray(0,cut.length-1));
  assert.equal(summary.clipped,true);
  assert.equal(summary.eventCount,1);
});

test('a compact scheduler section is not a lost-event marker',()=>{
  const compact=packet(12,1,field(4,field(1,1)));
  const lost=packet(13,1,field(3,1));
  const original=join(sample(),compact);
  for(const bytes of [original,expand(original)]){
    const summary=parseTrace(bytes);
    assert.equal(summary.clipped,false);
    assert.equal(summary.limited,true);
  }
  assert.equal(parseTrace(join(original,lost)).clipped,true);
});
