import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';

const source = readFileSync(new URL('../src/components/LabDispatch.jsx', import.meta.url), 'utf8')
  .replace(/^import .+;\r?\n/gm, '').replace('export default function', 'function');
const { code } = transformSync('LabDispatch.jsx', source, { jsx: { runtime: 'classic', pragma: 'jsx' } });
const station = (id, extra = {}) => ({
  peerId: 'pc-' + id, name: 'PC ' + id, address: '192.0.2.' + id, stationId: 's-' + id,
  stationName: 'Desk ' + id, online: true, revision: 2, status: 'idle',
  scripts: [{ scriptId: 'check-' + id, name: 'Smoke', digest: 'hash-' + id }], ...extra,
});

function fixture(peers, jobs = []) {
  const hooks = [], calls = [];
  let index, uuid = 0;
  const ctx = {
    React:{Fragment:'fragment'},
    tr: (s, p) => s.replace(/\{(\d+)\}/g, (_, i) => p[i]), useLocale: () => 'zh-CN', isDarkTheme: () => true,
    Server: 'server', Send: 'send', Unlink: 'unlink', SelectMenu: 'menu', LabCoverage:'coverage',outcomeLabel:c=>c.unit,
    crypto: { randomUUID: () => 'request-' + ++uuid },
    useRef(value) { const i = index++; return hooks[i] ??= { current: value }; },
    useState(value) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = typeof value === 'function' ? value() : value;
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next; }];
    },
    jsx: (type, props, ...children) => ({ type, props: props || {}, children }),
    confirmAppMessage: async () => false,
  };
  const render = runInNewContext(code + '\nLabDispatch', ctx);
  const props = { theme: { button: {}, textMuted: '' }, data: { peers, jobs }, busy: '',
    call: async (op, args) => { calls.push([op, structuredClone(args)]); return true; } };
  const nodes = () => {
    const walk = node => Array.isArray(node) ? node.flatMap(walk) : !node || typeof node !== 'object' ? [] :
      [node, ...walk(node.children)];
    index = 0;
    return walk(render(props));
  };
  const named = (type, value) => nodes().find(n => n.type === type && (n.props.ariaLabel === value ||
    n.props['aria-label'] === value || n.children.includes(value)))?.props;
  return { props, ctx, calls, nodes, button: label => named('button', label), menu: label => named('menu', label) };
}

test('same-name selection binds each remote ID and digest and never picks offline or ambiguous scripts', async () => {
  const peers = [station(1), station(2), station(3, { online:false }),
    station(4, { scripts:[...station(4).scripts,...station(5).scripts] })];
  const page = fixture(peers);
  assert.equal(page.button('下发任务').disabled, true);
  page.menu('按名称批量选择').onChange('Smoke');
  page.props.data.peers = structuredClone(peers).reverse();
  const send = page.button('下发任务');
  assert.equal(send.disabled, false);
  await Promise.all([send.onClick(),send.onClick()]);
  assert.equal(page.calls.length, 1);
  const [action, request] = page.calls[0];
  assert.equal(action, 'dispatch');
  assert.equal(request.requestId,'request-1');
  assert.deepEqual(request.targets.sort((a,b)=>a.peerId.localeCompare(b.peerId)),[1,2].map(i=>({
    peerId:'pc-'+i, stationId:'s-'+i, revision:2, scriptId:'check-'+i, digest:'hash-'+i,
  })));
  assert.equal(page.button('下发任务').disabled, true);
});

test('changed binding, catalog or digest forces a fresh choice; offline never sends to a substitute station', () => {
  for (const change of [{ revision: 3 }, { stationId:'other' }, { online:false },
    { scripts:[{ ...station(1).scripts[0], digest:'other' }] },
    { scripts:[...station(1).scripts, { scriptId:'other', name:'Other', digest:'v2' }] }]) {
    const page=fixture([station(1)]);
    page.menu('PC 1 · 请选择脚本').onChange('check-1');
    assert.equal(page.button('下发任务').disabled, false);
    page.props.data.peers=[station(1,change)];
    assert.equal(page.button('下发任务').disabled, true);
    assert.deepEqual(page.calls,[]);
    page.props.data.peers=[station(1)];
    assert.equal(page.button('下发任务').disabled, change.online !== false);
  }
});

test('large fleets require explicit batch sizing and cannot silently drop a missing recipient', () => {
  const peers = Array.from({length:33},(_,i)=>station(i));
  const page = fixture(peers);
  page.menu('按名称批量选择').onChange('Smoke');
  assert.equal(page.button('下发任务').disabled,true);
  page.nodes().find(n=>n.type==='input').props.onChange({target:{checked:false}});
  assert.equal(page.button('下发任务').disabled,false);
  page.props.data.peers = peers.slice(0,32);
  assert.equal(page.button('下发任务').disabled,true);
  assert.deepEqual(page.calls,[]);
});

test('lost dispatch response can be retried without changing the request ID', async () => {
  const page = fixture([station(1)]);
  const requests = [];
  page.props.call = async (_, request) => { requests.push(request); return false; };
  page.menu('PC 1 · 请选择脚本').onChange('check-1');
  await page.button('下发任务').onClick();
  await page.button('下发任务').onClick();
  assert.equal(requests.length,2);
  assert.equal(requests[0].requestId,requests[1].requestId);
});

test('an automatic grant is visible but never supplied by the dispatcher; changed permissions require reselection', async () => {
  const manual=station(1);
  const page=fixture([manual]);
  const field='PC 1 · 请选择脚本';
  assert.match(page.menu(field).options[0].label,/人工确认/);
  page.menu(field).onChange('check-1');
  const enabled={...manual,autoRun:true,scripts:[{...manual.scripts[0],automatic:true}]};
  page.props.data.peers=[enabled];
  assert.equal(page.button('下发任务').disabled,true);
  assert.match(page.menu(field).options[0].label,/授权目录/);
  page.menu(field).onChange('check-1');
  page.props.data.peers=[{...enabled,scripts:manual.scripts}];
  assert.equal(page.button('下发任务').disabled,true);
  assert.match(page.menu(field).options[0].label,/人工确认/);
  page.props.data.peers=[enabled];
  page.menu(field).onChange('check-1');
  await page.button('下发任务').onClick();
  assert.deepEqual(Object.keys(page.calls[0][1].targets[0]).sort(),['digest','peerId','revision','scriptId','stationId']);
});

test('failure details use translated reason codes, never a raw remote error string',()=>{
  const page=fixture([station(1)],['RESOURCE_BUSY','MANUAL_REQUIRED','AUTO_CHANGED','DEVICE_OFFLINE','LAB_UNKNOWN_RAW'].map((code,i)=>({
    id:String(i),peerId:'pc-1',stationId:'s-1',name:'Smoke',status:'queued',createdAt:100,updatedAt:140,code,
  })));
  const text=page.nodes().flatMap(n=>n.children.filter(s=>typeof s==='string')).join('');
  for (const phrase of ['资源忙','单独确认','授权后已变更','设备离线']) assert.ok(text.includes(phrase),phrase);
  assert.doesNotMatch(text,/LAB_UNKNOWN_RAW|不会自动运行/);
});

test('each station shows its own preflight forecast; authorization alone is not an automatic-run promise',()=>{
  const peers=['auto','board','protocol','manual','ai'].map((hint,i)=>station(i,{autoRun:true,
    scripts:station(i).scripts.map(s=>({...s,automatic:true,hint}))}));
  const page=fixture(peers);
  page.menu('按名称批量选择').onChange('Smoke');
  const labels=page.nodes().filter(n=>n.props.role==='status').flatMap(n=>n.children).join(' ');
  for(const phrase of ['预检通过后自动运行','核对实物板号','需预检串口','步骤不在','涉及 AI'])assert.ok(labels.includes(phrase));
  page.props.data.peers[0].scripts[0].hint='board';
  assert.equal(page.button('下发任务').disabled,true);
  assert.equal(page.calls.length,0);
});

test('only unstarted orders can be cancelled; unpair requires confirmation and uses the pinned peer ID', async () => {
  const jobs = ['running','completed','protected','cancelling','failed','sent'].map(status => ({
    id:status, peerId:'pc-1', status, name:'Smoke', createdAt:100, updatedAt:120,
  }));
  const page = fixture([station(1)],jobs);
  assert.equal(page.nodes().filter(node=>node.type==='button'&&node.children.includes('取消下发')).length,1);
  await page.button('取消下发').onClick();
  await page.button('解除配对 · PC 1').onClick();
  assert.deepEqual(page.calls,[['cancelOrder',{id:'sent'}]]);
  page.ctx.confirmAppMessage=async()=>true;
  await page.button('解除配对 · PC 1').onClick();
  assert.deepEqual(page.calls[1],['revokePeer',{peerId:'pc-1'}]);
});

test('task ID and station must both match before the inline report and retest are offered', async()=>{
  const peer=station(1);
  const job={...peer.scripts[0],id:'order1',name:'Smoke',taskId:'q1',peerId:peer.peerId,stationId:peer.stationId,
    revision:peer.revision,status:'failed',createdAt:100};
  const page=fixture([peer],[job]);
  const report={id:job.taskId,station:'other',at:100,version:'QA/1',counts:{unit:'steps',failed:1}};
  page.props.data.reports=[report];
  assert.equal(page.button('按原工位复测'),undefined);
  report.station=job.stationId;
  assert.ok(page.nodes().some(item=>item.type==='summary'&&item.children.includes('QA/1')));
  const action=page.button('按原工位复测');
  await Promise.all([action.onClick(),action.onClick()]);
  assert.deepEqual(page.calls,[['retestOrder',{id:'order1',taskId:'q1',requestId:'request-1'}]]);
  peer.scripts[0].digest='new';
  assert.equal(page.button('按原工位复测'),undefined);
});
