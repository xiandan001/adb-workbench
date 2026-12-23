import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'rolldown/utils';
import * as model from '../src/shared/ipControlModel.js';
import { formatHex } from '../src/shared/serialFormat.js';

const file = name => fs.readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const storage = () => { const items = new Map(); return { items, value: null,
  getItem(key) { return items.get(key) ?? null; }, setItem(key, data) { this.value = data; items.set(key, data); } }; };
const view = (status = 'idle', sessionId = '', rest = {}) => ({ ok: true, host: '', port: 0, code: '', entries: [], nextAfter: 0, hasMore: false, status, sessionId, ...rest });
const walk = node => !node || typeof node !== 'object' ? [] : [node, ...(node.props.children || []).flat(Infinity).flatMap(walk)];
const text = node => typeof node === 'string' ? node : node && typeof node === 'object' ? node.props.children.flat(Infinity).map(text).join('') : '';
const theme = { input: '', card: '', textMuted: '', button: { primary: '', secondary: '' } };
function mount(api, saved) {
  let cursor = 0, timer, active = true; const slots = [], effects = [], cleanups = [], sentHistory = [];
  const runtime = { window: { electronAPI: api }, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, ...model, formatHex,
    readEndpoint: (_, mode) => model.readEndpoint(saved, mode), saveEndpoint: (value, _, mode) => model.saveEndpoint(value, saved, mode), useLocale: () => 'zh-CN',
    tr: (str, args = []) => str.replace(/\{(\d+)\}/g, (all, key) => args[key] ?? all), jsx: (type, props, ...children) => ({ type, props: { ...props, children } }),
    lazy: () => 'ProtocolPanel', Suspense: 'Suspense', AiContextButton:'AiContextButton', IpControlHistory: 'IpControlHistory', IpControlTraffic:'IpControlTraffic', IpControlSavedCommands:'IpControlSavedCommands',
    SerialDivider:'SerialDivider',SerialFavorites:'SerialFavorites',TimedSend:'TimedSend',
    appendIpSendHistory: value => sentHistory.push({...value}), requestAnimationFrame: () => 1,
    setInterval(fn) { timer = fn; return 1; }, clearInterval() {},
    useEffect(fn, deps = []) { const i = cursor++; if (!slots[i] || deps.some((value, index) => value !== slots[i][index])) { slots[i] = deps; effects.push(fn); } },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial }; },
    useId() { return 'ip-tools-' + cursor++; }, Fragment: 'fragment',
    useMemo(fn) { return fn(); },
    useState(initial) { const i = cursor++; const slot = slots[i] ||= { value: typeof initial === 'function' ? initial() : initial };
      return [slot.value, value => { slot.value = typeof value === 'function' ? value(slot.value) : value; }]; },
  };
  for (const name of ['ArrowDownLeft', 'ArrowUpRight', 'ChevronDown', 'CircleAlert', 'Code2', 'Info', 'Loader2', 'Network', 'Plug', 'Send', 'Star', 'Unplug']) runtime[name] = 'icon';
  const compile = name => {
    const source = file('components/' + name + '.jsx').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
    return vm.runInNewContext('(function(){' + transformSync(name+'.jsx',source,{jsx:{runtime:'classic',pragma:'jsx',pragmaFrag:'Fragment'}}).code+';return '+name+';})()',runtime);
  };
  runtime.IpControlComposer = compile('IpControlComposer');
  const jsx = runtime.jsx; runtime.jsx = (type, props, ...children) => type === runtime.IpControlComposer ? type(props) : jsx(type, props, ...children);
  const fn = compile('IpControlPanel');
  const tree = () => { cursor = 0; const root = fn({ theme, isDark: false, active }); while (effects.length) cleanups.push(effects.shift()()); return root; };
  const find = (type, predicate = () => true) => walk(tree()).find(node => node.type === type && predicate(node));
  const button = label => find('button', node => (node.props['aria-label'] || text(node)) === label);
  const submit = () => find('form').props.onSubmit({ preventDefault() {} });
  const drain = () => new Promise(resolve => setImmediate(resolve));
  return { tree, find, button, submit, drain, sentHistory, poll: () => timer(), setActive(value) { active = value; tree(); },
    dispose() { cleanups.forEach(fn => { if (typeof fn === 'function') fn(); }); } };
}

test('an inactive IP view stops polling and retains its editor; returning refreshes without sending', async () => {
  let reads = 0, sends = 0;
  const ui = mount({ ipControlRead: async () => { reads++; return view('connected', 'retained', {mode:'tcp-client',host:'192.0.2.10',port:8192}); },
    ipControlSend: async () => { sends++; return { ok: true }; } }, storage());
  ui.tree(); await ui.drain();
  ui.find('textarea').props.onChange({ target: { value: '00 FF' } });
  ui.setActive(false); const before = reads;
  await ui.poll(); assert.equal(reads, before); assert.equal(ui.button('发送').props.disabled, true);
  ui.setActive(true); await ui.drain();
  assert.equal(reads, before + 1); assert.equal(ui.find('textarea').props.value, '00 FF'); assert.equal(sends, 0);
  ui.dispose();
});

test('AI preparation references only the displayed IP session, never the COM session or editable endpoint', async () => {
  let state = view();
  const ui = mount({ ipControlRead: async () => state }, storage());
  const actionNode = () => ui.find('IpControlTraffic').props.extraActions;
  ui.tree(); await ui.drain();
  assert.equal(actionNode().props.disabled, true);
  state = view('idle', 'captured-session', { entries: [{ id: 1, hex: '00FF', direction: 'RX', at: 1 }], nextAfter: 1 });
  await ui.poll(); await ui.drain();
  const action = actionNode().props;
  assert.equal(action.disabled, false);
  assert.deepEqual(JSON.parse(JSON.stringify(action.context)), { reference: { kind:'ip-control', sessionId:'captured-session' } });
  ui.button('UDP').props.onClick();
  assert.equal(actionNode().props.disabled, true); ui.dispose();
});

test('numeric endpoints, byte count and endpoint-only persistence preserve input boundaries', () => {
  const s = storage(); assert.deepEqual(model.readEndpoint(s), { host: '172.20.74.227', port: '8192' });
  for (const host of ['172.20.74.227', '::1', '2001:db8::1']) assert.equal(model.validateEndpoint(host, '8192'), '');
  for (const host of ['999.1.0.1', '010.1.2.3', '127.1', 'server.local', 'http://10.0.0.1', '10.0.0.1:123', '[::1]', '::zz']) assert.equal(model.validateEndpoint(host, 8192), 'INVALID_IP');
  for (const port of ['', '0', '123a', '65536', '123456', '1e2', '1.0']) assert.equal(model.validateEndpoint('10.0.0.1', port), 'INVALID_PORT');
  assert.equal(model.saveEndpoint({ host: ' 192.0.2.1 ', port: '8192', draft: 'PRIVATE' }, s), true);
  assert.deepEqual(model.readEndpoint(s), { host: '192.0.2.1', port: '8192' }); assert.doesNotMatch(s.value, /draft|PRIVATE|connect/i);
  assert.deepEqual(model.inspectHex('0001 FF\r\n0A'), { bytes: 4, code: '' });
  for (const hex of ['0', '0 0', '0xFF', '0A,FF', 'FF GG']) assert.equal(model.inspectHex(hex).code, 'INVALID_HEX');
  assert.equal(model.inspectHex('ab'.repeat(65536)).bytes, 65536); assert.equal(model.inspectHex('ab'.repeat(65537)).code, 'SEND_TOO_LARGE');
});

test('the IP protocol shortcut stays visible outside the command fold and only fills the draft', async () => {
  const calls = [];
  const ui = mount({ ipControlRead: async () => view(),
    ipControlConnect: async () => { calls.push('connect'); return { ok: true }; },
    ipControlSend: async () => { calls.push('send'); return { ok: true }; },
  }, storage());
  const inspect = expanded => {
    const nodes = walk(ui.tree());
    const shortcuts = nodes.filter(node => node.type === 'button' && text(node) === 'RS232 协议面板');
    assert.equal(shortcuts.length, 1);
    const fold = nodes.find(node => node.props.id && Object.hasOwn(node.props, 'hidden') && walk(node).some(child => child.type === 'IpControlSavedCommands'));
    const actions = nodes.find(node => Object.hasOwn(node.props, 'data-serial-send-actions'));
    assert.ok(fold && actions);
    assert.equal(fold.props.hidden, !expanded);
    assert.equal(walk(fold).includes(shortcuts[0]), false);
    assert.ok(nodes.indexOf(shortcuts[0]) < nodes.indexOf(actions));
    assert.equal(ui.button('命令工具').props['aria-expanded'], expanded);
  };
  ui.tree(); await ui.drain();
  inspect(false);
  ui.button('RS232 协议面板').props.onClick();
  assert.deepEqual(calls, []);
  assert.equal(ui.find('ProtocolPanel').props.onUse({ hex: '00 FF 08' }), true);
  assert.equal(ui.find('textarea').props.value, '00 FF 08');
  assert.equal(ui.find('ProtocolPanel'), undefined);
  assert.equal(ui.button('发送').props.disabled, true);
  ui.button('命令工具').props.onClick(); inspect(true);
  ui.button('命令工具').props.onClick(); inspect(false);
  assert.deepEqual(calls, []);
  ui.dispose();
});

test('IP reconnect explicitly opted in, retrying never enables send, disconnect cancels', async () => {
  const calls=[]; let state=view();
  const ui=mount({ipControlRead:async()=>state,ipControlConnect:async target=>{
    calls.push(target.autoReconnect);
    state=view('error','retained',{...target,reconnecting:true,reconnectAttempt:2});
    return {ok:true};
  },ipControlDisconnect:async ({sessionId})=>{calls.push(sessionId);return {ok:true};}},storage());
  ui.tree(); await ui.drain();
  assert.equal(ui.button('自动重连').props['aria-checked'],false);
  ui.button('自动重连').props.onClick();
  assert.deepEqual(calls,[]);
  ui.submit(); await ui.drain();
  assert.equal(ui.button('发送').props.disabled,true);
  ui.button('停止重连').props.onClick();await ui.drain();
  assert.deepEqual(calls,[true,'retained']);ui.dispose();
});

test('actual controls: no auto-connect; validate, refuse, retry, fill without sending, explicit exact-session send', async () => {
  const saved = storage(), calls = []; let state = view(), fail = true;
  const ui = mount({ ipControlRead: async () => state, ipControlConnect: async ({ host, port }) => {
    calls.push(['connect', host, port]); state = view(fail ? 'error' : 'connected', fail ? 'old' : 'new', { code: fail ? 'REFUSED' : '', host, port }); return fail ? { ok: false, code: 'REFUSED' } : { ok: true };
  }, ipControlSend: async ({ sessionId, hex }) => { calls.push(['send', sessionId, hex]); return { ok: true }; } }, saved);
  ui.tree(); await ui.drain(); assert.deepEqual(calls, []);
  const port = () => ui.find('input', node => node.props.inputMode === 'numeric');
  port().props.onChange({ target: { value: '65536' } }); ui.submit(); assert.equal(port().props['aria-invalid'], true); assert.deepEqual(calls, []);
  port().props.onChange({ target: { value: '8192' } }); ui.submit(); await ui.drain();
  assert.match(text(ui.find('p', n => n.props.role === 'alert')), /拒绝/); assert.equal(port().props.value, '8192'); assert.equal(port().props.disabled, false);
  fail = false; ui.submit(); await ui.drain(); assert.ok(ui.button('断开连接')); assert.equal(port().props.disabled, true);
  assert.equal(ui.button('命令工具').props['aria-expanded'], false);
  ui.button('RS232 协议面板').props.onClick(); assert.equal(ui.find('ProtocolPanel').props.onUse({ hex: '00 FF 08' }), true);
  assert.equal(ui.find('textarea').props.value, '00 FF 08'); assert.equal(calls.length, 2);
  ui.button('发送').props.onClick(); await ui.drain(); assert.deepEqual(calls.at(-1), ['send', 'new', '00 FF 08']);
  assert.deepEqual(ui.sentHistory, [{mode:'tcp-client',host:'172.20.74.227',port:8192,hex:'00 FF 08'}]);
  ui.dispose();
});

test('pending connection is cancellable and subsequent settlement cannot repaint the UI with an old error', async () => {
  const calls = [], flight = deferred(); let state = view();
  const ui = mount({ ipControlRead: async () => state, ipControlConnect() { state = view('connecting', 'pid', { host: '172.20.74.227', port: 8192 }); return flight.promise; },
    async ipControlDisconnect({ sessionId }) { calls.push(sessionId); state = view('idle', 'pid'); return { ok: true }; } }, storage());
  ui.tree(); await ui.drain(); ui.submit(); await ui.poll();
  const cancel = ui.button('取消连接'); assert.equal(cancel.props.disabled, false); cancel.props.onClick(); await ui.drain();
  flight.resolve({ ok: false, code: 'REFUSED' }); await ui.drain(); assert.deepEqual(calls, ['pid']); assert.ok(ui.button('连接')); assert.equal(ui.find('p', n => n.props.role === 'alert'), undefined);
  ui.dispose();
});

test('display is bounded, avoids duplicates and does not mix session bytes', () => {
  let current = model.mergeIpRead(null, view('connected', 'one', { entries: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, hex: '00' })), nextAfter: 100 }), true);
  current = model.mergeIpRead(current, view('connected', 'one', { entries: [{ id: 100, hex: '00' }, { id: 101, hex: '01' }], nextAfter: 101 }), false);
  assert.equal(current.entries.length, 100); assert.equal(current.entries[0].id, 2); assert.equal(current.omitted, true);
  current = model.mergeIpRead(current, view('connected', 'two', { entries: [{ id: 1, hex: 'FF' }], nextAfter: 1 }), false); assert.deepEqual(current.entries, [{ id: 1, hex: 'FF' }]); assert.equal(current.omitted, false);
});

test('clearing an epoch drops the paused/detail owner and fences a pending read without losing immediate RX', async () => {
  const before = view('connected','session',{recordEpoch:5, entries:[{id:1,hex:'AA'}], nextAfter:1});
  const after = view('connected','session',{recordEpoch:6, entries:[{id:1,hex:'BB'}], nextAfter:1});
  const stale = deferred(), calls = [];
  const ui = mount({ ipControlRead: async args => { calls.push({...args}); return calls.length === 1 ? before : calls.length === 2 ? stale.promise : after; } }, storage());
  ui.tree(); await ui.drain(); const old = ui.find('IpControlTraffic');
  const pending = ui.poll(); old.props.onCleared({sessionId:'session',recordEpoch:5},6);
  await ui.drain(); stale.resolve(before); await pending;
  const cleared = ui.find('IpControlTraffic');
  assert.notEqual(cleared.props.key,old.props.key);
  assert.deepEqual(cleared.props.entries.map(row=>row.hex), ['BB']);
  assert.deepEqual(calls, [{},{after:1,sessionId:'session',recordEpoch:5},{after:0,sessionId:'session',recordEpoch:6}]);
  old.props.onCleared({sessionId:'session',recordEpoch:5},6);
  assert.equal(calls.length,3); ui.dispose();
});

test('an epoch changed outside this panel also resets old traffic and omission counters even if row IDs repeat', () => {
  const prior = view('idle','s',{recordEpoch:1, entries:[{id:1,hex:'01'}],omitted:true});
  const next = view('idle','s',{recordEpoch:2, entries:[{id:1,hex:'02'}],nextAfter:1});
  const result = model.mergeIpRead(prior,next,false);
  assert.deepEqual(result.entries,[{id:1,hex:'02'}]); assert.equal(result.omitted,false);
});

test('each mode remembers valid inputs on blur without network I/O or saving drafts or invalid edits', async () => {
  const saved = storage(), calls = [];
  saved.setItem('adb-workbench.ip-control.endpoint.v1', '{"version":1,"host":"192.0.2.8","port":8432}');
  const api = { ipControlRead: async () => view(), ipControlConnect: req => calls.push(req) };
  const ui = mount(api, saved); ui.tree(); await ui.drain();
  const host = () => ui.find('input', node => !node.props.inputMode);
  assert.equal(host().props.value, '192.0.2.8'); assert.equal(ui.button('TCP Client').props['aria-pressed'], true);
  ui.button('TCP Server').props.onClick(); assert.equal(host().props.value, '127.0.0.1');
  host().props.onChange({target:{value:'192.0.2.7'}}); host().props.onBlur();
  host().props.onChange({target:{value:'invalid'}}); host().props.onBlur();
  ui.button('UDP').props.onClick(); assert.equal(host().props.value, '172.20.74.227');
  const local = () => ui.find('input', n => n.props.placeholder === '0');
  local().props.onChange({ target: { value: '9010' } }); local().props.onBlur();
  assert.deepEqual(model.readEndpoint(saved, 'tcp-server'), {host:'192.0.2.7', port:'8192'});
  assert.deepEqual(model.readEndpoint(saved, 'udp'), {host:'172.20.74.227',port:'8192', localPort:'9010'});
  assert.deepEqual(model.readEndpoint(saved), {host:'192.0.2.8',port:'8432'});
  assert.deepEqual(calls, []); ui.dispose();
  const reopened = mount(api, saved); reopened.tree(); await reopened.drain();
  const reopenedHost = () => reopened.find('input', node => !node.props.inputMode).props.value;
  assert.equal(reopened.button('TCP Client').props['aria-pressed'], true); assert.equal(reopenedHost(), '192.0.2.8');
  reopened.button('TCP Server').props.onClick(); assert.equal(reopenedHost(), '192.0.2.7');
  reopened.button('UDP').props.onClick(); assert.equal(reopened.find('input', n => n.props.placeholder === '0').props.value,'9010');
  assert.deepEqual(calls, []); reopened.dispose();
});

test('server listens only on explicit submit, waits for peer and binds writes to the currently observed peer', async () => {
  const calls = []; let state = view();
  const ui = mount({ ipControlRead: async () => state,
    ipControlConnect: async args => { calls.push({...args}); state = view('listening', 's', { ...args }); return {ok:true}; },
    ipControlSend: async req => { calls.push({...req}); return {ok:true}; },
    ipControlDisconnect: async req => { calls.push({...req}); state = {...state,status:'idle'}; return {ok:true}; },
  }, storage());
  ui.tree(); await ui.drain(); ui.button('TCP Server').props.onClick(); assert.ok(ui.button('开始监听'));
  assert.deepEqual(calls, []); ui.submit(); await ui.drain();
  assert.deepEqual(calls[0], { mode:'tcp-server',host:'127.0.0.1',port:8192 });
  assert.match(text(ui.tree()), /等待客户端/); ui.find('textarea').props.onChange({target:{value:'F0 00'}});
  assert.equal(ui.button('发送').props.disabled,true); assert.equal(ui.button('UDP').props.disabled,true);
  state = { ...state, status:'connected',peerId:'one',peerHost:'192.0.2.10',peerPort:34901 }; await ui.poll();
  assert.match(text(ui.tree()), /192\.0\.2\.10:34901/); ui.button('发送').props.onClick(); await ui.drain();
  assert.deepEqual(calls[1], {sessionId:'s',peerId:'one',hex:'F0 00'});
  state = { ...state, peerId:'two',peerPort:34902 }; await ui.poll(); ui.button('发送').props.onClick(); await ui.drain();
  assert.equal(calls[2].peerId,'two'); ui.button('停止监听').props.onClick(); await ui.drain(); assert.equal(calls[3].sessionId,'s');
  assert.deepEqual(ui.sentHistory.map(item=>item.port),[34901,34902]);
  ui.dispose();
});

test('UDP local port and datagram limits are checked before sending; ready does not claim peer is connected', async () => {
  const calls = []; let state = view();
  const ui = mount({ ipControlRead: async () => state, ipControlConnect: async args => {
    calls.push({...args}); state=view('ready','udp-session',{...args,localPort:42019}); return {ok:true};
  }, ipControlSend: async req => { calls.push({...req}); return {ok:true}; } }, storage());
  ui.tree(); await ui.drain(); ui.button('UDP').props.onClick();
  const local = () => ui.find('input', n => n.props.placeholder === '0');
  local().props.onChange({target:{value:'99999'}}); ui.submit(); assert.equal(local().props['aria-invalid'],true); assert.deepEqual(calls,[]);
  local().props.onChange({target:{value:''}}); ui.submit(); await ui.drain();
  assert.deepEqual(calls[0],{mode:'udp',host:'172.20.74.227',port:8192,localPort:0});
  assert.equal(local().props.value,'42019'); assert.equal(text(ui.find('span',n=>n.props.role==='status')),'UDP 就绪');
  ui.find('textarea').props.onChange({target:{value:'ff'.repeat(65508)}}); assert.equal(ui.button('发送').props.disabled,true); assert.match(text(ui.tree()), /65507/);
  ui.find('textarea').props.onChange({target:{value:'00FF'}}); ui.button('发送').props.onClick(); await ui.drain();
  assert.deepEqual(calls[1],{sessionId:'udp-session',hex:'00FF'}); assert.equal(model.inspectHex('ff'.repeat(65507),'udp').code,''); ui.dispose();
});

test('history activation starts the explicit saved endpoint once, switches the form without stale state and never sends', async () => {
  const entry={id:'u',mode:'udp',host:'192.0.2.19',port:6031,localPort:2001,lastSuccessAt:Date.now()}; const calls=[], sent=[], opening=deferred();
  let state=view();
  const ui=mount({ipControlRead:async()=>state,ipControlConnect:req=>{calls.push({...req});return opening.promise;},ipControlSend:req=>sent.push(req)},storage());
  ui.tree();await ui.drain();
  const start=ui.find('IpControlHistory').props.onConnect;
  assert.equal(start(entry),true);assert.equal(start(entry),false);assert.equal(ui.button('UDP').props['aria-pressed'],true);
  assert.equal(ui.find('input', n=>!n.props.inputMode).props.value,entry.host);assert.equal(ui.find('input', n=>n.props.inputMode==='numeric' && n.props.placeholder!=='0').props.value,'6031');
  state=view('connected','active',{mode:'tcp-client',host:'192.0.2.99',port:8123,historyRevision:3});await ui.poll();
  opening.resolve({ok:true});await ui.drain();
  assert.equal(ui.find('IpControlHistory').props.locked,true);assert.equal(ui.find('IpControlHistory').props.revision,3);assert.equal(ui.find('IpControlHistory').props.onConnect(entry),false);
  assert.equal(ui.find('input', n=>!n.props.inputMode).props.value,'192.0.2.99'); assert.deepEqual(calls,[{mode:'udp',host:entry.host,port:6031,localPort:2001}]);assert.deepEqual(sent,[]);ui.dispose();
});

test('response desk puts sender before records for narrow screens; fill never sends and failed writes stay out of history', async () => {
  const calls=[], saved=storage(), state=view('connected','s',{mode:'tcp-client',host:'192.0.2.11',port:8192});
  const ui=mount({ipControlRead:async()=>state,ipControlSend:async req=>{calls.push({...req});return {ok:false,code:'RESET'};}},saved);
  ui.tree();await ui.drain();const nodes=walk(ui.tree());assert.ok(nodes.findIndex(n=>n.type==='textarea')<nodes.findIndex(n=>n.type==='IpControlTraffic'));
  assert.ok(nodes.some(node=>node.props.className === 'serial-desk-layout'));
  ui.find('textarea').props.onChange({target:{value:'00ff0a'}});ui.button('整理 HEX').props.onClick();assert.equal(ui.find('textarea').props.value,'00 FF 0A');
  assert.equal(ui.find('details', node => node.props['aria-label'] === '实际发送字节预览').props.open, undefined);
  ui.button('清空输入').props.onClick();assert.equal(ui.find('textarea').props.value,'');ui.find('IpControlSavedCommands').props.onFill('0DFF');
  assert.equal(ui.find('textarea').props.value,'0D FF');assert.deepEqual(calls,[]);
  ui.find('textarea').props.onKeyDown({ctrlKey:true,key:'Enter',isComposing:true});assert.deepEqual(calls,[]);
  ui.button('发送').props.onClick();await ui.drain();assert.equal(calls.length,1);assert.deepEqual(ui.sentHistory,[]);ui.dispose();
});
