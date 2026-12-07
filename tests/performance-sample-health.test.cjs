const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function fixture() {
  const filename = require.resolve('../electron/lib/performance-monitor.cjs'), actual = createRequire(filename);
  const events = [], mod = { exports: {} }, context = {
    module: mod, console, process, Buffer, clearTimeout, setTimeout,
    require(name) {
      if (name === 'electron') return { app: {} };
      if (name === './app-context.cjs') return { broadcastToAllWindows: (_, value) => events.push(value) };
      if (['./vip.cjs','./ai-analyze.cjs'].includes(name)) return {};
      return actual(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + `\nmonitors.set('A', {deviceId:'A',running:true,startedAt:'run2'});`, context, { filename });
  const handlers = new Map(); mod.exports.register({ handle: (channel, fn) => handlers.set(channel, fn) });
  return { events, send(message) { context.handleWorkerMessage({ deviceId:'A',startedAt:'run2',...message }); },
    state: () => handlers.get('perf:state')(null,{deviceId:'A'}), fail: () => context.handleWorkerFailure(new Error('fixture')) };
}

test('sample errors preserve last good values across reopen; old sessions, partial samples and stopped workers cannot mark a monitor live', async () => {
  const f = fixture();
  const snap = (timestamp, usage, sampleError = '') => ({type:'snapshot', snapshot:{timestamp,deviceId:'A',cpu:{usage},sampleError}});
  f.send(snap(100,36)); f.send({type:'monitorError', error:'timeout'}); f.send(snap(102,0,'read failed'));
  const failed = await f.state(); assert.equal(failed.monitor.running,true); assert.equal(failed.monitor.lastGoodAt,100);
  assert.equal(failed.monitor.sampleError,'read failed'); assert.equal(failed.history.length,1); assert.equal(failed.history[0].cpu.usage,36);
  f.send({...snap(100,36),enrichment:true}); // A late FPS-only sample is not a recovered CPU reading.
  f.send({...snap(103,88),startedAt:'old-run'}); assert.equal(f.events.length,3);
  f.send(snap(104,45)); const good = await f.state(); assert.equal(good.monitor.sampleError,''); assert.equal(good.monitor.lastGoodAt,104);
  f.send({...snap(104,45),enrichment:true}); assert.equal((await f.state()).history.length,2);
  f.fail(); const stopped=await f.state(); assert.equal(stopped.monitor.running,false); assert.equal(f.events.at(-1).running,false);
  f.send(snap(105,99)); assert.equal((await f.state()).history.length,2);
  assert.ok(f.events.every((v,i)=>i===0 || v.revision>f.events[i-1].revision));
});
