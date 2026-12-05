// Execute the same production component sources with the deterministic UI hooks used by our tests.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const here = fileURLToPath(new URL('../', import.meta.url));
const variant = path.resolve(process.argv[2] || here);
const wallClock = process.argv.includes('--wall-clock');
async function harness(name, transform, exports) {
  const url = pathToFileURL(path.join(variant, 'tests', name)).href;
  const raw = fs.readFileSync(path.join(here, 'tests', name), 'utf8').split(/^test\(/m)[0];
  const src = transform(raw).replace(/import\.meta\.url/g, JSON.stringify(url))
    .replace(/(from )'([^']+)'/g, (_, pre, spec) => pre + JSON.stringify(spec.startsWith('.') ? new URL(spec, url).href : import.meta.resolve(spec)));
  return import('data:text/javascript;base64,' + Buffer.from(src+'\n'+exports).toString('base64'));
}

const ip = await harness('ip-control-ui.test.mjs', s => s.replace('let cursor = 0, timer', 'let intervalMs; let cursor = 0, timer')
  .replace('setInterval(fn) { timer = fn; return 1; }, clearInterval() {},', wallClock
    ? 'setInterval(fn, ms) { intervalMs = ms; timer = fn; return globalThis.setInterval(fn, ms); }, clearInterval(id) { globalThis.clearInterval(id); },'
    : 'setInterval(fn, ms) { intervalMs = ms; timer = fn; return 1; }, clearInterval() {},')
  .replace('const runtime = { window:', 'const runtime = { globalThis, window:')
  .replace('return { tree, find, button, submit', 'return { interval: () => intervalMs, tree, find, button, submit'), 'export {mount, storage, view};');
let reads = 0, wake, traffic = false;
const api = { onIpControlViewChanged(fn) { wake = fn; return () => { wake = null; }; }, ipControlRead: async args => {
  reads++; const data = traffic && !args?.after ? [{id:1,hex:'0102',direction:'RX'}] : [];
  return ip.view('connected', 'same-session', {mode:'tcp-client', transactionRevision:0, recordEpoch:0, nextAfter:traffic ? 1 : 0,
    entries:data,...(args?.transactionRevision === 0 ? {} : { transactions:[] })});
} };
const ui = ip.mount(api,ip.storage()); ui.tree(); await ui.drain();
let time=0;
if (wallClock) await new Promise(done=>setTimeout(done,60000));
else while(time+ui.interval()<=60000) {time+=ui.interval(); await ui.poll(); await ui.drain();}
const idleReads=reads; traffic=true;
if(wake) {wake(); await ui.drain();} else await ui.poll();
assert.equal(ui.find('IpControlTraffic').props.entries[0].hex,'0102'); ui.dispose();

const serial=await harness('rs232-protocol-ui.test.mjs', s => 'let indexVisits=0;\n'+s
  .replace('...serialTransactions,', '...serialTransactions,serialTxGuidance: (...args) => { indexVisits++; return serialTransactions.serialTxGuidance(...args); },')
  .replace('return { render, drain, tree:', 'return { renderIfDirty(){if(!owner.changed)return false;owner.changed=false;render();return true;}, render, drain, tree:'),
  'export {environment, theme, nodes}; export function visits(){return indexVisits;}');
const e=serial.environment({manualFrames:true}), entries=Array.from({length:10000},(_,i)=>({id:i+1,sessionId:'s',direction:i%2?'RX':'TX',time:1700000000000+i,path:'COM_FIXTURE',bytes:2,hex:'0102'}));
const transactions=Array.from({length:200},(_,i)=>({id:i+1,sessionId:'s',txRecordId:2*i+1,rxRecordId:2*i+2,status:'matched',writeState:'written',replyCheck:{status:'pass'}}));
const h=e.mount('SerialDataView',{theme:serial.theme,receiveMode:'hex',following:false,onFollowing:()=>{},snapshot:{sessionId:'s',entries,transactions,rxBytes:10000,txBytes:10000}});
await h.drain();h.renderIfDirty();const before=serial.visits();
const scroll=serial.nodes(h.tree()).find(n=>n.props.onScroll).props.onScroll;
let commits=0,top=0;const durations=[];
for(let frame=0;frame<120;frame++){
  const t=performance.now();
  for(let k=0;k<8;k++) {top+=11;scroll({currentTarget:{scrollTop:top,scrollHeight:560000,clientHeight:308}});if(h.renderIfDirty())commits++;}
  e.flushFrames();if(h.renderIfDirty())commits++;durations.push(performance.now()-t);
}
const firstId=serial.nodes(h.tree()).find(n=>n.props['data-serial-entry-id']).props['data-serial-entry-id'];
assert.equal(firstId,Math.floor(top/56)-3+1);e.dispose();
console.log(JSON.stringify({wallClock,idleWindowMs:60000,idleReads,rxBytesAfterWake:2,rows:10000,transactions:200,scrollEvents:960,scrollRenderUpdates:commits,
  guidanceCallsDuringScroll:serial.visits()-before,firstVisibleWithOverscan:firstId,fixtureFrameWorkP95ms:+durations.sort((a,b)=>a-b)[113].toFixed(2)}));
