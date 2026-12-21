import {useRef,useState} from 'react';
import {tr,useLocale} from '../shared/i18n';

const template=()=>JSON.stringify({platform:'rk',product:'board-x',hardware:'hw3',builds:[1,2].map(order=>({
  order,parent:order-1,branch:'main',build:'v'+order,sha256:tr('替换为真实 SHA-256'),source:'CI #'+order,available:true
}))},null,2);

function SearchAdvice({state,scriptName,revision}) {
  const {plan,manifest}=state;
  const next=manifest.builds.find(b=>b.order===plan.next);
  const reasons={branch:tr('存在分支或构建关系不连续'),mixed:tr('通过与失败交错'),intermittent:tr('结果偶发或冲突'),unknown:tr('核验证据不足')};
  const build=n=>manifest.builds.find(b=>b.order===n)?.build;
  return <div className="space-y-2 break-words rounded-lg bg-current/5 p-3">
    <p>{manifest.platform.toUpperCase()} · {manifest.product} · {manifest.hardware} · {tr('规则版本')} {revision} · {state.conditions.slice(0,12)}</p>
    {plan.kind==='hold' ? <>
      <p className="text-amber-500">{tr('已停止二分推断')} · {plan.reasons.map(code=>reasons[code]).join(' · ')}</p>
      {plan.segments.length>0 && <p>{tr('疑似区间')} · {plan.segments.map(([a,b])=>build(a)+' → '+build(b)).join(' · ')}</p>}
      <p>{tr('待测构建')} · {plan.remaining.map(build).join(' · ') || '—'}</p>
    </> : plan.kind==='boundaries' ? <p>{tr('请关联同条件下较早的通过版本与较晚的失败版本。')}</p> :
      <p className="font-semibold">{tr('疑似区间')} · {build(plan.lower)} → {build(plan.upper)}</p>}
    {next && <>
      <p className="font-semibold text-emerald-500">{tr('推荐复测中间构建 {0}',{0:next.build})} · {next.source}</p>
      <p className="break-all font-mono">{tr('固件摘要')} · {next.sha256}</p>
      <p>{tr('沿用同一板卡、工位、输入和验收规则复测「{0}」。完成写入、刷后验收与压测后刷新趋势并关联。',{0:scriptName})}</p>
    </>}
    {plan.missing.length>0 && <p className="text-amber-500">{tr('构建间隙')} · {plan.missing.join(', ')}</p>}
    <p className="opacity-75">{tr('仅建议版本区间，不代表已确认代码原因；不会自动刷机或启动测试。')}</p>
  </div>;
}

export default function FirmwareBisect({snapshot,theme}){
  const locale=useLocale();
  const [open,setOpen]=useState(false),[state,setState]=useState(null);
  const [manifest,setManifest]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [families,setFamilies]=useState([]);
  const picker=useRef(null);
  const button='rounded-lg border px-3 py-2 disabled:opacity-50 '+theme.button.secondary;
  const labels={pass:tr('通过'),fail:tr('失败'),intermittent:tr('偶发'),unknown:tr('未验证')};
  const reasons={target:tr('板卡或工位不一致'),receipt:tr('缺少有效写入与刷后验收记录'),build:tr('构建、硬件修订或摘要未匹配')};
  async function request(action,taskId,content=manifest) {
    if(busy) return;
    setBusy(true);setError('');
    try {
      const result=await window.electronAPI.taskFirmwareBisect({action,reportRef:snapshot.reportRef,
        revision:state?.revision,taskId,...(['create','extend'].includes(action) && {manifest:content})});
      if (!result?.ok) throw Error(result?.error || tr('趋势数据不可用，请核对历史记录后重试。'));
      setState(result.state);setOpen(true);
      if(result.state) setManifest(JSON.stringify(result.state.manifest,null,2));
      if(action==='resume'&&window.electronAPI.firmwareLibrary){
        const groups=new Map();
        for(const platform of ['rk','mtk']){
          const {items=[]}=await window.electronAPI.firmwareLibrary(platform,{action:'list'});
          for(const {product,hardware,order,parent,source,branch,build,available,sha256} of items){
            if(result.state && (product!==result.state.manifest.product || hardware!==result.state.manifest.hardware || platform!==result.state.manifest.platform))continue;
            const key=JSON.stringify([platform,product,hardware]);
            if(!groups.has(key))groups.set(key,{platform,product,hardware,builds:[]});
            groups.get(key).builds.push({order,parent,source,branch,build,available,sha256});
          }
        }
        setFamilies([...groups.values()].filter(group=>group.builds.length>1));
      }
    } catch(e) {setError(e.message);}
    finally {setBusy(false);}
  }
  return <section className="space-y-2 border-t border-current/10 pt-3">
    <button type="button" disabled={busy || !snapshot.canBisect} className={button} aria-expanded={open}
      onClick={()=>open?setOpen(false):request('resume')}>{tr('定位首次异常区间')}</button>
    {!snapshot.canBisect && <span className="ml-2 opacity-75">{tr('请按固件查看完整用例，需有可核验板卡及工位。')}</span>}
    {error && <p role="alert" className="text-amber-500">{error}</p>}
    {open && <fieldset disabled={busy} className="min-w-0 space-y-3">
      {state && <>
        <SearchAdvice state={state} revision={snapshot.report.rules.revision} scriptName={snapshot.report.scriptName}/>
        {state.eligible.some(mark=>!state.active.some(item=>item.taskId===mark.taskId))&&
          <button type="button" className={button} onClick={()=>request('match')}>{tr('关联全部匹配的验收记录')}</button>}
        <div className="max-h-80 overflow-auto">
          <table className="w-full whitespace-nowrap text-left">
            <thead><tr>{[tr('构建顺序'),tr('版本'),tr('来源'),'SHA-256',tr('状态'),tr('关联核验结果')].map(title=><th key={title} className="p-2">{title}</th>)}</tr></thead>
            <tbody>{state.manifest.builds.map(build=>{
              const active=state.active.filter(mark=>mark.order===build.order);
              const options=state.eligible.filter(mark=>mark.order===build.order && !active.some(item=>item.taskId===mark.taskId));
              return <tr key={build.order} className={'border-t border-current/10 '+(state.plan.next===build.order?'bg-emerald-500/10':'')}>
                <td className="p-2">{build.parent} → {build.order}</td>
                <td className="p-2">{build.build} · {build.branch}</td>
                <td className="p-2">{build.source}</td>
                <td className="p-2 font-mono" title={build.sha256}>{build.sha256.slice(0,12)}…</td>
                <td className="p-2">{build.available?tr('可用'):tr('不可用')}</td>
                <td className="p-2">
                  {active.map(mark=><p key={mark.taskId}>{labels[mark.verdict]} · {mark.taskId}</p>)}
                  {options.map(mark=><button type="button" key={mark.taskId} title={mark.jobId+' · '+mark.runId}
                    className="mr-2 text-emerald-500 underline" onClick={()=>request('mark',mark.taskId)}>
                    {tr('关联')} · {mark.taskId} · {labels[mark.verdict]}</button>)}
                  {state.excluded.filter(row=>row.order===build.order).map(row=><p className="opacity-75" key={row.taskId}>{row.taskId} · {reasons[row.reason]}</p>)}
                  {!active.length && !options.length && !state.excluded.some(row=>row.order===build.order) && '—'}
                </td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <button type="button" disabled={!state.active.length} className={button} onClick={()=>request('undo')}>{tr('撤销最近关联')}</button>
        <details><summary className="cursor-pointer">{tr('搜索历史')} · {state.events.length}</summary>
          {state.events.map((event,i)=><p className="mt-1 break-all" key={i}>{new Date(event.at).toLocaleString(locale)} · {
            event.action==='undo'?tr('撤销最近关联'):event.action==='extend'?tr('补充构建'):labels[event.verdict]} · {
            [event.taskId,event.jobId,event.runId].filter(Boolean).join(' · ')} · {event.lower??'—'} → {event.upper??'—'} · {event.next??'—'}</p>)}
        </details>
      </>}
      <div className="flex flex-wrap gap-2">
        {families.map(family=><button key={JSON.stringify([family.platform,family.hardware,family.product])} type="button" className={button}
          onClick={()=>request(state?'extend':'create',undefined,JSON.stringify(family))}>
          {tr('固件版本库')} · {family.platform.toUpperCase()} · {family.product} / {family.hardware} · {family.builds.length}
        </button>)}
        <input hidden type="file" ref={picker} accept=".json" onChange={async e=>{
          const file=e.target.files?.[0];e.target.value='';
          if(!file)return;
          try{
            if(file.size>512000)throw Error();
            await request(state?'extend':'create',undefined,(await file.text()).replace(/^\uFEFF/,''));
          }catch{setError(tr('构建清单或搜索记录无效，请检查构建关系并重新加载。'));}
        }}/>
        <button type="button" className={button} onClick={()=>picker.current.click()}>{state ? tr('补充构建') : tr('导入构建清单')}</button>
      </div>
      <details>
        <summary className="cursor-pointer">{tr('手动编辑构建清单')}</summary>
        <p className="my-2 leading-5">{tr('粘贴同一产品线与硬件修订的 JSON，按构建序号和父构建排序，不按文件名。仅记录来源，不访问地址。')}</p>
        <textarea value={manifest} spellCheck={false} rows={8} maxLength={512000}
          aria-label={tr('导入构建清单')} onChange={event=>setManifest(event.target.value)}
          className={'w-full rounded-lg border p-2 font-mono '+theme.input}/>
        <div className="mt-2 flex gap-2">
          {!state && <button type="button" className={button} onClick={()=>setManifest(template())}>{tr('填入格式示例')}</button>}
          <button type="button" disabled={!manifest.trim()} className={button}
            onClick={()=>request(state?'extend':'create')}>{state?tr('补充构建'):tr('导入构建清单')}</button>
        </div>
      </details>
    </fieldset>}
  </section>;
}
