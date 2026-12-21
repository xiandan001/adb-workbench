import assert from 'node:assert/strict';
import test from 'node:test';
import { createBaselinePages } from '../src/shared/baselinePages.js';

function sample(id, deviceId = 'A') {
  return { id, deviceId, name: 'row ' + id, path: id + '.json' };
}

function fixture() {
  let state;
  const calls = [], cancelled = [];
  const pages = createBaselinePages({
    regressionListBaselines(args) {
      const pending = Promise.withResolvers();
      calls.push({ args, pending });
      return pending.promise;
    },
    async regressionCancelBaselines(id) { cancelled.push(id); }
  }, update => { state = update; });
  return { pages, calls, cancelled, get state() { return state; } };
}

test('baseline pagination keeps the selected record while fetching only one scoped page', async () => {
  const h = fixture();
  const first = h.pages.open('A', 'android', 'b.json');
  assert.equal(h.calls[0].args.deviceId, 'A');
  assert.equal(h.calls[0].args.platform, 'android');
  assert.equal(h.calls[0].args.selectedPath, 'b.json');
  h.calls[0].pending.resolve({ ok:true, baselines:[sample('a')], total:2, selected:sample('b'), nextCursor:'next' });
  await first;
  assert.equal(h.state.selected.path, 'b.json');
  h.pages.select(sample('a'));
  const next = h.pages.next();
  assert.equal(h.calls[1].args.cursor, 'next');
  assert.equal(h.calls[1].args.selectedPath, 'a.json');
  h.calls[1].pending.resolve({ ok:true, baselines:[sample('b')], total:2, selected:sample('a') });
  await next;
  assert.equal(h.state.selected.path, 'a.json');
  assert.equal(h.state.rows.length, 1);
  assert.equal(h.state.page, 2);
  const back = h.pages.previous();
  assert.ok(!h.calls[2].args.cursor);
  h.calls[2].pending.resolve({ ok:true, baselines:[sample('a')], total:2, nextCursor:'next' });
  await back;
  assert.equal(h.state.page, 1);
  assert.equal(new Set(h.calls.map(call => call.args.requestId)).size, 3);
});

test('cancellation, late responses and device changes never overwrite the latest page', async () => {
  const h = fixture();
  const a = h.pages.open('A','android','a.json');
  const b = h.pages.open('hdc:B','harmony');
  assert.deepEqual(h.cancelled, [h.calls[0].args.requestId]);
  assert.ok(!h.calls[1].args.selectedPath);
  h.calls[1].pending.resolve({ok:true,baselines:[sample('b','hdc:B')],total:1});
  await b;
  h.calls[0].pending.resolve({ok:true,baselines:[sample('a')],total:1});
  await a;
  assert.equal(h.state.selected.deviceId,'hdc:B');
  const refresh = h.pages.refresh();
  h.pages.cancel();
  h.calls[2].pending.reject(Error('old response'));
  await refresh;
  assert.equal(h.state.loading,false);
  assert.equal(h.state.cancelled,true);
  assert.equal(h.state.selected.deviceId,'hdc:B');
  assert.ok(!h.state.error);
});

test('exact source/project filters, damaged entries and capture/delete rescan', async () => {
  const h = fixture();
  const opened = h.pages.open('A','android');
  h.calls[0].pending.resolve({ok:true,baselines:[sample('a')],total:1000,
    issues:[{path:'bad.json',reason:'Corrupted'}],issueCount:1,sources:['X','Y'],projects:['AA','AA 2']});
  await opened;
  assert.equal(h.state.total,1000);
  assert.equal(h.state.issues[0].path,'bad.json');
  const filtered=h.pages.filter({project:'AA',source:'X',query:'beta'});
  const args=h.calls[1].args;
  assert.equal(args.query,'beta');
  assert.equal(args.project,'AA');
  assert.equal(args.source,'X');
  h.calls[1].pending.resolve({ok:true,baselines:[],selected:null,total:0});
  await filtered;
  assert.equal(h.state.selected,null);
  const saved=h.pages.captured(sample('c'));
  const captureArgs=h.calls[2].args;
  assert.ok(captureArgs.refresh&&!captureArgs.query&&!captureArgs.project&&!captureArgs.source);
  assert.equal(captureArgs.selectedPath,'c.json');
  h.calls[2].pending.resolve({ok:true,baselines:[sample('c')],total:1});
  await saved;
  assert.equal(h.state.issueCount,0);
  assert.equal(h.state.selected.path,'c.json');
  const removed=h.pages.deleted('c.json');
  assert.ok(h.calls[3].args.refresh&&!h.calls[3].args.selectedPath);
  h.calls[3].pending.resolve({ok:true,baselines:[],total:0});
  await removed;
  assert.equal(h.state.selected,null);
});

test('switching away cancels a scheduled search before it reaches the backend', async () => {
  const h = fixture();
  const opened=h.pages.open('A','android');
  h.calls[0].pending.resolve({ok:true,baselines:[],total:0});
  await opened;
  h.pages.filter({query:'never'}, 10);
  h.pages.stop();
  await new Promise(r=>setTimeout(r,25));
  assert.equal(h.calls.length,1);
  assert.equal(h.cancelled.length,0);
});
