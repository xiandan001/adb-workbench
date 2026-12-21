import { useEffect,useState } from 'react';
import { Activity, ArrowUpRight, RotateCcw, Sparkles } from 'lucide-react';
import { tr,useLocale } from '../shared/i18n.js';
import { attachCapture, captureOwners, issues } from '../shared/deskBook.js';

const explain=()=>({
  crash:[tr('应用崩溃'),tr('先核对进程名，再看异常链和首个业务栈帧。')],
  memory:[tr('内存不足'),tr('核对被终止的进程和内存趋势，排除系统回收。')],
  anr:[tr('应用未响应'),tr('查看同一进程的主线程栈与阻塞时间。')],
  exception:[tr('异常堆栈'),tr('检查异常是否被捕获，并核对对应代码行。')],
  denied:[tr('权限拒绝'),tr('核对调用方与被拒绝的权限。')],
  stall:[tr('掉帧'),tr('在同一操作区间用 Perfetto 核对主线程和渲染。')],
  storage:[tr('存储异常'),tr('检查可用空间及读写失败路径。')],
  timeout:[tr('网络异常'),tr('区分域名解析、连接和读取超时。')],
  dns:[tr('域名解析失败'),tr('核对发起请求的进程和域名，再检查网络与 DNS。不能仅据此判断整机断网。')],
});

function ReceiptTime({offsetMs}){
  return <span className="tabular-nums">{tr('本机接收时间')} {Number.isFinite(offsetMs)?'+'+(offsetMs/1000).toFixed(2)+' s':tr('未记录')}</span>;
}

function LogSource({finding}){
  if(!finding.tag)return null;
  return <span className="break-all">{tr('日志标签')} {finding.tag} · {tr('进程号')} {finding.pid} · </span>;
}

function CaptureGaps({session}){
  const segments=Array.isArray(session.segments)?session.segments:[];
  if(!segments.some(row=>row.gap))return null;
  const sec=value=>(value/1000).toFixed(1)+' s';
  return <details className="rounded-lg bg-amber-500/10 px-3 py-2">
    <summary className="cursor-pointer">{tr('设备连接发生变化，缺口期间未合并设备数据。')} · {tr('共 {0} 段',{0:segments.length})}</summary>
    {segments.map((segment,i)=><div key={i} className="mt-1 flex flex-wrap gap-x-3 tabular-nums">
      <span>#{i+1} · {sec(segment.startMs)} – {sec(segment.endMs??(session.endedAt-session.startedAt))}</span>
      {segment.gap&&<span className="text-amber-600">
        {segment.gap==='different'?tr('设备不符'):segment.gap==='unknown'?tr('身份未核实'):tr('连接中断')}
        {' · '}{sec(segment.endMs)} – {sec(segments[i+1]?.startMs??(session.endedAt-session.startedAt))}
      </span>}
    </div>)}
  </details>;
}

function foregroundNote(row){
  if(typeof row.foregroundMismatch==='string'&&row.foregroundMismatch)
    return tr('采样时前台曾为 {0}，与目标应用不符。',{0:row.foregroundMismatch});
  return row.foregroundUnverified?tr('部分样本未能确认前台应用。'):'';
}

function CaptureTarget({session}){
  const row=session.conditions;
  if(!row||(!row.packageName&&!session.selection?.performance))return null;
  const value=key=>typeof row[key]==='string'&&row[key]||tr('未验证');
  const note=foregroundNote(row);
  return <div className="select-text break-all text-xs leading-5">
    {tr('目标应用')} · {value('packageName')} <span className="ml-2">{tr('应用版本')} · {value('appVersion')}</span>
    {session.selection?.performance&&<p>{tr('最近采样前台')} · {value('foregroundPackage')}</p>}
    {note&&<p className="text-amber-600">{note}</p>}
  </div>;
}

function RetestConditions({comparison}){
  const {before,after,identity,comparable}=comparison;
  const fields=[['packageName',tr('应用包名')],['appVersion',tr('应用版本')],['firmware',tr('固件版本')],
    ['foregroundPackage',tr('最近采样前台')]];
  const changed=fields.some(([key])=>before[key]!==after[key]);
  return <details open={changed||!comparable} className="mb-2 rounded-lg border border-current/10 px-3 py-2">
    <summary className="cursor-pointer">
      {identity==='same'?tr('已核实为同一台设备'):identity==='different'?tr('设备不符'):tr('身份未核实')}
      {!comparable&&<span className="text-amber-600"> · {tr('无法核实为同一设备和应用，不作直接对比。')}</span>}
    </summary>
    {foregroundNote(before)&&<p className="text-amber-600">{tr('上次')} · {foregroundNote(before)}</p>}
    {fields.map(([key,label])=><div key={key} className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 break-all">
      <span className="opacity-70">{label}</span>
      <span className={before[key]!==after[key]?'font-medium text-amber-600':''}>
        {before[key]||tr('未验证')}{before[key]!==after[key]&&' → '+(after[key]||tr('未验证'))}
      </span>
    </div>)}
  </details>;
}

function CaptureMetrics({now,previous,theme}){
  const labels={cpu:tr('CPU 峰值'),memory:tr('内存峰值'),temperature:tr('电池温度'),thermal:tr('热区温度'),
    fps:tr('前台区间平均帧率最低值'),refreshRate:tr('屏幕刷新率')};
  return <div className="grid grid-cols-2 gap-2">
    {Object.entries(now.metrics).map(([key,m])=>{
      const prior=previous?.comparable!==false&&previous?.metrics[key];
      const sameSensor=key!=='thermal'||(m.sensor&&prior?.sensor===m.sensor);
      return <div key={key} className="min-w-0 rounded-lg border border-current/10 px-3 py-2">
        <span className={theme.textMuted}>{labels[key]}{(m.source||key==='refreshRate')&&' · '+tr('峰值')}{m.sensor&&' · '+m.sensor}</span>
        <div className="font-semibold tabular-nums">
          {prior&&sameSensor?prior.peak+' → ':null}{m.peak}{m.unit?' '+m.unit:key==='fps'?' FPS':'%'}
          <small className="ml-2 font-normal opacity-75">{Number.isFinite(m.offsetMs)?(m.offsetMs/1000).toFixed(1)+' s':''}</small>
        </div>
      </div>;
    })}
    {!now.metrics.temperature&&!now.metrics.thermal&&<small className={theme.textMuted}>{tr('温度缺测')}</small>}
    {!now.metrics.fps&&<small className={theme.textMuted}>{tr('未测得前台帧率')}</small>}
  </div>;
}

function Compare({now,previous,comparison}){
  const labels=explain();
  const evidence=Object.keys({...previous.counts,...now.counts});
  return <div className="border-t border-current/10 pt-3">
    <div className="flex items-center gap-2 font-semibold">{tr('复测对比')}
      <small className="font-normal opacity-70">{tr('上次 → 本次')} · {Math.round(previous.elapsedMs/1000)} s → {Math.round(now.elapsedMs/1000)} s</small>
    </div>
    {(now.partial||previous.partial||Math.abs(now.elapsedMs-previous.elapsedMs)>3000)&&
      <p className="mt-1 text-amber-500">{tr('采集时长不同或有缺口，不能据此判定修复。')}</p>}
    {comparison&&<RetestConditions comparison={comparison}/>}
    {previous.comparable!==false&&evidence.map(key=><div key={key} className="flex items-center justify-between py-1">
      <span>{labels[key]?.[0]}</span>
      <strong className="tabular-nums">{previous.lines?previous.counts[key]||0:'—'} → {now.lines?now.counts[key]||0:'—'}</strong>
    </div>)}
    {previous.comparable!==false&&previous.crashes?.map(group=>{
      const same=now.crashes?.find(row=>row.fingerprint===group.fingerprint);
      if(!group.process||!group.cause||!group.frame)return null;
      return <div className="break-all border-l-2 border-current/20 pl-2" key={group.fingerprint}>
        <strong className={same?'text-red-500':''}>{same?tr('相同崩溃再次出现'):now.lines&&!now.partial?tr('本次未命中相同堆栈'):tr('证据不足')}</strong>
        <div>{group.process} · {group.cause}</div><code>{group.frame}</code>
      </div>;
    })}
    <p className="mt-1 opacity-75">{tr('统计为日志命中次数，不等于故障次数。未命中不代表已修复。')}</p>
  </div>;
}

export default function ReproductionInsights({session,openIssue,issueId,devices,busy,onRepeat,onAnalyze,onLeaveForIde,button,theme,viewOnly}){
  useLocale();
  const [result,set]=useState(null),[picker,choose]=useState(null),[error,fail]=useState('');
  const [linking,link]=useState(false);
  useEffect(()=>{
    let current=true;
    window.electronAPI.reproductionReview(session.id).then(row=>{
      if(!row?.ok)throw Error(row?.error||tr('证据读取失败。'));
      if(current)set(row);
    }).catch(reason=>{if(current)fail(reason.message);});
    return ()=>{current=false;};
  },[session.id]);
  const {now,previous}=result||{};
  const hints=explain();
  const canRepeat=!viewOnly&&!session.automatic&&session.status!=='interrupted'&&devices.some(d=>d.id===session.deviceId&&d.status==='device');
  const top=now?.findings[0];
  function locate(text){
    onLeaveForIde?.();
    window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{
      title:session.title,text,baselineId:session.id,issueId,deviceId:session.deviceId,
      packageName:session.conditions?.packageName||'',
    }}));
  }
  const fatal=now?.crashes?.find(row=>row.line===top?.line);
  const frame=fatal?.frame||top?.context.find(row=>/\.(?:java|kt|cpp|js|tsx?):\d+/i.test(row.text))?.text;
  const go=async(repeat,selected=issueId)=>{
    if(linking||busy||(repeat&&!canRepeat))return;
    link(true);fail('');
    try{
      const candidates=captureOwners(await issues(),session,selected);
      if(candidates.length>1){choose({repeat,candidates});return;}
      choose(null);
      if(repeat)return await onRepeat(candidates[0]);
      const target=await attachCapture(session,candidates[0]?.id);
      openIssue(target.id);
    }catch{fail(tr('未能保存问题，请检查本机可用空间。'));}
    finally{link(false);}
  };
  return <section className={`space-y-3 rounded-xl border p-4 text-xs leading-5 ${theme.card}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 text-sm font-semibold"><Activity size={16} className="text-emerald-500"/>
        {now?tr('本次发现'):tr('正在核对日志与性能…')}</h4>
      {now&&<span className={theme.textMuted}>{tr('日志 {0} 行 · 性能 {1} 次',{0:now.lines,1:now.samples})}</span>}
    </div>
    {error&&<p role="alert" className="text-red-500">{error}</p>}
    {now&&<>
      {top?<div className="rounded-lg bg-amber-500/10 p-3">
        <strong>{hints[top.kind][0]} × {top.count}</strong>
        <p className="mt-1 select-text break-all font-mono">{fatal?.cause||top.example}</p>
        <p className="break-all select-text">{fatal?.process?fatal.process+' · ':<LogSource finding={top}/>}L{top.line} · <ReceiptTime offsetMs={top.offsetMs}/></p>
        {!fatal?.process&&top.tag&&<p className={theme.textMuted}>{tr('来自整机日志，尚未确认与目标应用有关。')}</p>}
        {frame&&<button className="max-w-full break-all text-left font-mono underline" title={tr('IDE 调试')} onClick={()=>
          locate([frame,...top.context.map(row=>row.text)].join('\n'))}>{frame} ↗</button>}
        <p className="mt-1">{hints[top.kind][1]}</p>
        {fatal?.chain.length>0&&<details><summary className="cursor-pointer">{tr('异常链')}</summary>
          {fatal.chain.map(row=><p key={row.line} className="break-all select-text">L{row.line} · {row.text}</p>)}</details>}
      </div>:<p>{now.lines?tr('未命中常见故障特征。请围绕问题标记核对日志与性能。'):tr('没有可用日志，请核对采集来源。')}</p>}
      {now.partial&&<p className="text-amber-500">{tr('证据不完整，结论仅供排查。')}</p>}
      <CaptureGaps session={session}/>
      {(now.samples>0||session.selection?.performance)&&<CaptureMetrics {...{now,previous,theme}}/>}

      {previous?<Compare {...{now,previous}} comparison={result.comparison}/>:session.retestOf&&<p>{tr('上次记录不可用，无法对比。')}</p>}
      {!!top&&<details>
        <summary className="cursor-pointer text-emerald-500">{tr('查看证据')} · {now.findings.length} / {now.groups}</summary>
        <div className="max-h-64 overflow-auto">{now.findings.map(row=><div key={row.line+row.kind} className="select-text border-b border-current/10 py-2">
          <strong>{hints[row.kind][0]} × {row.count} · {now.file} L{row.line}</strong> · <LogSource finding={row}/> <ReceiptTime offsetMs={row.offsetMs}/>
          <pre className="whitespace-pre-wrap break-all">{[...row.context,{line:row.line,text:row.example}].sort((a,b)=>a.line-b.line).map(r=>'L'+r.line+'  '+r.text).join('\n')}</pre>
          <p>{hints[row.kind][1]}</p>
          {row.context.some(line=>/\.(?:java|kt|cpp|js|tsx?):\d+/i.test(line.text))&&<button type="button" className={button}
            onClick={()=>locate(row.context.map(item=>item.text).join('\n'))}>{tr('IDE 调试')}</button>}
        </div>)}</div>
      </details>}
    </>}
    <div className="flex flex-wrap gap-2">
      <button className={button} disabled={busy} onClick={onAnalyze}><Sparkles size={14}/>{tr('AI 分析')}</button>
      {openIssue&&<button className={button} disabled={busy||linking} onClick={()=>go(false)}>{tr('问题工作区')}<ArrowUpRight size={14}/></button>}
      {!session.automatic&&<button className={button} disabled={busy||linking||!canRepeat} onClick={()=>go(true)}><RotateCcw size={14}/>{tr('按原条件复测')}</button>}
    </div>
    {picker&&<div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-current/10 p-2">
      <div className="flex items-center justify-between">{tr('请选择本次关联的问题')}
        <button className={button} onClick={()=>choose(null)}>{tr('取消')}</button>
      </div>
      {picker.candidates.map(item=><button key={item.id} className={button+' w-full justify-start'} disabled={linking||busy}
        onClick={()=>go(picker.repeat,item.id)}><span className="truncate">{[item.project,item.title].filter(Boolean).join(' · ')}</span>
        <small>{item.id.slice(0,8)}</small></button>)}
    </div>}
    {!session.automatic&&!canRepeat&&<p className={theme.textMuted}>{viewOnly?tr('设备、应用或项目不匹配，仅可查看记录。'):tr('请连接原设备并核对上次采集是否完成。')}</p>}
  </section>;
}

export { CaptureTarget };
