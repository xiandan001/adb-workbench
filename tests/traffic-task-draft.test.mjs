import test from 'node:test';
import assert from 'node:assert/strict';
import { trafficTaskDraft } from '../src/shared/trafficTaskDraft.js';
import { taskProtocolRows, taskProtocolRestriction, taskProtocolSnapshot } from '../src/shared/taskRs232Picker.js';
import { compileQuery, validateSerialPlan } from '../electron/lib/task-rs232.cjs';
import { validateIpPlan } from '../electron/lib/task-ip-control.cjs';
import { buildProtocolCommand, builtinProtocolCommand } from '../src/shared/rs232Protocol.js';
import allowed from '../electron/lib/task-rs232-queries.json' with {type:'json'};

const compact = (id,options={}) => buildProtocolCommand(builtinProtocolCommand(id),options).hex.replaceAll(' ','');
const tx = (hex,time=1000) => ({direction:'TX',hex,time,at:time});
const read = 'FE08584248434D440203CF';

test('actual serial and IP plans compile for every eligible built-in with byte parameters preserved',()=>{
  let enabled=0;
  const accepted=[];
  for (const row of taskProtocolRows()) {
    if (row.role==='manual' || row.singleKind || taskProtocolRestriction(row,'replay')) continue;
    const values = Object.fromEntries(row.command.parameters.map(p=>[p.key,p.options?.[0].value ?? p.min]));
    const {hex} = taskProtocolSnapshot(row,values,'replay');
    const serial = trafficTaskDraft({rows:[tx(hex.toLowerCase())],kind:'rs232'});
    const [command] = validateSerialPlan({steps:serial.steps,mode:'replay'}).commands;
    assert.equal(command.commandId,row.id);
    assert.equal(command.hex,hex);
    assert.equal(command.requiresConfirmation,row.role==='write');
    enabled++;
    const net = trafficTaskDraft({rows:[tx(hex)],kind:'ip'});
    const expected = compileQuery(row.id);
    assert.equal(net.skipped,expected ? 0 : 1);
    if (expected) {
      const [query] = validateIpPlan({steps:net.steps,mode:'replay'});
      assert.equal(query.hex,hex);
      accepted.push(query.commandId);
    }
  }
  assert.ok(enabled>=113);
  assert.deepEqual(accepted.sort(),[...allowed].sort());
});

test('mixed directions, IDs and endpoints cannot be turned into raw writes, custom scripts or guessed commands',()=>{
  const target = {path:'COM7',sessionId:'new'};
  const volume = compact('lango-042',{XX:60}), rgb = compact('tcl-037',{R:12,G:21,B:39});
  const rows = [
    { ...tx(volume),sessionId:'old' },
    { ...tx(read),path:'COM8' },
    { ...tx(read),direction:'RX' },
    tx(volume.toLowerCase()),tx(compact('lango-006')),tx(compact('lango-007')),
    tx(volume.replace('3CCF','FFCF')),tx('AA BB'),tx(123),tx('aa'.repeat(700)),
    tx(rgb+'AA'),tx(rgb.slice(0,-2)+'00'),tx(read+' '+read),
    tx(rgb,1555),
  ];
  const result=trafficTaskDraft({rows,kind:'rs232',target});
  assert.equal(result.total,rows.length-1);
  assert.equal(result.skipped,rows.length-3);
  assert.deepEqual(result.steps.map(row=>row.type),['rs232Query','delay','rs232Query']);
  assert.equal(result.steps[1].durationMs,555);
  assert.deepEqual(validateSerialPlan({steps:result.steps,mode:'replay'}).commands.map(c=>c.hex),[volume,rgb]);
  assert(!JSON.stringify(result.steps).includes('COM'));
});

test('IP imports only allowed queries, fixes version bytes, excludes another peer and duplicate UDP reply keys',()=>{
  const selected = tx(compact('tcl-015',{XX:0}));
  const rows=[tx(read),tx(compact('lango-042',{XX:15})),{...tx(read),peerId:'wrong'},tx(read),selected,
    tx(compact('tcl-015',{XX:1})),tx(compact('tcl-007'))];
  const tcp=trafficTaskDraft({rows,kind:'ip',target:{mode:'tcp-server',peerId:'right'}});
  assert.deepEqual(tcp.steps.map(s=>s.ipCommandId),['lango-043','lango-043','tcl-015','tcl-007']);
  assert.equal(tcp.skipped,3);
  const udp=trafficTaskDraft({rows,kind:'ip',mode:'udp'});
  assert.deepEqual(udp.steps.map(s=>s.ipCommandId),['lango-043','tcl-015']);
  assert.equal(udp.skipped,5);
});

test('large logs stay bounded and preserve timing adjustments, without leaving an orphan delay',()=>{
  const rows=Array.from({length:10000},(_,i)=>tx(read,i?700000+i:0));
  const result=trafficTaskDraft({rows,kind:'rs232'});
  assert.equal(result.total,10000);
  assert.equal(result.skipped,9900);
  assert.equal(result.steps.length,199);
  assert.equal(result.adjusted,99);
  assert.equal(result.steps[1].durationMs,600000);
  assert.equal(result.steps[3].durationMs,100);
  assert.equal(result.steps.at(-1).type,'rs232Query');
  assert.equal(new Set(result.steps.map(s=>s.id)).size,result.steps.length);
});
