import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { transformSync } from 'rolldown/utils';
import * as helpers from '../src/shared/activityDismissals.js';
import { subscribeTaskState } from '../src/shared/taskStateFeed.js';
import { activityPresentation } from '../src/shared/activityPresentation.js';
import { connectionTarget } from '../src/shared/deviceDiscovery.js';

const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)];
const text = tree => typeof tree === 'string' || typeof tree === 'number' ? String(tree) : !tree || typeof tree !== 'object' ? '' : [tree.props?.children].flat(Infinity).map(text).join(' ');
const button = (h, label) => nodes(h.tree()).find(node => node.type === 'button' && (node.props['aria-label'] === label || text(node).trim() === label || label === '后台活动' && text(node).includes(label)));
const theme = { card: '', text: '', textMuted: '', input: '', button: { primary: '', secondary: '' } };
function environment({ registry = [], activeTasks = [], history = [], activeGuards = [], guards = [], recordings = [], legacy = [], values = new Map(), hashFailure = false, api = {} } = {}) {
  const writes = [], forbidden = [], subscribers = new Map(), focus = [], timers = new Set();
  const storage = { fail: false, getItem: key => values.get(key) ?? null, setItem(key, value) { if (this.fail) throw Error('quota'); writes.push({ key, value }); values.set(key, value); } };
  const document = { body: {}, activeElement: null }; document.activeElement = document.body;
  let cursor = 0, changed = true, tree, effects = [], props = { theme, tasks: legacy, onOpen: () => forbidden.push('navigate') }; const slots = [], elements = new Map();
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const subscribe = name => callback => { subscribers.set(name, callback); return () => subscribers.delete(name); };
  const runtime = { console, document, activityPresentation, subscribeTaskState, connectionTarget, ChoiceMenu:'select', ...helpers, running: helpers.activityRunning, crypto: webcrypto, SidebarConnectionStatus: 'SidebarConnectionStatus', WorkbenchSidebarButton: 'SidebarTrigger',
    readActivityDismissals: () => helpers.readActivityDismissals(storage), recordActivityDismissals: rows => helpers.recordActivityDismissals(rows, storage), prepareActivityItems: (rows, tracker) => hashFailure ? Promise.reject(Error('Synthetic hash failure')) : helpers.prepareActivityItems(rows, tracker, webcrypto),
    tr: (value, args = {}) => value.replace(/\{(\d+)\}/g, (all, key) => args[key] ?? all), useLocale: () => 'zh-CN',
    jsx: (type, props, ...children) => type === 'SidebarTrigger'
      ? { type: 'button', props: { ...props, 'aria-label': props.label, children } } : { type, props: { ...props, children } },
    window: { electronAPI: { workbenchActivityList: async () => ({ items: registry, olderCount: 7 }), taskState: async () => ({ activeTasks, history }), deviceGuardState: async () => ({ activeGuards, history: guards }), recordingSessionsList: async () => ({ sessions: recordings }),
      ...api, onWorkbenchActivity: subscribe('registry'), onTaskCenterUpdate: subscribe('tasks'), onDeviceGuardUpdate: subscribe('guards'), onRecordingState: subscribe('recordings'),
      workbenchActivityCancel: async value => { forbidden.push({ method: 'cancel', value }); return { ok: true }; }, workbenchActivityDismiss: async () => { forbidden.push('backend-dismiss'); return { ok: true }; }, serialConnect: () => forbidden.push('connect'), artifactsDelete: () => forbidden.push('delete') } },
    useState(initial) { const index = cursor++; if (!slots[index]) { const slot = { value: typeof initial === 'function' ? initial() : initial }; slot.set = update => { slot.value = typeof update === 'function' ? update(slot.value) : update; changed = true; }; slots[index] = slot; } return [slots[index].value, slots[index].set]; },
    useRef(value) { const index = cursor++; return slots[index] || (slots[index] = { current: value }); },
    useMemo(callback, deps) { const index = cursor++, previous = slots[index]; if (previous && same(previous.deps, deps)) return previous.value; const value = callback(); slots[index] = { deps, value }; return value; },
    useEffect(callback, deps) { const index = cursor++, previous = slots[index] || (slots[index] = {}); if (same(previous.deps, deps)) return; previous.deps = deps; effects.push(() => { previous.cleanup?.(); previous.cleanup = callback(); }); },
    setInterval(callback, delay) { const id = setInterval(callback, delay); timers.add(id); return id; }, clearInterval,
    requestAnimationFrame(callback) { const id = setTimeout(() => callback(0), 0); timers.add(id); return id; }, cancelAnimationFrame: clearTimeout,
  };
  for (const name of ['Activity', 'CheckCircle2', 'CircleAlert', 'Loader2', 'Sparkles', 'Square', 'X']) runtime[name] = 'icon';
  const source = fs.readFileSync(new URL('../src/components/WorkbenchActivity.jsx', import.meta.url), 'utf8').replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
  const Component = vm.runInNewContext('(function(){' + transformSync('WorkbenchActivity.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } }).code + ';return WorkbenchActivity;})()', runtime);
  const render = () => { cursor = 0; const previousElements = new Set(elements.values()); tree = Component(props); for (const node of nodes(tree)) if (node.props.ref) { const ref = node.props.ref; if (!ref.current) { const element = { isConnected: true, focus() { document.activeElement = element; focus.push(node.props['aria-label'] || text(node)); }, showModal() { this.open = true; }, close() { this.open = false; }, contains(element) { return [...elements.values()].includes(element); } }; ref.current = element; elements.set(ref, element); } previousElements.delete(ref.current); } for (const value of previousElements) { value.isConnected = false; if (document.activeElement === value) document.activeElement = document.body; } };
  const drain = async () => { for (let index = 0; index < 40; index++) { changed = false; render(); for (const effect of effects.splice(0)) effect(); await pause(); if (!changed) { await pause(); if (!changed) return; } } throw Error('Activity fixture did not settle'); };
  return { tree: () => tree, drain, storage, values, writes, forbidden, document, focus, emit(name, value) { subscribers.get(name)?.(value); }, setProps(next) { props = { ...props, ...next }; }, dispose() { for (const slot of slots) slot?.cleanup?.(); for (const timer of timers) { clearTimeout(timer); clearInterval(timer); } } };
}
const rows = h => nodes(h.tree()).filter(node => node.props?.['data-activity-id']);

test('filtering history is read-only; mirror retry requires confirmation and rejects a reconnected device', async t => {
  const device={id:'A',generation:3,transportId:'4',serverSession:'session',status:'device'};
  const registry=['ide','mirror','logs','performance'].map((kind,index)=>({kind,id:kind,title:kind,
    target:{id:kind,page:'devices',generation:3},deviceId:'A',status:index===3?'running':'failed',updatedAt:100+index}));
  const h=environment({registry}), calls=[];
  t.after(h.dispose);
  h.setProps({devices:[device],onRetryMirror:(id,opts)=>calls.push({id,binding:opts.binding})});
  await h.drain();
  const click=async label=>{await button(h,label).props.onClick();await h.drain();};
  await click('后台活动'); await click('历史记录');
  assert.equal(rows(h).length,3);
  nodes(h.tree()).find(node=>node.type==='select').props.onChange({target:{value:'mirror'}});
  await h.drain();
  assert.equal(rows(h).length,1);
  await click('前往重试');
  assert.equal(calls.length,0);
  h.setProps({devices:[{...device,generation:4}]});await h.drain();
  await click('确认重试');
  assert.match(text(h.tree()),/设备连接已变化/);
  assert.equal(calls.length,0);
  h.setProps({devices:[device]});await h.drain();
  await click('前往重试'); await click('确认重试');
  assert.deepEqual(calls,[{id:'A',binding:connectionTarget(device)}]);
  assert.deepEqual(h.forbidden,[]);
});

test('transfer retries show the live target and only send its ID after review', async t => {
  const calls=[];
  const h=environment({registry:[{id:'event',kind:'transfer',title:'send',status:'failed',
    target:{id:'transfer-id',page:'ssh'}}],api:{
    sshSnapshot:async()=>({success:true,sessions:[{id:'S',host:'qa.host',status:'connected'}],
      transfers:[{id:'transfer-id',sessionId:'S',canClear:true,status:'failed',source:'from',target:'to'}]}),
    sshRetryTransfer:async input=>{calls.push(input.transferId);return {success:true};},
  }});
  t.after(h.dispose);
  await h.drain();
  for(const label of ['后台活动','重试传输']){await button(h,label).props.onClick();await h.drain();}
  assert.match(text(h.tree()),/qa.host/);
  assert.equal(calls.length,0);
  await button(h,'确认重试').props.onClick();await h.drain();
  assert.deepEqual(calls,['transfer-id']);
});

test('log retry prepares the original buffers without replacing a document; sampling confirms the interval and binding',async t=>{
  const calls=[], device={id:'A',status:'device',generation:1,transportId:'2',serverSession:'main'};
  const h=environment({api:{
    perfStart:async input=>{calls.push(structuredClone(input));return {ok:true};},
    logAnalyzerOpen:async input=>{calls.push(structuredClone(input));return {ok:true};},
  }});
  t.after(h.dispose); h.setProps({devices:[device]});await h.drain();
  const click=async label=>{await button(h,label).props.onClick();await h.drain();};
  const load=async(kind,settings)=>{
    h.emit('registry',{items:[{id:kind,kind,status:'failed',title:kind,deviceId:'A',target:{generation:1,...settings}}]});
    await h.drain();await click('后台活动');await click('前往重试');
  };
  await load('logs',{buffers:['main','events']});
  assert.deepEqual(calls,[{deviceId:'A',worksetLogs:{deviceId:'A',buffers:['main','events'],filter:{}}}]);
  await load('performance',{intervalMs:5000,includeProcesses:false});
  assert.equal(calls.length,1);
  await click('确认重试');
  assert.deepEqual(calls.at(-1),{deviceId:'A',binding:connectionTarget(device),intervalMs:5000,includeProcesses:false});
});

test('the AI shortcut follows live progress, opens the right case and keeps activity controls separate', async t => {
  const target = { page: 'ai-workspace', id: 'analysis-case', deviceId: 'qa-device' };
  const activity = { id: 'run', kind: 'ai', title: 'AI 分析', target, status: 'running', canCancel: true, startedAt: 10 };
  const e = environment(), opened = [];
  t.after(e.dispose);
  e.setProps({ onOpen: (...args) => opened.push(args) });
  await e.drain();
  const shortcut = () => nodes(e.tree()).find(node => node.props?.['data-ai-activity-return']);
  const push = async item => { e.emit('registry', { items: [item] }); await e.drain(); };
  await push(activity);
  assert.equal(shortcut(), undefined);
  const update = (phase, currentBatch, completedBatches, stage) => push({ ...activity, stage,
    batchProgress: { phase, currentBatch, totalBatches: 10, completedBatches }, progress: completedBatches * 10 });
  await update('analyzing', 2, 1, '正在分析第 2 批，共 10 批');
  assert.equal(shortcut().props['data-ai-activity-return'], target.id);
  assert.match(text(shortcut()), /AI 分析.*2\/10 批/);
  assert.ok(nodes(shortcut()).some(node => node.props.style?.transform === 'scaleX(0.1)'));
  shortcut().props.onClick();
  assert.deepEqual(opened, [['ai-workspace', target.deviceId, target.id]]);
  await update('summarizing', 5, 5, '正在汇总阶段结果');
  assert.match(text(shortcut()), /阶段汇总.*5\/10 批/);
  e.setProps({ rail: true });
  await e.drain();
  assert.match(text(shortcut()), /5\/10/);
  assert.match(shortcut().props.label, /返回 AI 分析.*正在汇总阶段结果/);
  nodes(e.tree()).find(node => node.type === 'button' && node.props['aria-label']?.startsWith('后台活动 · ')).props.onClick();
  await e.drain();
  assert.equal(opened.length, 1);
  assert.equal(rows(e).length, 1);
  assert.ok(button(e, '取消活动'));
  await update('finalizing', 10, 10, '正在生成最终汇总');
  const rowButton = () => nodes(rows(e)[0]).find(node => node.type === 'button' && text(node).includes('AI 分析'));
  assert.match(text(rowButton()), /正在生成最终汇总/);
  rowButton().props.onClick();
  assert.deepEqual(opened[1], ['ai-workspace', target.deviceId, target.id]);
  e.setProps({ rail: false });
  await update('validating', 10, 10, '正在校验分析结果');
  assert.match(text(shortcut()), /校验中.*10\/10 批/);
  await push({ ...activity, status: 'completed', canCancel: false, target: { ...target, turnId: 'response' }, stage: '正在校验分析结果' });
  assert.equal(shortcut(), undefined);
  button(e, '后台活动').props.onClick();
  await e.drain();
  assert.doesNotMatch(text(rows(e)[0]), /正在校验分析结果/);
  rowButton().props.onClick();
  assert.deepEqual(opened[2], ['ai-workspace', target.deviceId, target.id, 'response']);
  assert.deepEqual(e.forbidden, []);
});

test('the icon-only background activity trigger retains its accessible label and opens the original panel', async t => {
  const evidence = environment({ history: [{ id: 'fixture', scriptName: 'Fixture task', status: 'success', startedAt: 1, endedAt: 2 }] });
  t.after(evidence.dispose);
  evidence.setProps({ rail: true });
  await evidence.drain();
  const trigger = nodes(evidence.tree()).find(node => node.type === 'button' && node.props['aria-label']?.startsWith('后台活动 · '));
  assert.ok(trigger);
  assert.equal(trigger.props.showHint, true);
  trigger.props.onClick();
  await evidence.drain();
  assert.equal(rows(evidence).length, 1);
  assert.deepEqual(evidence.forbidden, []);
});

test('actual custom dialog clear-all removes every ended source including below the visible cap, without cancelling active or late work', async t => {
  const e = environment({ history: Array.from({ length: 90 }, (_, index) => ({ id: 'done-' + index, scriptName: 'Ended ' + index, status: 'success', startedAt: 1, endedAt: 10 + index })), activeTasks: [{ id: 'active', scriptName: 'Active unknown', status: 'future-active', startedAt: 200 }] }); t.after(e.dispose); await e.drain();
  button(e, '后台活动').props.onClick(); await e.drain(); const clear = button(e, '清除已结束记录'); assert.ok(clear); assert.equal(clear.props.disabled, false); assert.equal(rows(e).length, 60);
  e.document.activeElement = e.document.body; await clear.props.onClick(); await e.drain(); assert.equal(rows(e).length, 1); assert.match(text(e.tree()), /Active unknown/); assert.equal(helpers.readActivityDismissals(e.storage).entries.length, 90); assert.deepEqual(e.forbidden, []); assert.notEqual(e.document.activeElement, e.document.body);
  e.emit('tasks', { activeTasks: [], history: [{ id: 'active', scriptName: 'Late completion', status: 'success', startedAt: 200, endedAt: 300 }] }); await e.drain(); assert.equal(rows(e).length, 1); assert.match(text(e.tree()), /Late completion/); assert.deepEqual(e.forbidden, []);
});

test('actual single-remove saves before hiding; quota/corrupt failures retain rows and reload keeps successful removals', async t => {
  const input = { guards: [{ id: 'g', status: 'unknown-old', startedAt: 1, endedAt: 2 }], recordings: [{ id: 'r', status: 'saved', startedAt: 1, endedAt: 3 }], legacy: [{ id: 'legacy', key: 'inspection', tab: 'devices', title: 'Legacy', status: 'success', startedAt: 1, endedAt: 4 }] };
  const e = environment(input); t.after(e.dispose); await e.drain(); button(e, '后台活动').props.onClick(); await e.drain(); assert.equal(rows(e).length, 3); assert.equal(nodes(e.tree()).filter(node => node.type === 'button' && node.props['aria-label'] === '移除活动记录').length, 3);
  e.storage.fail = true; await button(e, '移除活动记录').props.onClick(); await e.drain(); assert.equal(rows(e).length, 3); assert.match(text(e.tree()), /未能移除/); assert.equal(e.writes.length, 0);
  e.storage.fail = false; await button(e, '移除活动记录').props.onClick(); await e.drain(); assert.equal(rows(e).length, 2); assert.equal(e.writes.length, 1); assert.deepEqual(e.forbidden, []);
  const reloaded = environment({ ...input, values: e.values }); t.after(reloaded.dispose); await reloaded.drain(); assert.equal(rows(reloaded).length, 2);
  e.values.set(helpers.ACTIVITY_DISMISSALS_KEY, '{corrupt'); await button(e, '移除活动记录').props.onClick(); await e.drain(); assert.equal(rows(e).length, 2); assert.equal(e.values.get(helpers.ACTIVITY_DISMISSALS_KEY), '{corrupt');
});

test('a stale remove callback cannot hide a row that has become authoritative active before React commits', async t => {
  const e = environment({ history: [{ id: 'reuse', scriptName: 'Old run', status: 'success', endedAt: 2 }] }); t.after(e.dispose); await e.drain(); button(e, '后台活动').props.onClick(); await e.drain(); const remove = button(e, '移除活动记录'); assert.ok(remove);
  e.emit('tasks', { activeTasks: [{ id: 'reuse', scriptName: 'New active', status: 'new-active-status', startedAt: 3 }], history: [] }); await remove.props.onClick(); await e.drain(); assert.equal(rows(e).length, 1); assert.match(text(e.tree()), /New active/); assert.equal(e.writes.length, 0); assert.deepEqual(e.forbidden, []);
});

test('actual registry/external aliases stay removed after source polls while explicit cancellation remains unchanged', async t => {
  const ended = { id: 'registry-t', kind: 'task', title: 'Task alias', status: 'completed', startedAt: 1, updatedAt: 4, target: { page: 'tasks', id: 't' } };
  const active = { id: 'live-registry', kind: 'ai', title: 'Live analysis', status: 'running', startedAt: 5, canCancel: true, target: { page: 'ai-workspace', id: 'case' } };
  const e = environment({ registry: [ended, active], history: [{ id: 't', status: 'success', startedAt: 2, endedAt: 3 }] }); t.after(e.dispose); await e.drain(); button(e, '后台活动').props.onClick(); await e.drain(); assert.equal(rows(e).length, 2);
  await button(e, '移除活动记录').props.onClick(); await e.drain(); assert.equal(rows(e).length, 1); assert.deepEqual(e.forbidden, []);
  e.emit('registry', { items: [], olderCount: 12 }); e.emit('tasks', { activeTasks: [], history: [{ id: 't', status: 'success', startedAt: 2, endedAt: 3 }] }); await e.drain(); assert.equal(rows(e).length, 0); assert.doesNotMatch(text(e.tree()), /这里只展示近期活动/);
  e.emit('registry', { items: [active], olderCount: 12 }); await e.drain(); await button(e, '取消活动').props.onClick(); await e.drain(); assert.equal(e.forbidden.length, 1); assert.equal(e.forbidden[0].method, 'cancel'); assert.equal(e.forbidden[0].value.id, 'live-registry');
});

test('active source rows remain visible even while local identity preparation fails', async t => {
  const e = environment({ hashFailure: true, activeTasks: [{ id: 'live', scriptName: 'Always visible active', status: 'unfamiliar', startedAt: 1 }] }); t.after(e.dispose); await e.drain();
  assert.equal(rows(e).length, 1); assert.match(text(e.tree()), /Always visible active/); assert.equal(button(e, '移除活动记录'), undefined); assert.equal(e.writes.length, 0); assert.deepEqual(e.forbidden, []);
});
