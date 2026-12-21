import {tr} from './i18n.js';
import {guidance,sectionNames} from './traceLabels.js';

function intersects(row,scope){
  if(scope.pid!=null&&row.pid!=null&&scope.pid!==row.pid)return false;
  if(scope.tid!=null&&row.tid!=null&&scope.tid!==row.tid)return false;
  if(!Number.isFinite(scope.startMs))return true;
  return row.startMs<scope.endMs&&(row.endMs??row.startMs+(row.durationMs||0))>=scope.startMs;
}

function metric(kind,row){
  const id=row.id==null?'':' #'+String(row.id).slice(0,64);
  const duration=Number.isFinite(row.durationMs)?row.durationMs+' ms':row.sample;
  return [kind+id,Number.isFinite(row.startMs)&&'@'+row.startMs+' ms',row.pid!=null&&'PID '+row.pid,
    row.tid!=null&&'TID '+row.tid,row.state,row.counter,duration].filter(value=>value||value===0).join(' · ');
}

export function draftTraceIssue({report,analysis,selection,turn,preview,project,packageName}){
  const scope=preview?.evidence.scope||selection||{};
  const names=sectionNames(),tips=guidance();
  const findings=(analysis?.findings||[]).filter(item=>intersects(item,scope)).slice(0,8);
  const samples=(preview?.evidence.groups||[]).flatMap(group=>group.rows.map(row=>({
    kind:group.hintOnly?group.kind+' · '+tr('名称线索'):group.kind,...row.numeric})));
  const selected=selection?.label&&selection.endMs>selection.startMs?
    [{...selection,kind:selection.label,durationMs:selection.endMs-selection.startMs}]:[];
  const events=(samples.length?samples:findings.length?findings:selected).slice(0,24);
  const facts=events.map(row=>metric(names[row.kind]||row.kind,row));
  const title=['Perfetto',preview?.question||selection?.label||findings[0]?.label||packageName||tr('追踪分析')].join(' · ').slice(0,180);
  const range=Number.isFinite(scope.startMs)?scope.startMs+' – '+scope.endMs+' ms':tr('整份跟踪');
  const conjectures=turn?.result.hypotheses?.filter(item=>typeof item==='string')||[];
  const reasons=conjectures.length?conjectures:turn?.result.summary?[turn.result.summary]:[];
  const suggestions=[...new Set([...(turn?.result.nextSteps||[]),...findings.map(item=>tips[item.kind])].filter(Boolean))];
  const links=[{kind:'trace',id:report.id,title}];
  if(report.reproductionId)links.push({kind:'reproduction',id:report.reproductionId,title:tr('Perfetto 联合采证')});
  if(turn?.historyId)links.push({kind:'history',id:turn.historyId,title:preview.question});
  const issue={title,project:project?.name||'',packageName,deviceId:report.deviceId||'',firmware:report.firmware||'',phase:'new',links,
    observed:[range,...findings.map(item=>item.label).filter(Boolean),...facts.slice(0,3)].join('\n').slice(0,4000),
    cause:reasons.length?tr('待验证的推测')+'\n'+reasons.join('\n').slice(0,4000):tr('证据不足，暂不能确认根因。'),
    notes:[report.model,report.appVersion,report.refreshHz&&report.refreshHz+' Hz',report.id,
      ...(facts.length?facts:[tr('未找到证据')])].filter(Boolean).join('\n'),
    verification:[tr('按相同设备、版本和操作步骤复测，对比同一区间的指标。'),...suggestions].join('\n').slice(0,4000)};
  return {issue,events,range};
}

export function issueSections(issue){
  return [[tr('现象'),issue.observed],[tr('原因'),issue.cause],[tr('证据'),issue.notes],[tr('复测建议'),issue.verification]];
}

const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function traceIssueHtml(issue,images){
  const fields=issueSections(issue).map(([heading,text])=>'<h2>'+escape(heading)+'</h2><pre>'+escape(text)+'</pre>');
  const figures=images.filter(image=>/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(image?.url))
    .map(image=>'<figure><figcaption>'+escape(image.title)+'</figcaption><img src="'+image.url+'"></figure>');
  return ['<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">',
    '<title>'+escape(issue.title)+'</title>',
    '<style>body{margin:4% auto;max-width:900px;padding:20px;color:#173833;font:15px/1.6 system-ui;overflow-wrap:anywhere}h1{font-size:24px}h2{font-size:17px;border-bottom:1px solid #cfdcd9}pre{white-space:pre-wrap;font:inherit}img{max-width:100%}figure{margin:20px 0}</style>',
    '<h1>'+escape(issue.title)+'</h1>',escape([issue.project,issue.packageName,issue.firmware].filter(Boolean).join(' · ')),
    ...fields,...figures].join('\n');
}

export function evidenceImage(workspace,{events,range}){
  const rails=[...workspace?.querySelectorAll('.tp-rail canvas')||[]].filter(row=>row.width&&row.clientWidth).slice(0,10);
  const rows=rails.length?rails:events.filter(row=>row.durationMs>0).slice(0,10);
  if(!rows.length)return null;
  const canvas=document.createElement('canvas');
  canvas.width=1080;canvas.height=64+rows.length*40;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#f7faf9';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.font='bold 18px sans-serif';ctx.fillStyle='#123731';ctx.fillText('Perfetto  ·  '+range,18,30,1040);
  ctx.font='14px sans-serif';
  const max=rails.length?1:Math.max(...rows.map(row=>row.durationMs));
  rows.forEach((row,index)=>{
    const y=48+index*40;
    ctx.fillStyle='#123731';
    if(rails.length){
      ctx.fillText(row.getAttribute('aria-label')||'',18,y+22,220);
      ctx.drawImage(row,250,y,810,34);
    }else{
      ctx.fillText(metric(row.kind,row),18,y+22,450);
      ctx.fillStyle='#138471';ctx.fillRect(480,y+4,Math.max(2,570*row.durationMs/max),25);
    }
  });
  return {url:canvas.toDataURL(),title:rails.length?tr('时间线截图'):tr('耗时证据图')};
}
