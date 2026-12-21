'use strict';
const { tr } = require('./localization.cjs');
const { sanitize } = require('./ai-workspace-evidence.cjs');
const { UUID } = require('./reproduction-store.cjs');
const { freezeMaterials } = require('./ai-material-freeze.cjs');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const { StringDecoder } = require('node:string_decoder');

const invalid = () => Object.assign(Error(tr('证据选择无效或内容过长。')), { code: 'AI_EVIDENCE_INPUT', safe: true });
const clean = value => sanitize(String(value || '').slice(0, 240)).replace(/[\r\n\t]/g, ' ').trim();
const kinds = ['history', 'casebook', 'task', 'trace', 'reproduction', 'artifact'];
const finished = session => !session.unsaved && ['completed','partial','interrupted'].includes(session.status);
function textFiles(session) {
  const hasLog = session.files.some(item => item.name === 'device.log');
  return session.files.filter(file => file.bytes && !file.name.startsWith('video.') &&
    file.name !== 'manifest.json' && !(hasLog && file.name === 'device-timeline.jsonl'));
}

// The server retains the exact allowed IDs. The UI sees labels and selection
// indices only. Imported issue notes are never interpreted as paths or code.
function describe({ kind, title, id }) {
  if (!kinds.includes(kind) || typeof id !== 'string' || !id || id.length > 200) throw invalid();
  const type = { history:tr('报告结论'), casebook:tr('案例结论'), task:tr('任务摘要'),
    trace:tr('Perfetto 摘要'), reproduction:tr('复现采证'), artifact:tr('产物中心') }[kind];
  const label = [type,clean(title)].filter(Boolean).join(' · ');
  const reason = kind === 'artifact' ? tr('请从产物中心选择具体文本文件。') :
    kind !== 'task' && !UUID.test(id) ? tr('记录引用无效') : '';
  return { kind, id, label, reason, selected:false };
}

async function analysisInput(service, { id, links, issue }) {
  const direct = links === undefined;
  if (direct) links = [{ kind:'reproduction', id }];
  if (!Array.isArray(links) || links.length > 1000) throw invalid();
  const materials = links.map(describe);
  if (new Set(materials.map(row => row.kind + ':' + row.id)).size !== materials.length) throw invalid();
  const captures = materials.filter(row => row.kind === 'reproduction');
  const first = captures[0];
  let current;
  if (first) {
    current = await service.load(first.id).catch(() => null);
    if (direct && !current) throw invalid();
    if (!current || !finished(current)) {
      if (direct) throw Error(tr('请先结束采集，再准备分析预览。'));
      first.reason = tr('记录未完成或不可读取');
    } else {
      first.label = tr('本次复现') + ' · ' + clean(current.title);
      first.selected = true;
      first.bytes = textFiles(current).reduce((sum,row) => sum + row.bytes,0);
    }
    const baseline = current?.retestOf;
    if (direct && UUID.test(baseline)) {
      const prior = await service.load(baseline).catch(() => null);
      materials.push(describe({ kind:'reproduction', id:baseline, title:prior?.title }));
    }
    const before = baseline ? materials.find(row => row.kind === 'reproduction' && row.id === baseline && row !== first) : captures[1];
    if (before && !before.reason) {
      before.selected = true;
      before.label = (baseline ? tr('复测基线') : tr('另一份复现')) + ' · ' + before.label;
    }
    materials.sort((a,b) => Number(b === first) - Number(a === first) || Number(b === before) - Number(a === before));
  }
  let slots = 6;
  for (const row of materials) {
    if (row.kind !== 'reproduction' && !row.reason && slots > 0) { row.selected = true; slots--; }
  }
  const title = clean(issue?.title || current?.title);
  if (!title) throw invalid();
  const notes = Object.fromEntries(['title','observed','cause','excluded','next','verification','notes','firmware','packageName']
    .filter(key => typeof issue?.[key] === 'string' && issue[key]).map(key => [key, issue[key].slice(0,8000)]));
  return { origin:'reproduction', title, deviceId:clean(issue?.deviceId || current?.deviceId).slice(0,160), materials,
    question:tr('请结合所选复现证据分析问题，区分事实、推测和仍需验证的信息。'),
    text:JSON.stringify({ userNotes:issue ? notes : { title } },null,2),
    timeBasis:tr('问题描述由用户提供，不是设备实测结果。') };
}

function selected(materials, indexes) {
  if (indexes === undefined) indexes = materials.flatMap((row,i) => row.selected ? [i] : []);
  if (!Array.isArray(indexes) || indexes.length !== new Set(indexes).size || indexes.length > 31 ||
      indexes.some(i => !Number.isSafeInteger(i) || !materials[i] || materials[i].reason) ||
      (!indexes.length && materials.length)) throw invalid();
  return indexes.map(i => materials[i]);
}

const unreadable = label => Object.assign(Error(tr('无法读取“{0}”，请重试或取消勾选，未发送。',{0:label})),
  { code:'AI_LINK_UNAVAILABLE', safe:true });

// Do not trust paths from the UI or follow a replaced file during a lengthy
// preview. One chunk in flight; preserve UTF-8 boundaries across reads.
async function* chunks(store, id, file, signal) {
  let handle;
  try {
    const filename = await store.filePath(id,file.name,true);
    const initial = await fs.lstat(filename);
    const matches = stat => stat.isFile() && stat.nlink === 1 && stat.size === file.bytes &&
      initial.dev === stat.dev && initial.ino === stat.ino && initial.mtimeMs === stat.mtimeMs;
    if (!matches(initial)) throw invalid();
    handle = await fs.open(filename,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    if (!matches(await handle.stat())) throw invalid();
    const decoder = new StringDecoder('utf8'), buffer = Buffer.allocUnsafe(64 * 1024);
    let at = 0;
    while (at < initial.size) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer,0,Math.min(buffer.length,initial.size-at),at);
      if (!bytesRead) throw invalid();
      at += bytesRead;
      yield decoder.write(buffer.subarray(0,bytesRead));
    }
    const tail = decoder.end();
    if (tail) yield tail;
    if (!matches(await handle.stat()) || !matches(await fs.lstat(await store.filePath(id,file.name,true)))) throw invalid();
  } catch {
    signal.throwIfAborted();
    throw unreadable(clean(file.label));
  } finally { await handle?.close(); }
}

async function captureSources(link, session, sessions, service, signal, scope, selection) {
  const insights = require('./reproduction-insights.cjs');
  const baseline = sessions.get(session.retestOf);
  const comparable = baseline && !!session.selection && !!baseline.selection &&
    insights.compatible(session,baseline) && baseline.startedAt <= session.startedAt;
  const comparison = comparable ? insights.compareConditions(baseline,session) : { comparable:false };
  const files = textFiles(session);
  // Don't leak omitted text via the summary when a filter is active, or
  // scan a large recording a second time just to reconstruct local hints.
  const compact = scope === 'full' && !selection.keywords && !selection.from && !selection.to &&
    !selection.maxLines && files.reduce((sum,file) => sum + file.bytes,0) <= 1024 * 1024;
  const current = compact ? await insights.summarize(service.store,session).catch(() => null) : null;
  const information = { title:session.title, startedAt:session.startedAt, endedAt:session.endedAt, status:session.status,
    markers:session.markers, warnings:session.warnings, comparison,
    ...(current && { metrics:current.metrics, counts:current.counts, lines:current.lines,
      crashes:current.crashes, findings:current.findings, incomplete:current.incomplete }) };
  const common = { target:session.deviceId, capturedAt:session.startedAt, platform:session.deviceId.startsWith('hdc:')?'harmony':'android',
    timeBasis:tr('标记按本机时间记录，各来源设备时钟未经同步。') };
  const guidance = comparison.comparable ? tr('本机扫描线索，非根因结论。行号按各自日志文件定位，采样峰值不代表持续时间。')
    : tr('未核实对照条件，仅作独立证据，不得据此判定改善或回归。');
  const sources = [{ ...common, label:link.label, kind:'text', text:guidance+'\n'+JSON.stringify(information,null,2),
    truncated:session.status !== 'completed' || !!current?.partial }];
  for (const file of files) {
    const kind = file.name.startsWith('serial-')?'serial':file.name.startsWith('ssh-')?'ssh':'log';
    const coverage = scope === 'recent' ? tr('近期片段') : tr('全部原文');
    sources.push({ ...common, label:[link.label, clean(file.label), coverage].join(' · '), kind,
      textChunks:()=>chunks(service.store,session.id,file,signal), truncated:file.truncated });
  }
  return sources;
}

async function summary(link,{ trace, task, report },signal) {
  if (link.kind === 'trace') {
    const job = await trace(link.id);
    if (!job?.summary) throw invalid();
    const { startMs, endMs, eventCount, anomalyCounts, unverified, clipped, events } = job.summary;
    return { text:JSON.stringify({ scene:job.scene, startMs, endMs, eventCount, anomalyCounts, unverified, clipped,
      examples:events },null,2), truncated:!!clipped || eventCount > (events?.length || 0) };
  }
  if (link.kind === 'task') return task(link.id);
  const value = await report(link,signal);
  return { text:JSON.stringify({ question:value.question, result:value.result, review:value.review },null,2) };
}

async function linkedEvidence(materials, { indexes, sources, signal, processor, now, scope='full', selection={} }) {
  if (!['full','recent'].includes(scope)) throw invalid();
  const chosen = selected(materials,indexes);
  const sessions = new Map(), raw = [];
  let reading;
  try {
    for (const link of chosen) {
      if (signal.aborted) throw invalid();
      if (link.kind !== 'reproduction') continue;
      reading = link;
      const session = await sources.service.load(link.id);
      if (!finished(session)) throw invalid();
      sessions.set(link.id,session);
    }
    for (const link of chosen) {
      if (signal.aborted) throw invalid();
      reading = link;
      if (link.kind === 'reproduction') {
        raw.push(...await captureSources(link, sessions.get(link.id), sessions, sources.service, signal, scope, selection));
      } else {
        const item = await summary(link,sources,signal);
        if (!item?.text) throw invalid();
        raw.push({ label:link.label, kind:'text', text:item.text, truncated:item.truncated,
          timeBasis:tr('关联记录的摘要，不代表完整原始证据。') });
      }
    }
  } catch {
    if (signal.aborted) throw Object.assign(Error(tr('操作已取消')),{code:'CANCELLED'});
    throw unreadable(reading.label);
  }
  if (raw.length > 31) throw invalid();
  if (!raw.length) return [];
  const logSelection = scope === 'recent' ? { ...selection, maxLines:Math.min(500,selection.maxLines || 500) } : selection;
  return (await freezeMaterials(raw,logSelection,now,{processor,signal,filterTextChunksOnly:true})).entries;
}
module.exports = { analysisInput, linkedEvidence };
