const { tr } = require('./localization.cjs');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');
const { redactText } = require('./feedback-policy.cjs');

const clean = value => redactWorkspaceText(redactText(String(value ?? '')));
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const time = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : '—';

function buildLogReport(session, {includeAi, scope}, input) {
  const {entries, aiTurns, evidence, markers} = session;
  const selected = new Map(entries.map(row=>[row.id,row.raw]));
  const marks = markers.map(marker=>[time(marker.createdAt),marker.note,marker.entry.raw].join(' · '));
  const data = input.report || {};
  const notes = name => typeof data[name] === 'string' ? data[name].slice(0,4000) : '';
  const issues = entries.filter(row=>['E','F','A'].includes(row.level) || row.tag==='VeyloGap');
  const context = issues.slice(0,100).map(row=>[row.timestamp || time(row.receivedAt ?? row.ts),row.tag,row.message || row.raw].filter(Boolean).join(' · '));
  const referenced = new Set();
  const answers = includeAi ? aiTurns.map(turn=>{
    for (const token of turn.content.match(/\[L[1-9]\d*\]/g)||[]) referenced.add(token.slice(1,-1));
    return [turn.header,turn.content].join('\n');
  }) : [];
  const citations = evidence.filter(row=>referenced.has(row.ref) && selected.get(row.id) === row.raw).map(row=>'['+row.ref+'] '+row.raw);
  const sections = [
    [tr('设备与范围'),[notes('model'),session.name,session.source,scope,tr('日志条数：{0}',{0:entries.length}),
      session.truncated ? tr('局部范围') : '',tr('导出仅包含已选择的有限日志范围，不代表完整设备历史。')]],
    [tr('复现步骤'),[notes('steps'), ...marks]],
    [tr('异常时间轴'),[tr('共 {0} 条异常候选，最多展示前 100 条。',{0:issues.length}), ...context]],
    [tr('性能变化'),[notes('metrics'), session.retest?.metrics && JSON.stringify(session.retest.metrics)]],
    [tr('AI 分析'),answers],
    [tr('关键证据'),[...citations, ...(!citations.length && !context.length ? entries.slice(0,8).map(row=>row.raw):[]),
      ...(referenced.size>citations.length ? [tr('部分引用不在所选日志范围内，未附原文。')] : [])]],
    [tr('验证步骤'),[notes('verify')]],
    [tr('复测结果'),[notes('result')]],
  ].map(([name,lines])=>[name,lines.filter(Boolean).map(clean).join('\n') || tr('未记录')]);
  const title=tr('AI 日志助手分析报告');
  const md = '# '+title+'\n\n'+sections.map(([name,body])=>'## '+name+'\n\n    '+body.replace(/\r\n?|\n/g,'\n    ')).join('\n\n');
  const html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>'+escape(title)+'</title>'+
    '<style>body{font:15px/1.65 system-ui;max-width:940px;color:#20353a;margin:40px auto;padding:0 24px}section{border-top:1px solid #d5e1e6;padding:12px 0}h1,h2{color:#076853}h2{font-size:17px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;background:#f4f8fa;padding:16px;border-radius:10px}</style></head><body><h1>'+escape(title)+'</h1>'+
    sections.map(([name,body])=>'<section><h2>'+escape(name)+'</h2><pre>'+escape(body)+'</pre></section>').join('')+'</body></html>';
  return {md,html};
}
module.exports={buildLogReport};
