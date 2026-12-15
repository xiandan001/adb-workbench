import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createElement, Fragment, isValidElement } from 'react';
import { transformSync } from 'rolldown/utils';

const label = n => !isValidElement(n) ? (typeof n === 'string' ? n : '') : [n.props.children].flat(Infinity).map(label).join('');
const walk = n => !isValidElement(n) ? [] : [n, ...[n.props.children].flat(Infinity).flatMap(walk)];
test('the result drawer navigates offline evidence; no second MCP connection or Agent authorization UI', async () => {
  const src = fs.readFileSync(new URL('../src/components/TaskProtocolEvidence.jsx',import.meta.url),'utf8')
    .replace(/^import .+;\r?\n/gm,'').replace('export default function','function');
  const slots=[],calls=[]; let i=0;
  const run = vm.runInNewContext(transformSync('p.jsx',src,{jsx:{runtime:'classic',pragma:'jsx'}}).code+'\nTaskProtocolEvidence',{
    jsx:createElement, React:{Fragment}, TaskAgentEvidence:'evidence', useLocale(){},tr:s=>s,useEffect(){},
    useState(init){const n=i++;if(!(n in slots))slots[n]=init;return [slots[n],v=>{slots[n]=typeof v==='function'?v(slots[n]):v;}];},
    useRef(init){return slots[i++]??={current:init};}, window:{electronAPI:{taskResultEvidence:async args=>{
      calls.push({...args}); return args.ref ? {ok:true,context:{rx:'FE01'}} : {ok:true,transactions:[{transactionRef:'t1',evidenceRef:'e1',commandId:'cmd',status:'pass'}]};}}}
  });
  const render=()=>{i=0;return run({taskId:'task-1-f',theme:{button:{secondary:''}}});};
  let dom=render(); assert.equal(calls.length,0); assert.doesNotMatch(label(dom),/授权|配对|密钥|MCP/);
  dom.props.onToggle({currentTarget:{open:true}}); await new Promise(resolve=>setImmediate(resolve));
  dom=render(); const row=walk(dom).find(n=>n.type==='button'&&label(n).includes('cmd')); row.props.onClick();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[{taskId:'task-1-f'},{taskId:'task-1-f',ref:'e1'}]);assert.equal(walk(render()).find(n=>n.type==='evidence').props.context.rx,'FE01');
});

test('local evidence distinguishes planned, sent, acknowledged, matched and unmatched data without inventing a final result', () => {
  const source = fs.readFileSync(new URL('../src/components/TaskAgentEvidence.jsx', import.meta.url), 'utf8')
    .replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  const code = transformSync('TaskAgentEvidence.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code;
  const Component = vm.runInNewContext(code + '\nTaskAgentEvidence', {
    jsx: createElement, useLocale: () => 'zh-CN', tr: (s, args = {}) => s.replace(/\{(\d+)\}/g, (a, k) => args[k] ?? a) });
  const context = { title: 'Read level', status: 'unverified', medium: 'rs232', round: 4, caseIndex: 1,
    requestedHex: 'AABB', tx: 'AABB', ack: 'CC', rx: null, observedRx: 'DD', missing: ['rx'], expected: '03', actual: null };
  const body = label(Component({ context }));
  for (const value of ['第 4 轮','参数行 1','TXAABB','ACKCC','最终回包（RX）未记录','观测到的其他 RXDD','实际值未记录','仅留存 ACK']) assert.ok(body.includes(value), value);
  assert.doesNotMatch(body, /PASS|FAIL/);
  const compared = label(Component({ context: { ...context, medium: 'ip-control', rule: { kind: 'exact', expectedHex: 'EF' },
    rx: 'FF', ack: null, expected: '10', actual: '11', actualBytes: 1, mismatchIndex: 0, missing: [], status: 'pass', caseStatus: 'fail' } }));
  for (const value of ['已存判定pass','参数行读回验收fail','期望值10','实际值11','最终回包（RX）FF','不匹配的字节偏移：0','expectedHex: EF']) assert.ok(compared.includes(value), value);
  const controlOnly = label(Component({ context: { ...context, completion:'BEEF', ack:'CC' } }));
  for (const value of ['ACKCC','完成控制帧BEEF','最终回包（RX）未记录','已留存控制回执']) assert.ok(controlOnly.includes(value), value);
  assert.doesNotMatch(controlOnly, /仅留存 ACK/);
});
