import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { mergeIpRead, ipResponseRecord } from '../src/shared/ipControlModel.js';
import { serialTransactionEvidence } from '../src/shared/serialTransactions.js';
import { captureIpRecord, ipDirection, ipTransport, rowEndpoint } from '../src/shared/ipTrafficRecord.js';
import { formatHex } from '../src/shared/serialFormat.js';
import { replyLinks } from '../src/shared/trafficRecords.js';

const transaction = (id, status = 'waiting') => ({ id, sessionId: 'network-a', protocol: 'tcl', commandId: 'query-volume', status, requestAt: 100, txRecordId: 1 });
const raw = id => ({ id, at: 100 + id, direction: id === 1 ? 'TX' : 'RX', hex: '0102', peerHost: '127.0.0.1', peerPort: 8192 });
const read = (changes = {}) => ({ sessionId: 'network-a', recordEpoch: 1, mode: 'tcp-client', host: '127.0.0.1', port: 8192,
  entries: [raw(1)], transactions: [transaction(1)], nextAfter: 1, status: 'connected', ...changes });

test('response-only state updates repaint with no new bytes, while unchanged snapshots reuse the existing view', () => {
  const before = mergeIpRead(null, read(), true);
  const unchanged = mergeIpRead(before, read({ entries: [], transactions: [{ ...before.transactions[0] }] }), false);
  assert.equal(unchanged, before);
  const item = { ...transaction(1, 'matched'), replyCheck: { kind:'range', status:'pass', actualValue:1 } };
  const checked = mergeIpRead(null, read({transactions:[item]}), true);
  assert.equal(mergeIpRead(checked, read({entries:[],transactions:[structuredClone(item)]}), false),checked);
  const updated = mergeIpRead(before, read({ entries: [], transactions: [transaction(1, 'timeout')] }), false);
  assert.notEqual(updated, before); assert.equal(updated.entries, before.entries);
  assert.equal(updated.transactions[0].status, 'timeout'); assert.equal(before.transactions[0].status, 'waiting');
});

test('responses are authoritative, bounded and isolated across sessions and record clears', () => {
  const rows = Array.from({ length: 250 }, (_, index) => transaction(index + 1));
  const before = mergeIpRead(null, read({ transactions: [...rows, { ...transaction(251), sessionId: 'foreign' }] }), true);
  assert.equal(before.transactions.length, 200); assert.equal(before.transactions[0].id, 51);
  const ended = mergeIpRead(before, read({ sessionId: 'network-b', transactions: [transaction(1)] }), false);
  assert.deepEqual(ended.transactions, []);
  const cleared = mergeIpRead(before, read({ recordEpoch: 2, entries: [], transactions: [], nextAfter: 0 }), false);
  assert.deepEqual(cleared.transactions, []); assert.deepEqual(cleared.entries, []);
  assert.equal(ipResponseRecord(before, cleared, 1), undefined);
  assert.equal(ipResponseRecord(before, ended, 1), undefined);
  assert.equal(ipResponseRecord(before, before, 2), undefined);
  assert.equal(ipResponseRecord(before, before, 1), before.entries[0]);
});

const nodes = value => !value || typeof value !== 'object' ? [] : [value, ...(value.props.children || []).flat(Infinity).flatMap(nodes)];
const text = value => typeof value === 'string' || typeof value === 'number' ? String(value) : !value || typeof value !== 'object' ? '' : value.props.children.flat(Infinity).map(text).join('');
function trafficFixture(initial, initialWidth = 720, initialDeskWidth = null) {
  let snapshot = initial, position = 0, effects = [], tree, width = initialWidth, deskWidth = initialDeskWidth;
  const slots = [], assigned = new Set(), rowIds = new Set(), focused = [];
  const observers = new Set();
  const desk = deskWidth === null ? null : {};
  const publish = observer => observer.onResize([...observer.targets].map(target => ({ target, contentRect: { width: target === desk ? deskWidth : width } })));
  const theme = { input: '', textMuted: '', button: { secondary: '' } };
  const runtime = { formatHex, serialTransactionEvidence, captureIpRecord, ipDirection, ipTransport, rowEndpoint, ipResponseRecord,
    TrafficTools:'TrafficTools', useIpHistory:()=>null, useTrafficFilter:({entries,transactions})=>({rows:entries,transactions}),
    TrafficRelation:'TrafficRelation',replyLinks, useTrafficHeight:()=>308,
    useLocale: () => 'zh-CN', tr: (value, params = {}) => value.replace(/\{(\d+)\}/g, (all, key) => params[key] ?? all),
    document: { documentElement: {} }, getComputedStyle: () => ({ fontSize: '16px' }),
    ResizeObserver: class { constructor(onResize) { this.onResize = onResize; this.targets = new Set(); } observe(target) { observers.add(this); this.targets.add(target); publish(this); } disconnect() { observers.delete(this); } },
    ChevronRight: 'icon', IpControlRecordDetail: 'IpControlRecordDetail', IpControlRecordControls: 'IpControlRecordControls', SerialTransactionsView: 'SerialTransactionsView',
    useRef: initial => slots[position++] ||= { current: initial }, useMemo: fn => fn(),
    memo: component => component, useCallback: fn => fn,
    useState(initial) { const slot = slots[position++] ||= { value: initial }; return [slot.value, value => { slot.value = typeof value === 'function' ? value(slot.value) : value; }]; },
    useLayoutEffect(fn, deps) { const slot = slots[position++] ||= {}; if (slot.deps?.length === deps.length && deps.every((value, index) => value === slot.deps[index])) return;
      slot.deps = deps; effects.push(() => { slot.cleanup?.(); slot.cleanup = fn(); }); },
    jsx(type, props, ...children) {
      if (typeof type === 'function') return type({ ...props, children });
      if (props?.['data-ip-record-id']) rowIds.add(props['data-ip-record-id']);
      if (props?.ref) {
        assigned.add(props.ref); props.ref.current = { scrollHeight: 500, scrollTop: 0, closest: () => desk,
          querySelector(selector) { const id = Number(selector.match(/"(\d+)"/)?.[1]); return rowIds.has(id) ? { scrollIntoView() {}, focus: () => focused.push(id) } : null; } };
      }
      return { type, props: { ...props, children } };
    },
  };
  const source = ['shared/useSerialRecordView.js', 'components/SerialRecordTabs.jsx', 'components/IpControlTraffic.jsx'].map(file =>
    fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function')).join('\n');
  const component = vm.runInNewContext(transformSync('IpControlTraffic.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code + '\nIpControlTraffic', runtime);
  function draw() {
    position = 0; effects = []; rowIds.clear(); for (const ref of assigned) ref.current = null; assigned.clear();
    tree = component({ theme, view: snapshot, entries: snapshot.entries, omitted: snapshot.omitted, busy: false });
    while (effects.length) effects.shift()(); return tree;
  }
  const find = (type, match = () => true) => nodes(draw()).find(node => node.type === type && match(node));
  return { draw, find, focused, update: value => { snapshot = value; }, dispose: () => slots.forEach(slot => slot.cleanup?.()),
    resize: (value, workbench = deskWidth) => { width = value; deskWidth = workbench; for (const observer of observers) publish(observer); },
    mode: label => find('button', node => text(node).startsWith(label)).props.onClick(),
    responses: () => find('SerialTransactionsView')?.props, controls: () => find('IpControlRecordControls').props };
}

test('pause retains both raw records and response state across view switches and resumes to current data', () => {
  const ui = trafficFixture(read()); ui.draw(); assert.equal(ui.responses(), undefined); ui.controls().onTogglePause();
  ui.update(read({ entries: [raw(1), raw(2)], transactions: [{ ...transaction(1, 'result'), rxRecordId: 2, resultBytes: 1, resultPreview: '08' }] }));
  ui.mode('命令响应'); assert.equal(ui.find('div', node => node.props['aria-label'] === '网络收发记录'), undefined);
  assert.equal(ui.responses().transactions[0].status, 'waiting'); assert.equal(ui.responses().entries.length, 1);
  ui.mode('原始收发'); assert.equal(ui.responses(), undefined);
  ui.mode('并排查看'); assert.equal(ui.controls().paused, true);
  ui.controls().onTogglePause(); assert.equal(ui.responses().transactions[0].status, 'result'); assert.equal(ui.responses().entries.length, 2);
  ui.dispose();
});

test('response evidence opens the exact raw record, repeat jumps refocus, and paused details keep their original scope', () => {
  const ui = trafficFixture(read({ entries: [raw(1), raw(2)], transactions: [{ ...transaction(1, 'completed'), completionRecordId: 2, rxRecordId: 2 }] }));
  ui.mode('命令响应'); const locate = ui.responses().onRecord; locate(2); ui.draw();
  assert.equal(ui.find('button', node => node.props['data-ip-record-id'] === 2).props['aria-current'], 'true');
  assert.equal(ui.responses(), undefined); assert.equal(ui.controls().paused, true); assert.equal(ui.focused.at(-1), 2);
  const count = ui.focused.length; locate(2); assert.equal(ui.focused.length, count + 1);
  ui.update(read({ entries: [raw(3)], transactions: [transaction(2)] })); ui.draw();
  ui.find('button', node => node.props['data-ip-record-id'] === 2).props.onClick({ currentTarget: { isConnected: true } });
  const detail = ui.find('IpControlRecordDetail').props.record;
  assert.equal(detail.row.id, 2); assert.equal(detail.sessionId, 'network-a'); assert.equal(detail.recordEpoch, 1);
  ui.update(read({ recordEpoch: 2, entries: [raw(2)], transactions: [transaction(2)] })); ui.draw();
  locate(2); assert.equal(ui.controls().paused, false); assert.equal(ui.focused.length, count + 1);
  assert.equal(ui.find('IpControlRecordDetail'), undefined);
  ui.dispose(); locate(1); assert.equal(ui.focused.length, count + 1);
});

test('retained raw rows reflect an updated verdict and endpoint without accepting stale detail clicks', () => {
  const row = { id: 2, at: 400, direction: 'RX', hex: 'ABCD' };
  const retained = read({ entries: [row] });
  const ui = trafficFixture(retained);
  const record = () => ui.find('button', node => node.props['data-ip-record-id'] === 2);
  const first = record();
  assert.match(text(first), /127\.0\.0\.1:8192/);
  const result = { ...transaction(1, 'matched'), writeState: 'written', rxRecordId: 2, replyCheck: { status: 'pass' } };
  ui.update({ ...retained, host: '192.0.2.1', transactions: [result] });
  assert.match(text(record()), /192\.0\.2\.1:8192/);
  assert.match(text(record()), /PASS/);
  ui.update({ ...retained, transactions: [{ ...result, replyCheck: { status: 'fail' } }] });
  assert.match(text(record()), /FAIL/);
  ui.update({ ...retained, recordEpoch: 2, entries: [{ ...row, hex: 'FEFE' }] });
  ui.draw();
  first.props.onClick({ currentTarget: {} });
  assert.equal(ui.find('IpControlRecordDetail'), undefined);
  ui.dispose();
});

test('missing raw evidence is never fabricated and UDP retains a distinct conservative ambiguity explanation', () => {
  const ui = trafficFixture(read({ mode: 'udp', entries: [raw(1)], transactions: [{ ...transaction(1, 'ambiguous'), rxRecordId: 8 }] }));
  ui.mode('命令响应');
  const before = ui.controls().paused; ui.responses().onRecord(8);
  assert.equal(ui.controls().paused, before); assert.deepEqual(ui.focused, []);
  assert.match(text(ui.draw()), /部分原始记录已移出当前缓存/);
  assert.match(ui.responses().label, /IP Control/); assert.match(ui.responses().description, /不会自动重发/);
  assert.match(ui.responses().ambiguityHelp, /复用同一远端和本地端口/);
  assert.match(ui.responses().ambiguityHelp, /更换本地端口/); assert.match(text(ui.draw()), /按数据报识别，未匹配不等于设备未执行/);
  ui.dispose();
});

test('parallel is explicit and only effective in a wide records container', () => {
  const ui = trafficFixture(read(), 559); ui.draw();
  assert.equal(ui.responses(), undefined);
  assert.equal(ui.find('button', node => text(node) === '并排查看'), undefined);
  ui.resize(560); ui.mode('并排查看'); assert.ok(ui.responses());
  assert.ok(ui.find('div', node => node.props['aria-label'] === '网络收发记录'));
  ui.resize(535); assert.equal(ui.responses(), undefined);
  assert.equal(ui.find('button', node => text(node) === '并排查看'), undefined);
  ui.mode('命令响应'); assert.ok(ui.responses());
  assert.equal(ui.find('div', node => node.props['aria-label'] === '网络收发记录'), undefined);
  ui.dispose();
});

test('a stacked desk cannot expose side-by-side even if its records span more than 35rem', () => {
  const ui = trafficFixture(read(), 564, 879);
  ui.draw(); assert.equal(ui.find('button', node => text(node) === '并排查看'), undefined);
  ui.resize(564, 880); ui.mode('并排查看'); assert.ok(ui.responses());
  ui.resize(710, 860); assert.equal(ui.responses(), undefined);
  assert.equal(ui.find('button', node => text(node) === '并排查看'), undefined);
  ui.dispose();
});
