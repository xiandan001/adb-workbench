import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { filterSearchItems, searchDestinations, searchRecords, selectedSearchIndex } from '../src/shared/workbenchSearch.js';

// Run the real hook's effect with stubbed async metadata endpoints and no Electron process.
const hookSource = readFileSync(new URL('../src/components/useWorkbenchSearch.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace('export default function', 'function');
function openSearch(api) {
  const state = []; let cleanup;
  vm.runInNewContext(hookSource+'\nuseWorkbenchSearch(true);', { window:{electronAPI:api}, searchRecords, tr:s=>s, useLocale:()=> 'zh-CN',
    useState(initial) { const i=state.length; state.push(initial); return [initial, v=>{state[i]=v;}]; },
    useEffect(run) { cleanup=run(); } });
  return {state, close:cleanup};
}

test('opening search reads compact task metadata, preserves mixed-source order and does not request the full history', async () => {
  const history=[{id:'run',scriptName:'QA task',createdAt:'2026-01-01',deviceRuns:[{steps:[{output:'PRIVATE'}]}]}];
  const compact=history.map(({id,scriptName,createdAt})=>({id,scriptName,createdAt}));
  const artifacts=[{id:'a',title:'QA report',createdAt:'2026-01-01'}];
  let full=0, small=0, finish; const delayed=new Promise(r=>{finish=r;});
  const h=openSearch({ taskState:()=>{full++;return {ok:true,history};}, taskActivityState:()=>{small++;return delayed;}, artifactsList:async()=>({ok:true,items:artifacts}) });
  await new Promise(r=>setImmediate(r)); assert.deepEqual(h.state[0], searchRecords({artifacts}));
  finish({ok:true,history:compact}); await new Promise(r=>setImmediate(r));
  assert.equal(full,0); assert.equal(small,1); assert.deepEqual(h.state[0],searchRecords({tasks:history,artifacts})); assert.equal(h.state[1],false); h.close();
});

test('an unavailable compact endpoint keeps other results without retrying a larger read; closing ignores a late response', async () => {
  let full=0, finish;
  const other=[{id:'report', name:'Existing'}];
  const h=openSearch({taskActivityState:async()=>({ok:false}), taskState:()=>{full++;}, aiWorkspaceHistoryList:async()=>({ok:true,items:other})});
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(h.state[0],searchRecords({reports:other}));assert.ok(h.state[2]);assert.equal(full,0);h.close();
  const late=openSearch({taskActivityState:()=>new Promise(r=>{finish=r;})}); await new Promise(r=>setImmediate(r));
  late.close();const previous=late.state[0];finish({ok:true,activeTasks:[{id:'late'}]});await new Promise(r=>setImmediate(r));assert.equal(late.state[0],previous);
});

test('settings search leads to the existing field and tool tab without an executable command', () => {
  const items = searchDestinations();
  assert.deepEqual(filterSearchItems(items, '截图路径')[0].destination, { kind: 'settings', id: 'settings-paths', field: 'screenshotPath' });
  assert.deepEqual(filterSearchItems(items, 'MCP')[0].destination, { kind: 'settings', id: 'settings-agent' });
  assert.ok(items.every(item => !item.action));
});

test('reports and tasks keep exact IDs even when their titles are identical', () => {
  const items = searchRecords({ reports: [{ id: 'report-1', name: '同名' }], tasks: [{ id: 'run-1', scriptName: '同名' }] });
  assert.deepEqual(filterSearchItems(items, '同名').map(item => item.destination), [{ kind: 'history', id: 'report-1' }, { kind: 'task', id: 'run-1' }]);
  assert.equal(new Set(items.map(item => item.id)).size, 2);
  assert.equal(filterSearchItems(items, '上次报告')[0].destination.id, 'report-1');
});

test('metadata search is bounded, searches all terms and prioritizes a matching title', () => {
  const terminal=[{id:'c',title:'getprop',queryOnly:true}];
  assert.deepEqual(filterSearchItems(terminal,' '),[]);
  assert.deepEqual(filterSearchItems(terminal,'getprop'),terminal);
  const records = searchRecords({ artifacts: Array.from({ length: 500 }, (_, id) => ({ id: String(id), title: `报告 ${id}`, deviceId: 'device-A' })) });
  assert.equal(records.length, 500);
  assert.equal(filterSearchItems(records,'499')[0].destination.id,'499');
  const library=searchRecords({rk:[{build:'abc',sha256:'def',hardware:'RK3588'}]});
  assert.deepEqual(filterSearchItems(library,'RK3588')[0].destination,{kind:'build',platform:'rk',id:'def'});
  assert.ok(filterSearchItems(records, '报告 device-a').length <= 60);
  assert.equal(filterSearchItems(records, '不存在').length, 0);
  assert.deepEqual(filterSearchItems([{ id: 'a', title: '其他', description: '报告' }, { id: 'b', title: '报告' }], '报告').map(item => item.id), ['b', 'a']);
  assert.deepEqual(searchRecords({ tasks: [null, { id: 1 }, { id: 'valid', scriptName: '有效' }] }).map(item => item.destination.id), ['valid']);
});

test('late metadata keeps the explicitly selected record; a removed record cannot open its replacement', () => {
  const initial = [{ id: 'report:a' }, { id: 'report:b' }];
  const selectedId = initial[1].id;
  const refreshed = [{ id: 'report:new' }, ...initial];
  assert.equal(refreshed[selectedSearchIndex(refreshed, selectedId)].id, 'report:b');
  const removed = [{ id: 'report:new' }, { id: 'report:a' }];
  assert.equal(selectedSearchIndex(removed, selectedId), -1);
  assert.equal(removed[selectedSearchIndex(removed, selectedId)], undefined);
  assert.equal(selectedSearchIndex(initial, null), 0);
  assert.equal(selectedSearchIndex([], null), -1);
});
