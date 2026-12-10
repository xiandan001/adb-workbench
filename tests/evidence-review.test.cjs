const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { crc32, deflateRawSync } = require('node:zlib');
const { exportArtifact } = require('../electron/lib/artifact-export.cjs');
const { openEvidenceZip } = require('../electron/lib/evidence-zip.cjs');
const { openEvidenceReview, registerEvidenceReview } = require('../electron/lib/evidence-review.cjs');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+bvd8AAAAASUVORK5CYII=', 'base64');
const smallMp4 = Buffer.from('000000106674797069736f6d00000200', 'hex');
const sourceId = '12345678-1234-4123-8123-123456789abc';
const exported = '2026-12-03T05:00:00.000Z';
const agent = require('../electron/lib/mcp-evidence-review.cjs');
const metadata = files => ({ version: 1, title: '测试证据', type: 'performance', deviceId: 'device-fixture', exportedAt: exported,
  files: files.map(({ name, text }) => ({ path: name, bytes: Buffer.byteLength(text) })) });

test('MCP offline timeline binds refs to the actual open ZIP; checks CRC/source changes, redacts and never accepts paths', async t => {
  const root = await fixture(t), output = path.join(root,'first.zip'), second = path.join(root,'second.zip');
  const log = { name:'evidence/device-timeline.jsonl', text:[0,1,2].map(i=>JSON.stringify({offsetMs:i*50,sourceTime:'host-receipt',
    text:i === 1 ? '12-07 08:00:00.000  100  200 E AndroidRuntime: FATAL EXCEPTION: main password=secretXYZ' : 'surrounding log '+i})).join('\n') };
  const legacy = { name:'evidence/device.log', text:'no common clock' };
  const inner = {schemaVersion:1,title:'synthetic',status:'completed',id:sourceId,deviceId:'device-fixture',startedAt:1,endedAt:3,warnings:[],markers:[],clockBasis:'host-monotonic',
    files:[log,legacy].map(r=>({name:path.posix.basename(r.name),label:'source',bytes:Buffer.byteLength(r.text),truncated:false}))};
  const files = [log,legacy,{name:'evidence/manifest.json',text:JSON.stringify(inner)}];
  const pack = (name, entries)=>fs.writeFile(name,zipBytes([{name:'manifest.json',text:JSON.stringify({...metadata(entries),type:'reproduction'})},...entries]));
  await pack(output,files); await pack(second,files);
  let pick=output; const sender=new EventEmitter(), frame={}; sender.mainFrame=frame;
  const owner={webContents:sender,isDestroyed:()=>false}, ipc=new Map(), ev={sender,senderFrame:frame};
  registerEvidenceReview({handle:(k,v)=>ipc.set(k,v)},{getMainWindow:()=>owner,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[pick]})}});
  const open=()=>ipc.get('artifacts:openEvidencePackage')(ev);
  const list=args=>agent.call('evidence_timeline',args), detail=args=>agent.call('evidence_event_context',args);
  assert.equal((await list({})).code,'EVIDENCE_NO_OPEN_PACKAGE');
  const {review} = await open(); t.after(()=>ipc.get('artifacts:closeEvidencePackage')(ev,{id:review.id}));
  for (const args of [{path:output},{offset:1},{limit:100000}]) assert.equal((await list(args)).code,'EVIDENCE_INVALID_ARGUMENT');
  const page=await list({limit:1}); assert.ok(page.ok); assert.equal(page.totalEvents,3); assert.equal(page.nextOffset,1);
  assert.equal(page.packageRef,review.id); assert.equal(page.unalignedSourceCount,1);
  const next=await list({packageRef:page.packageRef,offset:1,limit:1});
  const eventRef=next.events[0].eventRef; assert.ok(eventRef); assert.equal(eventRef,review.timeline.events[1].eventRef);
  const args = {packageRef:page.packageRef,eventRef};
  const [excerpt,desktop] = await Promise.all([detail(args),ipc.get('artifacts:readEvidencePackage')(ev,{id:review.id,name:log.name,line:2})]);
  assert.equal(desktop.ok,true); assert.equal(desktop.highlightedLine,2); assert.ok(desktop.text.includes('secretXYZ'));
  assert.ok(excerpt.ok); assert.equal(excerpt.event.offsetMs,50); assert.equal(excerpt.before[0].offsetMs,0); assert.equal(excerpt.after[0].offsetMs,100);
  assert.equal(excerpt.sources[0].line,2); assert.ok(JSON.stringify(excerpt).includes('FATAL EXCEPTION'));
  assert.ok(!JSON.stringify(excerpt).includes('secretXYZ')); assert.ok(!JSON.stringify(excerpt).includes('device-fixture'));
  assert.equal((await detail({...args,name:'evidence/device.log'})).code,'EVIDENCE_INVALID_ARGUMENT');
  await fs.appendFile(output,'changed');
  assert.equal((await list({packageRef:page.packageRef})).code,'EVIDENCE_PACKAGE_CHANGED');
  assert.equal((await detail(args)).code,'EVIDENCE_PACKAGE_CHANGED');
  pick=second; const {review:newReview}=await open(); assert.notEqual(newReview.id,review.id);
  assert.equal((await detail(args)).code,'EVIDENCE_REFERENCE_EXPIRED');
  assert.equal((await detail({...args,packageRef:newReview.id})).code,'EVIDENCE_REFERENCE_EXPIRED');
  sender.emit('destroyed'); assert.equal((await list({})).code,'EVIDENCE_NO_OPEN_PACKAGE');
});

test('unknown clocks never become event ordering; missing, unanchored and unreadable text stay explicit', async t => {
  const root=await fixture(t), output=path.join(root,'legacy.zip'), evs=new Map();
  const logs={name:'evidence/device-timeline.jsonl',text:JSON.stringify({sourceTime:'unmapped',offsetMs:55,text:'old log'})};
  const video={name:'evidence/video.mp4',text:smallMp4}, id=sourceId;
  const make=async files=>fs.writeFile(output,zipBytes(files));
  const member=(rows,type)=>({name:'manifest.json',text:JSON.stringify({...metadata(rows),type})});
  const inner={schemaVersion:1,id,title:'fixture',deviceId:'device-fixture',startedAt:1,endedAt:2,status:'partial',warnings:[],
    markers:[{id,note:'freeze',offsetMs:5,at:1,videoOffsetMs:1}],files:[logs,video].map(f=>({name:path.posix.basename(f.name),bytes:Buffer.byteLength(f.text),label:'evidence',truncated:false}))};
  const rows=[logs,video,{name:'evidence/manifest.json',text:JSON.stringify(inner)}]; await make([member(rows,'reproduction'),...rows]);
  const sender=new EventEmitter(),frame={};sender.mainFrame=frame;const owner={webContents:sender,isDestroyed:()=>false},event={sender,senderFrame:frame};
  registerEvidenceReview({handle:(n,fn)=>evs.set(n,fn)},{getMainWindow:()=>owner,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[output]})}});
  const open=()=>evs.get('artifacts:openEvidencePackage')(event);
  const close=async review=>evs.get('artifacts:closeEvidencePackage')(event,{id:review.id});
  const current=async()=>agent.call('evidence_timeline',{});
  const detail=(p,e)=>agent.call('evidence_event_context',{packageRef:p.packageRef,eventRef:e.eventRef});
  let {review}=await open(); t.after(()=>sender.emit('destroyed'));
  let page=await current();assert.equal(page.partial,true);assert.equal(page.events.length,2);
  const marker=await detail(page,page.events.find(e=>e.kind==='marker'));
  assert.deepEqual([marker.ordering,marker.event.timing,marker.event.offsetMs,marker.before,marker.after],['unknown','unknown',null,[],[]]);
  assert.equal(marker.sources[0].reason,'not_text'); assert.ok(!JSON.stringify(marker).includes(smallMp4.toString('base64')));
  await close(review);
  const run={name:'evidence/run-result.json',text:JSON.stringify({schemaVersion:1,status:'failed',startedAt:exported,deviceRuns:[{deviceId:'do-not-disclose',
    steps:[{id:'s',index:0,type:'rs232Query',label:'test step',detail:'private',status:'failed',endedAt:exported}]}],extraSecret:'DO_NOT_DUMP_RUN_MANIFEST'})};
  await make([member([run],'task'),run]); ({review}=await open());page=await current();
  const task=await detail(page,page.events[0]); assert.equal(task.sources[0].reason,'no_anchored_text');
  assert.ok(!JSON.stringify(task).includes('DO_NOT_DUMP_RUN_MANIFEST'));
  await close(review);
  const step=JSON.parse(run.text); step.deviceRuns[0].steps[0].artifact='one.log'; run.text=JSON.stringify(step);
  const bad={name:'evidence/one.log',text:'DO_NOT_RETURN_DAMAGED_RAW',crc:4};
  await make([member([run,bad],'task'),run,bad]); ({review}=await open()); page=await current();
  assert.equal((await detail(page,page.events[0])).code,'EVIDENCE_SOURCE_UNREADABLE');
  // Navigation to another top-level document releases the old ref immediately.
  sender.emit('did-start-navigation',{},'replacement',false,true);
  assert.equal((await current()).code,'EVIDENCE_NO_OPEN_PACKAGE');
  await close(review);
});

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'awb-evidence-review-test-'));
  assert.equal(path.dirname(root), parent);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function zipBytes(records) {
  const chunks = [], central = [];
  let offset = 0;
  for (const item of records) {
    const name = Buffer.from(item.name), data = Buffer.from(item.text);
    const packed = item.deflate ? deflateRawSync(data) : data;
    const size = item.expandedSize ?? data.length;
    const checksum = item.crc ?? crc32(data);
    const flags = item.descriptor ? 0x0808 : 0x0800;
    const local = Buffer.alloc(30), info = Buffer.alloc(46), desc = item.descriptor ? Buffer.alloc(16) : Buffer.alloc(0);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(flags, 6); local.writeUInt16LE(item.deflate ? 8 : 0, 8);
    if (!item.descriptor) { local.writeUInt32LE(checksum, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(size, 22); }
    local.writeUInt16LE(name.length, 26);
    if (item.descriptor) {
      desc.writeUInt32LE(0x08074b50, 0); desc.writeUInt32LE(checksum, 4); desc.writeUInt32LE(packed.length, 8); desc.writeUInt32LE(size, 12);
    }
    info.writeUInt32LE(0x02014b50, 0); info.writeUInt16LE(flags, 8); info.writeUInt16LE(item.deflate ? 8 : 0, 10);
    info.writeUInt32LE(checksum, 16); info.writeUInt32LE(packed.length, 20); info.writeUInt32LE(size, 24);
    info.writeUInt16LE(name.length, 28); info.writeUInt32LE(item.attrs || 0, 38); info.writeUInt32LE(offset, 42);
    chunks.push(local, name, packed, desc); central.push(info, Buffer.from(item.centralName || item.name));
    offset += local.length + name.length + packed.length + desc.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(records.length, 8); eocd.writeUInt16LE(records.length, 10);
  eocd.writeUInt32LE(central.reduce((sum, item) => sum + item.length, 0), 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, eocd]);
}

test('reads a real app export offline without extracting or interpreting attachment content', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t), source = path.join(root, 'original'), output = path.join(root, 'review.zip');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, '报告.md'), '<a href="https://example.invalid/">保留纯文本</a>');
  await fs.writeFile(path.join(source, '错误时.png'), png);
  await fs.writeFile(path.join(source, '日志.log'), 'logcat fixture');
  await fs.writeFile(path.join(source, '附件.cmd'), 'unused attachment fixture');
  await exportArtifact({ type: 'inspection', title: '测试报告', deletePath: source, deviceId: 'device-fixture' }, output, { temporaryDirectory: root });
  const untouched = await fs.readFile(output);
  const review = await openEvidenceReview(output);
  try {
    assert.equal(review.metadata.title, '测试报告');
    assert.deepEqual(review.metadata.files.map(file => file.kind).sort(), ['image', 'text', 'text', 'unsupported']);
    assert.deepEqual(await review.read('evidence/报告.md'), { kind: 'text', text: '<a href="https://example.invalid/">保留纯文本</a>', truncated: false });
    const image = await review.read('evidence/错误时.png');
    assert.equal(image.mime, 'image/png'); assert.deepEqual(Buffer.from(image.bytes), png);
    assert.equal((await review.read('evidence/日志.log')).text, 'logcat fixture');
    await assert.rejects(review.read('evidence/附件.cmd'));
  } finally { await review.close(); }
  await assert.rejects(review.read('evidence/报告.md'));
  assert.deepEqual(await fs.readFile(output), untouched);
  assert.deepEqual((await fs.readdir(root)).sort(), ['original', 'review.zip']);
});

test('review bounded reproduction video and marker metadata, without an external path', async t => {
  const root = await fixture(t), output = path.join(root, 'review.zip');
  const evidence = [{ name: 'evidence/video.mp4', text: smallMp4 }, { name: 'evidence/device.log', text: 'read only' }];
  const session = { schemaVersion: 1, title: '复现', status: 'completed', id: sourceId, deviceId: '', startedAt: 1, endedAt: 3, warnings: [],
    markers: [{ id: sourceId, note: '出现错误', at: 2, offsetMs: 1, videoOffsetMs: 1 }],
    files: evidence.map(file => ({ name: path.posix.basename(file.name), label: '证据', bytes: Buffer.byteLength(file.text), truncated: false })) };
  evidence.push({ name: 'evidence/manifest.json', text: JSON.stringify(session), deflate: true, descriptor: true });
  const manifest = { ...metadata(evidence), type: 'reproduction' };
  await fs.writeFile(output, zipBytes([{ name: 'manifest.json', text: JSON.stringify(manifest) }, ...evidence]));
  const review = await openEvidenceReview(output);
  try {
    assert.equal(review.metadata.reproduction.videoName, 'evidence/video.mp4');
    assert.equal(review.metadata.reproduction.markers[0].videoOffsetMs, 1);
    const video = await review.read('evidence/video.mp4');
    assert.equal(video.kind, 'video'); assert.equal(video.mime, 'video/mp4');
    assert.deepEqual(Buffer.from(video.bytes), smallMp4);
    assert.equal(video.path, undefined);
  } finally { await review.close(); }
});

test('checks entry identity, CRC, expansion and preview type before exposing content', async t => {
  const root = await fixture(t), output = path.join(root, 'review.zip');
  for (const entry of [
    { name: '../escape.txt', text: 'fixture' }, { name: '/drive.txt', text: 'fixture' },
    { name: 'evidence/host:stream', text: 'fixture' }, { name: 'evidence\\..\\escape.txt', text: 'fixture' },
    { name: 'evidence\\mixed/path.txt', text: 'fixture' }, { name: '\\\\server\\absolute.txt', text: 'fixture' },
    { name: 'evidence/NUL.txt', text: 'fixture' }, { name: 'evidence/trailing. /file.txt', text: 'fixture' },
    { name: 'evidence/symlink.txt', text: 'fixture', attrs: 0xa1ff0000 },
    { name: 'evidence/a.txt', text: 'fixture', centralName: 'evidence/b.txt' },
    { name: 'manifest.json', text: 'duplicate' }, { name: 'Manifest.json', text: 'case collision' }
  ]) {
    await fs.writeFile(output, zipBytes([{ name: 'manifest.json', text: '{}' }, entry]));
    await assert.rejects(openEvidenceZip(output), { message: /证据包格式/ }, entry.name);
  }

  const invalidEntries = [
    { name: 'evidence/invalid.log', text: 'fixture', crc: 99 },
    { name: 'evidence/expanded.log', text: 'A'.repeat(100_000), deflate: true, expandedSize: 1 },
    { name: 'evidence/no-png.png', text: '<svg xmlns="http://www.w3.org/2000/svg" />' },
    { name: 'evidence/spoofed.mp4', text: 'invalid media header' }
  ];
  for (const entry of invalidEntries) {
    const manifest = metadata([entry]);
    if (entry.expandedSize) manifest.files[0].bytes = entry.expandedSize;
    await fs.writeFile(output, zipBytes([{ name: 'manifest.json', text: JSON.stringify(manifest) }, entry]));
    const review = await openEvidenceReview(output);
    try { await assert.rejects(review.read(entry.name), { message: /证据包格式/ }); }
    finally { await review.close(); }
  }
});

test('returns a bounded text prefix and invalidates a changed source archive', async t => {
  const root = await fixture(t), output = path.join(root, 'review.zip');
  const log = { name: 'evidence/long.log', text: 'abcde'.repeat(128 * 1024), deflate: true };
  await fs.writeFile(output, zipBytes([{ name: 'manifest.json', text: JSON.stringify(metadata([log])) }, log]));
  const review = await openEvidenceReview(output);
  try {
    const preview = await review.read(log.name);
    assert.equal(preview.text.length, 512 * 1024); assert.equal(preview.truncated, true);
    await fs.appendFile(output, '\n');
    await assert.rejects(review.read(log.name), { message: /证据包已变更/ });
  } finally { await review.close(); }
});

test('native chooser and IPC enforce live ownership, session membership, and handle cleanup', async () => {
  const handlers = new Map(), frame = {};
  const sender = new EventEmitter(); sender.mainFrame = frame;
  const owner = { webContents: sender, isDestroyed: () => false };
  const event = { sender, senderFrame: frame };
  let chosen = 0, closed = 0, read = 0;
  const filename = path.resolve('fixture.zip');
  registerEvidenceReview({ handle: (name, handler) => handlers.set(name, handler) }, {
    getMainWindow: () => owner,
    dialog: { showOpenDialog: async () => { chosen += 1; return { canceled: false, filePaths: [filename] }; } },
    openReview: async picked => { assert.equal(picked, filename); return { metadata: { id: 'owned' },
      read: async name => { read += 1; return { kind: 'text', text: name }; }, close: async () => { closed += 1; } }; }
  });
  const open = handlers.get('artifacts:openEvidencePackage');
  const preview = handlers.get('artifacts:readEvidencePackage');
  const close = handlers.get('artifacts:closeEvidencePackage');
  assert.equal((await open({ sender, senderFrame: {} })).ok, false); assert.equal(chosen, 0);
  assert.deepEqual(await open(event, { path: 'not-authorized-by-chooser.zip' }), { ok: true, review: { id: 'owned' } });
  assert.equal((await preview(event, { id: 'other', name: 'file.txt' })).ok, false); assert.equal(read, 0);
  assert.equal((await preview(event, { id: 'owned', name: 'evidence/report.md' })).text, 'evidence/report.md');
  await close(event, { id: 'other' }); assert.equal(closed, 0);
  sender.emit('destroyed'); assert.equal(closed, 1);
  assert.equal((await preview(event, { id: 'owned', name: 'evidence/report.md' })).ok, false);
  await open(event); await close(event, { id: 'owned' }); assert.equal(closed, 2);
});

test('offline task view links a timed failure to an exact internal member', async t => {
  const root = await fixture(t), output = path.join(root, 'review.zip');
  const run = { schemaVersion: 1, startedAt: '2026-12-04T04:01:00.000Z', artifactDir: 'C:\\tmp\\task', deviceRuns: [{ deviceId: 'fx',
    steps: [{ id: 'one', label: '电源查询', type: 'rs232Query', status: 'failed', index: 0,
      endedAt: '2026-12-04T04:01:11.000Z', artifact: 'C:\\tmp\\task\\rs232\\one.log' }] }] };
  const evidence = [{ name: 'evidence/run-result.json', text: JSON.stringify(run) }, { name: 'evidence/rs232/one.log', text: 'tx then 0 bytes' }];
  const manifest = { ...metadata(evidence), type: 'task' };
  await fs.writeFile(output, zipBytes([{ name: 'manifest.json', text: JSON.stringify(manifest) }, ...evidence]));
  const review = await openEvidenceReview(output);
  try {
    const { events, firstAnomalyId } = review.metadata.timeline;
    assert.equal(events[0].id, firstAnomalyId);
    assert.equal(events[0].offsetMs, 11000);
    assert.equal(events[0].source, 'serial');
    assert.deepEqual(events[0].references, [{ name: 'evidence/rs232/one.log' }]);
    assert.equal((await review.read(events[0].references[0].name)).text, 'tx then 0 bytes');
  } finally { await review.close(); }
});

test('reproduction timeline allows only associated line jumps, but still previews files after corrupt optional metadata', async t => {
  const root = await fixture(t), output = path.join(root, 'review.zip');
  const log = { name: 'evidence/device-timeline.jsonl', text: ['missing timestamp', JSON.stringify({ offsetMs: 10, sourceTime: 'host-receipt', text: 'target line' }), 'bad'].join('\n') };
  const session = { schemaVersion: 1, title: '复现', status: 'completed', id: sourceId, deviceId: '', startedAt: 1, endedAt: 3, warnings: [],
    markers: [], clockBasis: 'host-monotonic', files: [{ name: 'device-timeline.jsonl', label: '证据', bytes: Buffer.byteLength(log.text), truncated: false }] };
  for (const valid of [true, false]) {
    const evidence = [log, { name: 'evidence/manifest.json', text: valid ? JSON.stringify(session) : 'not json' }];
    await fs.writeFile(output, zipBytes([{ name: 'manifest.json', text: JSON.stringify({ ...metadata(evidence), type: 'reproduction' }) }, ...evidence]));
    const review = await openEvidenceReview(output);
    try {
      assert.equal(review.metadata.timeline.partial, true);
      assert.equal((await review.read(log.name)).text, log.text);
      await assert.rejects(review.read(log.name, 1));
      if (valid) {
        assert.deepEqual(review.metadata.timeline.events[0].references, [{ name: log.name, line: 2 }]);
        assert.deepEqual(await review.read(log.name, 2), { kind: 'text', startLine: 1, text: log.text, highlightedLine: 2, truncated: false });
        assert.deepEqual((await review.read(log.name, 2)).text, log.text);
        await fs.appendFile(output, 'changed');
        await assert.rejects(review.read(log.name, 2), /证据包已变更/);
      } else {
        assert.deepEqual(review.metadata.timeline.events, []);
        await assert.rejects(review.read(log.name, 2));
      }
    } finally { await review.close(); }
  }
});
