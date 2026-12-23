const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { openAutomaticLogs } = require('../electron/lib/reproduction-auto-logs.cjs');
const { createPerformanceLogBuffer } = require('../electron/lib/performance-log-buffer.cjs');

const ref = { id:'demo', generation:3, status:'device', transportId:'3', serverSession:'session' };
const request = { deviceId:ref.id, timestamp:1_700_000_000_000 };
const line = '12-22 15:01:10.000 123 456 E AndroidRuntime: test';
function fixture() {
  let clock = request.timestamp;
  const streams = [];
  const logs = createPerformanceLogBuffer({ now:()=>clock, open(id, handlers, bound, options) {
    assert.equal(options.performanceOnly, true);
    assert.equal(bound.id, id);
    const stream = { ...handlers, count:0, stop(){ this.count++; } };
    streams.push(stream);
    return stream;
  }});
  return { logs, streams, advance:ms=>{ clock+=ms; } };
}

test('performance evidence uses host reception time, separates targets and retains stopped captures', () => {
  const { logs, streams, advance } = fixture();
  assert.equal(logs.read(request), null);
  assert(logs.start(ref));
  assert.equal(logs.read({...request, timestamp:Infinity}), null);
  assert(logs.start({...ref,id:'hdc:h'}));
  streams[0].onLog({ text:line });
  streams[1].onLog({ text:'01-01 00:00:00.000 123 456 I A12345/MyProcess/Render: example' });
  advance(30000);
  streams[0].onLog({ text:'boundary' });
  advance(1);
  streams[0].onLog({ text:'late' });
  logs.stop(ref.id);
  streams[0].onLog({ text:'after stop' });
  const data = logs.read(request);
  assert.equal(data.captureState,'stopped');
  assert.deepEqual(data.rows.map(row=>row.raw), [line,'boundary']);
  assert.equal(data.rows[0].tag,'AndroidRuntime');
  assert.equal(data.rows[0].level,'E');
  assert.equal(data.rows[0].receivedAt,request.timestamp);
  const harmony = logs.read({...request, deviceId:'hdc:h'});
  assert.equal(harmony.rows[0].tag,'Render');
  assert.equal(harmony.captureState,'running');
  logs.clear();
  assert.equal(logs.read(request),null);
  assert.deepEqual(streams.map(s=>s.count),[1,1]);
});

test('burst, long lines, empty clock buckets and eviction remain explicitly bounded', () => {
  const { logs, streams, advance } = fixture();
  logs.start(ref);
  for (let i=0;i<50000;i++) streams[0].onLog({text:line});
  const data = logs.read(request);
  assert.equal(data.rows.length,5);
  assert(data.truncated);
  advance(800000);
  streams[0].onLog({text:'x'.repeat(511)+'🌷'});
  assert.equal(logs.read(request).rows.length,5);
  const current = logs.read({...request,timestamp:request.timestamp+800000});
  assert.equal(current.rows[0].raw.length,511);
  assert.equal(current.rows[0].previewTruncated,true);
  advance(100000);
  assert.equal(logs.read(request).rows.length,0);
  assert.equal(logs.read(request).truncated,true);
  streams[0].onLoss();
  assert.equal(logs.read({...request,timestamp:request.timestamp+900000}).truncated,true);
  logs.stop(ref.id);
  advance(900000);
  logs.sync([ref]);
  assert.equal(logs.read(request),null);
});

test('later warnings and errors displace ordinary previews in the same busy second', () => {
  const { logs, streams } = fixture();
  logs.start(ref);
  for (let i=0;i<15;i++) streams[0].onLog({ text:line.replace(' E ', ' I ') });
  streams[0].onLog({text:line.replace(' E ', ' W ')});
  streams[0].onLog({text:line});
  const result = logs.read(request);
  assert.deepEqual(result.rows.map(row=>row.level),['I','I','I','W','E']);
  assert(result.truncated);
  logs.clear();
});

test('a new connection, disconnection or restart never admits stale callbacks', () => {
  const { logs, streams } = fixture();
  logs.start(ref);
  logs.start(ref);
  streams[0].onLog({ text:line });
  streams[0].onEnd();
  assert.equal(logs.read(request).captureState,'running');
  assert.equal(logs.read(request).rows.length,0);
  logs.sync([{...ref,status:'unconfirmed'}]);
  assert.equal(streams[1].count,0);
  logs.sync([{...ref,generation:4}]);
  assert.equal(logs.read(request),null);
  logs.start(ref);
  logs.sync([]);
  assert.deepEqual(streams.map(s=>s.count),[1,1,1]);
  streams[2].onLog({text:line});
  assert.equal(logs.read(request),null);
});

test('capture failures are isolated and never passed off as a healthy stream', () => {
  const logs=createPerformanceLogBuffer({open(){ throw Error('no process'); }});
  assert.equal(logs.start(ref),false);
  assert.equal(logs.read(request).captureState,'failed');
  logs.clear();
  const f=fixture();
  f.logs.start(ref);
  f.streams[0].onEnd();
  assert.equal(f.logs.read(request).captureState,'failed');
  f.logs.clear();
});

test('read-only Android capture rejects old tail and drops oversized bursts without replaying them', () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = ()=>{};
  const logs = createPerformanceLogBuffer({now:()=>request.timestamp,
    open:(id,handlers,bound,opts)=>openAutomaticLogs(id,handlers,bound,{...opts,spawnAdb(args,options){
      assert.equal(options.deviceRef,ref);
      assert.equal(args.at(-1),'*:I');
      assert(!args.includes('-c'));
      return child;
    }})});
  assert(logs.start(ref));
  child.stdout.write('--------- beginning of main\nold tail\n'+line+'\n');
  child.stdout.write('x'.repeat(130*1024));
  const result=logs.read(request);
  assert.deepEqual(result.rows.map(row=>row.raw),[line]);
  assert(result.truncated);
  logs.clear();
});
