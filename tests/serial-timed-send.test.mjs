import test from 'node:test';
import assert from 'node:assert/strict';
import { timedPlan, createTimedSender } from '../src/shared/serialTimedSend.js';

const plan = timedPlan('3','250','1000');
const data = { mode:'hex', content:'00FF', lineEnding:'none' };
function fixture({ confirm = async () => true, write = async () => true } = {}) {
  const states=[], sends=[], timers=new Map();
  let key='COM4', index=0;
  const service=createTimedSender({
    current:()=>key, confirm, write:message=>{sends.push(message); return write();},
    onUpdate:update=>states.push(update),
    schedule: (fn,ms)=>{ timers.set(++index,{fn,ms}); return index; }, cancel:token=>timers.delete(token)
  });
  return { states, sends, timers, service,
    start:()=>service.start(plan,data),
    tick(ms) {
      const [id,value]=[...timers][0];
      assert.equal(value.ms,ms);
      timers.delete(id);
      return value.fn();
    },
    target:value=>{key=value;}
  };
}

test('timed send only accepts finite integer counts and feasible intervals', () => {
  assert.deepEqual(plan,{count:3,delay:250,interval:1000});
  assert.deepEqual(timedPlan('1','0',''),{count:1,delay:0,interval:0});
  for (const invalid of ['','1.5','-1','10e4','100000','0',null]) assert.equal(timedPlan(invalid,'0','100'),null);
  assert.equal(timedPlan('2','0','99'),null);
  assert.equal(timedPlan('1','86400001','100'),null);
  assert.equal(timedPlan('2','1','86400001'),null);
});

test('one deliberate confirmation and one outstanding write at most; count diverges from UI changes', async () => {
  let finish, prompts=0;
  const h=fixture({confirm:async()=>++prompts===1,write:()=>new Promise(ok=>{finish=ok;})});
  assert.equal(h.timers.size,0);
  await Promise.all([h.start(),h.start()]);
  assert.equal(prompts,1);
  assert.equal(h.sends.length,0);
  for(let i=0;i<3;i++) {
    const p=h.tick(i===0?250:1000);
    assert.equal(h.sends.length,i+1);
    assert.equal(h.timers.size,0);
    await h.start(); assert.equal(prompts,1);
    finish(true); await p;
  }
  assert.equal(h.timers.size,0);
  assert.deepEqual(h.states.at(-1),{phase:'completed',count:3,done:3});
  assert.deepEqual(h.sends,[data,data,data]);
});

test('never resume after failed writes, explicit stop or target switch before the next pulse', async () => {
  for (const write of [async()=>false,async()=>undefined,async()=>{throw Error('offline');}]) {
    const h=fixture({write}); await h.start(); await h.tick(250);
    assert.equal(h.states.at(-1).phase,'failed'); assert.equal(h.timers.size,0);
  }
  const h=fixture();await h.start();await h.tick(250);
  h.target('COM6');await h.tick(1000);
  assert.equal(h.states.at(-1).phase,'stopped'); assert.equal(h.sends.length,1);
  const k=fixture();await k.start();const late=[...k.timers.values()][0].fn;
  k.service.stop();await late();assert.equal(k.sends.length,0);assert.equal(k.timers.size,0);
});

test('cancelled or stale confirmation and late write settlement cannot dispatch more bytes', async () => {
  let approve,finish;
  const h=fixture({confirm:()=>new Promise(done=>{approve=done;})});
  const pending=h.start();h.service.stop();approve(true);await pending;
  assert.equal(h.timers.size,0);
  const pending2=h.start();h.target('peer:2');approve(true);await pending2;
  assert.equal(h.timers.size,0);
  const declined=fixture({confirm:async()=>false});await declined.start();assert.equal(declined.timers.size,0);
  const k=fixture({write:()=>new Promise(done=>{finish=done;})});
  await k.start();const p=k.tick(250);k.service.stop();finish(true);await p;
  assert.equal(k.timers.size,0); assert.equal(k.states.at(-1).phase,'stopped');
});
