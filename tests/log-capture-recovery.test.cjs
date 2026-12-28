const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { setImmediate: flush } = require('node:timers/promises');
const { followLogCapture, sameDevice } = require('../electron/lib/log-capture-recovery.cjs');

const initial = { id:'usb', transport:'adb', transportId:'1', status:'device', generation:1, serverSession:'first' };
const proof = { android:'hash', boot:'old', assetKey:'' };
function setup({ rows, read = async () => proof, lost = async () => {}, beforeSpawn } = {}) {
  const children = [], states = [], logs = [], exits = [];
  function spawn(ref, resumed) {
    const child = Object.assign(new EventEmitter(), { stdout:new PassThrough(), stderr:new PassThrough(), ref, resumed, kill(){ child.killed = true; } });
    children.push(child); return child;
  }
  let now=100;
  const source = followLogCapture({
    ref:initial, first:spawn(initial, false), spawn,
    report:state=>states.push(state), now:()=>now,
    intervals:[1,1], wait:async()=>{now+=1000; await lost();},
    resolve:ref=>{ if (ref!==initial) beforeSpawn?.(ref); return ref; },
    discover:async()=>rows, read,
  });
  source.stdout.on('data',chunk=>logs.push(String(chunk)));
  source.on('close',code=>exits.push(code));
  return { children, source, states, logs, exits };
}
const other = { ...initial, id:'192.0.2.1:5555', transportId:'2', generation:2 };
test('capture identity must survive transport switches but not factory serial, model or endpoint reuse',()=>{
  assert.equal(sameDevice(proof,{...proof}),true);
  assert.equal(sameDevice(proof,{...proof,boot:'reboot'}),false);
  assert.equal(sameDevice({...proof,assetKey:'a'},{...proof,assetKey:'a',boot:'reboot'}),true);
  assert.equal(sameDevice({...proof,assetKey:'a'},{...proof,assetKey:'b'}),false);
  assert.equal(sameDevice({},{}),false);
  assert.equal(sameDevice({android:'same'},{android:'same'}),false);
});
test('the stream survives a verified USB-to-network handoff and records a visible gap',async()=>{
  const h=setup({rows:[other]});
  h.children[0].stdout.write('old\n');
  h.children[0].emit('close',1);
  await flush();
  assert.equal(h.children.length,2);
  assert.equal(h.children[1].ref.id,other.id);
  assert.equal(h.children[1].resumed,true);
  h.children[1].stdout.write('new\n');
  assert.deepEqual(h.states.map(s=>s.waiting),[true,false]);
  assert.deepEqual(h.exits,[]);
  assert.match(h.logs.join(''),/old[\s\S]*VeyloGap[\s\S]*1000[\s\S]*new/);
  h.source.kill();assert.equal(h.children[1].killed,true);
});
test('no reconnect on stop, ambiguous identity, stale transport, weak identity or mismatched devices',async()=>{
  for(const scenario of ['stop','duplicate','stale','unknown','changed','same-transport']) {
    const h=setup({
      rows:scenario==='duplicate'?[other,{...other,id:'another'}]:scenario==='same-transport'?[initial]:[other],
      read:async ref=>scenario==='unknown'?{}:ref===initial || scenario!=='changed'?proof:{...proof,android:'new'},
      lost:async()=>{ if (scenario==='stop') h.source.kill(); },
      beforeSpawn:()=>{ if(scenario==='stale') throw Error('DEVICE_CHANGED'); },
    });
    h.children[0].stdout.write('ok\n');
    h.children[0].emit('close',1);
    await flush();
    assert.equal(h.children.length,1,scenario);
    if(scenario!=='stop')assert.equal(h.exits.length,1,scenario);
    h.source.kill();
  }
});
