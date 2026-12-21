'use strict';
const { createIpControlTransactions } = require('./ip-control-transactions.cjs');
const { RESPONSE_TIMEOUT_MS, MAX_TRANSACTIONS } = require('./serial-transactions.cjs');
const { simulationCatalog, buildRequest, identify, replyFor, hex, tclFrame, rules } = require('./protocol-simulation-rules.cjs');

const faults = ['normal','delay','ack-only','silent','wrong','split','disconnect','late','merged','duplicate','reordered'];
function validateFault(fault,delay) {
  if (!faults.includes(fault) || !Number.isInteger(delay) || delay < 0 || delay > 30000) throw Error('SIM_FAULT');
}

// Only a known operation and a failure class cross the preview boundary.
// Never import TX/RX, addresses, file names, identifiers, display names or parameters.
function previewSample(record) {
  const row = record?.transaction;
  if (!row || !Object.hasOwn(rules,row.commandId)) return null;
  const fault = row.status === 'timeout' ? (record.ack ? 'ack-only' : 'silent')
    : row.status === 'session-ended' ? 'disconnect' : row.status === 'ambiguous' ? 'duplicate'
      : row.replyCheck?.status === 'fail' ? 'wrong' : 'normal';
  return { version:1, simulated:true, commandId:row.commandId, fault };
}

function responseSchedule(request, state, fault, delay, jitter) {
  const ack = tclFrame(0x0a), tcl = request.entry.protocol === 'tcl';
  const reply = replyFor(request, state, fault === 'wrong');
  if (fault === 'silent' || fault === 'disconnect') return [];
  if (fault === 'ack-only') return [{ at:1, data:ack }];
  const frames = [...(tcl ? [ack] : []), ...(reply ? [reply] : [])];
  if (fault === 'merged') return [{ at:2, data:Buffer.concat(frames.length === 1 ? [...frames,...frames] : frames) }];
  if (fault === 'duplicate') frames.push(frames.at(-1));
  if (fault === 'split' || fault === 'reordered' && frames.length === 1) {
    const frame = frames.pop(), cut = 1 + jitter % (frame.length - 1);
    frames.push(frame.subarray(0,cut),frame.subarray(cut));
  }
  if (fault === 'reordered') frames.reverse();
  const wait = fault === 'late' ? RESPONSE_TIMEOUT_MS + 20 : fault === 'delay' ? delay : 4 + jitter % 12;
  return frames.map((data,i) => ({ data, at:tcl && frames.length > 1 && !i ? 1 : wait + i + 2 }));
}

// A fresh correlation scope per exchange ensures late data can never be
// attributed to a later turn, even for identical commands. Use the same
// framer and matching engine as both desktop panels, with a virtual clock.
function evaluate(request, schedule, fault, id) {
  let time = 0, timer;
  const timing = {
    now:() => time,
    setTimer(fn,delay) { timer = {fn,due:time+delay}; return timer; },
    clearTimer(handle) { if (timer === handle) timer = null; },
  };
  const advance = at => {
    if (timer && timer.due <= at) {
      const expired = timer;
      time = expired.due;
      timer = null;
      expired.fn();
    }
    time = at;
  };
  const tx = createIpControlTransactions({ sessionId:'simulation', mode:'tcp-client', timing });
  const {bytes,entry,check} = request;
  try {
    const row = tx.begin(bytes,0,0,check ? undefined : entry.commandId,{
      customReplyCheck:check, taskReceiptOnly:!entry.custom && entry.protocol === 'tcl' && !entry.command.ack2,
    });
    if (!row) throw Error('SIM_COMMAND');
    tx.written(row,{id:1,at:0,data:bytes});
    if (fault === 'disconnect') tx.end();
    for (const [i,event] of schedule.entries()) {
      advance(event.at);
      tx.receive({id:i+2,at:time,data:event.data});
    }
    if (timer) advance(timer.due);
    const evidence = tx.evidence(row);
    const reply = evidence.transaction.replyCheck;
    const status = fault === 'disconnect' ? 'disconnected'
      : evidence.transaction.status === 'timeout' ? (evidence.ack ? 'final-timeout' : 'timeout')
        : ['pass','fail'].includes(reply?.status) ? reply.status : evidence.ack ? 'acknowledged' : 'unverified';
    return { simulated:true, transactionId:id, commandId:entry.commandId, protocol:entry.protocol, fault, status,
      rule:reply || null, tx:hex(bytes), ack:evidence.ack?.hex?.toUpperCase() || null,
      rx:evidence.rx?.hex?.toUpperCase() || null, elapsedMs:evidence.transaction.elapsedMs ?? time,
      trace:schedule.map(event => ({at:event.at,hex:hex(event.data)})) };
  } finally { tx.dispose(); }
}

function createSimulation({ model,seed,medium }, preferences) {
  if (!['rs232','ip-control'].includes(medium) || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff ||
      typeof model !== 'string' || !model.trim() || model.length > 40 || /[\p{C}]/u.test(model)) throw Error('SIM_CONFIG');
  const commands = simulationCatalog(preferences);
  const state = { power:1,volume:30,source:9,bluetooth:0 };
  let turn = 0, connected = true;
  const rows = [];
  function execute(request,{fault='normal',delay=250} = {}) {
    if (!connected) throw Error('SIM_DISCONNECTED');
    validateFault(fault,delay);
    const next = {...state}, jitter = (Math.imul(seed + turn + 1,1664525) + 1013904223) >>> 0;
    const schedule = responseSchedule(request,next,fault,delay,jitter);
    const result = evaluate(request,schedule,fault,turn+1);
    if (fault === 'disconnect') connected = false;
    else Object.assign(state,next);
    turn++;
    const row = {...result, medium, turn, state:{...state},delay};
    rows.push(row);
    if (rows.length > MAX_TRANSACTIONS) rows.shift();
    return row;
  }
  return {
    run(options) { return execute(buildRequest(commands.find(c => c.commandId === options.commandId),options.params),options); },
    wire(bytes, options) { return execute(identify(commands,bytes),options); },
    state:() => ({ ...state, connected }),
    report:() => ({ version:1, simulated:true, medium, model, seed, connected, turn, state:{...state},
      dropped:turn-rows.length, rows:rows.slice() }),
  };
}
module.exports = { createSimulation, previewSample, validateFault, faults };
