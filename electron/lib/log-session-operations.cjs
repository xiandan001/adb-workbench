const { tr } = require('./localization.cjs');
const { redactText } = require('./feedback-policy.cjs');
const { createHash } = require('node:crypto');

function identity(session) {
  const platforms = [...new Set(session.entries.map(entry => ['android', 'harmony'].includes(entry.platform) ? entry.platform : '').filter(Boolean))];
  const stamps=session.entries.map(time);
  const first=stamps[0], last=stamps.at(-1);
  const timed=Boolean(first && stamps.every((s,i)=>s && s.basis===first.basis && (!i || s.value>=stamps[i-1].value)));
  const info=session.retest, declared=Number.isSafeInteger(info?.beforeMs)&&Number.isSafeInteger(info?.afterMs);
  const durationMs=timed ? declared ? info.beforeMs+info.afterMs : last.value-first.value : null;
  const gap=session.truncated===true || session.entries.some(e=>e.tag==='VeyloGap');
  const foreign=session.entries.some(e=>e.deviceId && e.deviceId!==session.deviceId);
  return { id: session.id, name: session.name, entryCount: session.entries.length, deviceId: session.deviceId || '', source: session.source,
    scene:info?.scene || '',metrics:info?.metrics || {},rounds:info?.rounds, durationMs,
    gap, foreign, basis:timed?first.basis:'unknown',
    platform: platforms.length === 1 ? platforms[0] : platforms.length ? 'mixed' : session.deviceId?.startsWith('hdc:') ? 'harmony' : 'unknown' };
}
function time(entry) {
  if ((entry.source === 'realtime' || entry.clockBasis === 'received') && Number.isFinite(entry.receivedAt)) return { value: entry.receivedAt, basis: 'received' };
  if (entry.clockBasis && !['unknown', 'device-local-year-unknown'].includes(entry.clockBasis) && Number.isFinite(entry.ts)) return { value: entry.ts, basis: entry.clockBasis };
  return null;
}
function groupRows(entries) {
  const groups = new Map(), sequence=[]; let issueEntries = 0;
  for (const [index,entry] of entries.entries()) {
    if (entry.tag==='VeyloGap') continue;
    if (!['E', 'F'].includes(entry.level) && !/crash|fatal|exception|\banr\b|watchdog|app_freeze/i.test(entry.message || entry.raw)) continue;
    issueEntries++;
    const message = String(entry.message || entry.raw);
    const tag = String(entry.tag || '').slice(0, 200), level = String(entry.level || '').slice(0, 8);
    const key = createHash('sha256').update(JSON.stringify([String(entry.level || ''), String(entry.tag || ''), String(entry.pkg || entry.processName || '')])).update('\0').update(message).digest('hex');
    const signature = [level, tag, message.slice(0, 240)].join(' · ');
    const row = groups.get(key) || { index, id: key, signature, tag, level, count: 0, first: null, last: null, mixedTime: false };
    sequence.push({key:row.id,index});
    row.count++;
    const at = time(entry);
    if (!at) { row.first = null; row.last = null; row.mixedTime = true; }
    else if (!row.mixedTime) {
      if (row.first && row.first.basis !== at.basis) { row.first = null; row.last = null; row.mixedTime = true; }
      else { if (!row.first || at.value < row.first.value) row.first = at; if (!row.last || at.value > row.last.value) row.last = at; }
    }
    groups.set(key, row);
  }
  return { groups, issueEntries, sequence };
}
function evidence(entries,index) {
  if(index===undefined)return null;
  const row=entries[index];
  const left=Math.max(0,index-1);
  return {line:row.lineNumber||index+1,file:row.fileName||'',context:entries.slice(left,index+2).flatMap((entry,i)=>
    entry.fileId===row.fileId?[{line:entry.lineNumber||left+i+1,text:String(entry.raw).slice(0,400),match:left+i===index}]:[])};
}
function firstDifference(before,after,left,right) {
  const detail=(entries,v)=>v ? { preview:evidence(entries,v.index), stamp:time(entries[v.index]) } : null;
  for (let i=0;i<Math.max(left.length,right.length);i++) {
    if(left[i]?.key===right[i]?.key)continue;
    return {position:i+1,before:detail(before.entries,left[i]),after:detail(after.entries,right[i])};
  }
  return null;
}
function compareSessions(before, after) {
  const a = identity(before), b = identity(after), left = groupRows(before.entries), right = groupRows(after.entries);
  const comparable = Boolean(a.deviceId && a.deviceId === b.deviceId && a.source === b.source && a.platform !== 'mixed' && a.platform === b.platform &&
    !a.foreign && !b.foreign);
  const warnings=[];
  if(!comparable)warnings.push(tr('来源身份不同或不完整，仅列出数量变化，不能判断改善或退化。'));
  if(!a.scene || a.scene!==b.scene)warnings.push(tr('场景未记录或不一致，不能判断修复效果。'));
  if(a.gap || b.gap)warnings.push(tr('存在采集中断或截断，仅列出保留的证据。'));
  if(!a.durationMs || !b.durationMs || a.basis!==b.basis)warnings.push(tr('部分日志时间未知；未补造时间或计算速率。'));
  if(a.durationMs!==b.durationMs || before.retest?.beforeMs!==after.retest?.beforeMs ||
      before.retest?.afterMs!==after.retest?.afterMs || a.rounds!==b.rounds)
    warnings.push(tr('观察窗口或复测轮次不同，未计算变化率。'));
  const scope=session=>JSON.stringify([...(session.buffers || [])].sort())+'|'+JSON.stringify(session.filter || {})+'|'+
    JSON.stringify(session.timeRange || {kind:'all'});
  if(scope(before)!==scope(after))warnings.push(tr('日志缓冲区、筛选条件或时间范围不同。'));
  const rateComparable=warnings.length===0;
  const signatures = new Set([...left.groups.keys(), ...right.groups.keys()]);
  const summary={added:0,absent:0,more:0,fewer:0,same:0};
  const groups = [...signatures].map(key => {
    const l = left.groups.get(key), r = right.groups.get(key);
    const beforeCount=l?.count || 0, afterCount=r?.count || 0, delta=afterCount-beforeCount;
    const change=!l?'added':!r?'absent':delta===0?'same':delta>0?'more':'fewer';
    summary[change]++;
    return { id: key, signature: (l || r).signature, tag: (l || r).tag, level: (l || r).level, beforeCount, afterCount, delta, change,
      beforeFirst: l?.first || null, beforeLast: l?.last || null, afterFirst: r?.first || null, afterLast: r?.last || null };
  }).sort((a, b) => b.afterCount + b.beforeCount - a.afterCount - a.beforeCount);
  const visible=groups.slice(0,100);
  for(const group of visible) {
    group.beforeEvidence=evidence(before.entries,left.groups.get(group.id)?.index);
    group.afterEvidence=evidence(after.entries,right.groups.get(group.id)?.index);
    if(!rateComparable)continue;
    group.beforePerMinute=group.beforeCount*60000/a.durationMs;
    group.afterPerMinute=group.afterCount*60000/b.durationMs;
    if(a.rounds){
      group.beforePerRound=group.beforeCount/a.rounds;
      group.afterPerRound=group.afterCount/b.rounds;
    }
  }
  return {comparable,rateComparable,before:a,after:b,beforeIssueEntries:left.issueEntries,afterIssueEntries:right.issueEntries,
    firstDifference: rateComparable ? firstDifference(before,after,left.sequence,right.sequence) : null,
    summary,groupCount:groups.length,groupsLimited:groups.length>100,groups:visible,warnings};
}
function exportContents(session, { scope, format, redact, includeAi = false }) {
  if (!['filtered', 'loaded', 'issue'].includes(scope) || !['raw', 'bundle'].includes(format) || typeof redact !== 'boolean' || typeof includeAi !== 'boolean') throw new Error(tr('导出选项无效。'));
  const mask = text => redact ? redactText(text) : text;
  const raw = session.entries.map(entry => mask(entry.raw)).join('\n') + (session.entries.length ? '\n' : '');
  const markers = session.markers.map(marker => ({ ...marker, note: mask(marker.note), entry: { ...marker.entry, raw: mask(marker.entry.raw) },
    context: marker.context.map(entry => ({ ...entry, raw: mask(entry.raw) })) }));
  const report = includeAi ? session.aiTurns.map(turn => [mask(turn.header), mask(turn.content), mask(turn.reasoning)].filter(Boolean).join('\n\n')).join('\n\n---\n\n') : '';
  // Only declared export files are built; neither source session bytes nor evidence objects are modified.
  const maskValue = value => typeof value === 'string' ? mask(value) : Array.isArray(value) ? value.map(maskValue)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskValue(item)])) : value;
  return { raw, markers: maskValue(markers), report, title: mask(session.name),
    manifest: { version: 1, scope, entryCount: session.entries.length, markerCount: markers.length, aiIncluded: includeAi,
      source: session.source, filter: maskValue(session.filter || {}), timeRange: maskValue(session.timeRange || { kind: 'all' }),
      redacted: redact, truncated: session.truncated === true, originalRaw: !redact, warnings: [tr('导出仅包含已选择的有限日志范围，不代表完整设备历史。')] } };
}
module.exports = { compareSessions, exportContents };
