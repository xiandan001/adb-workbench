import {useState} from 'react';
import {ClipboardCheck,Download,FolderOpen,Inbox} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {isDarkTheme} from '../shared/theme';
import SelectMenu from './SelectMenu.jsx';

const scenarios=()=>({boot:tr('无法开机'),black:tr('黑屏'),wifi:tr('无法联网'),app:tr('应用异常'),serial:tr('串口无响应'),freeze:tr('系统卡顿')});
const sources=()=>({observation:tr('现场观察'),serial:tr('串口'),photo:tr('图片'),log:tr('日志')});
const statuses=()=>({ok:tr('已采集'),unavailable:tr('材料不可用'),denied:tr('未获授权'),cancelled:tr('已中断'),space:tr('空间不足')});
function Body({source,text}) {
  if(!text)return '—';
  return source==='photo' ? <img loading="lazy" className="max-h-80 max-w-full rounded" src={'data:image/png;base64,'+text} alt={tr('现场附图')}/> :
    <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-current/5 p-2 text-xs">{text}</pre>;
}

export default function FieldInbox({theme}) {
  const locale=useLocale(),api=window.electronAPI;
  const [items,setItems]=useState([]);
  const [current,setCurrent]=useState(null);
  const [draft,setDraft]=useState(null),[baseline,setBaseline]=useState(''),[comparison,setComparison]=useState(null);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [run,setRun]=useState(''),[allow,authorize]=useState(false);
  if(!api?.artifactField)return null;
  const dark=isDarkTheme(theme);
  const button='rounded-lg border px-3 py-2 text-xs disabled:opacity-50 inline-flex items-center gap-1.5 '+theme.button.secondary;
  const input='min-w-0 rounded-lg border px-3 py-2 text-sm '+theme.input;
  const title=row=>(row.kind==='baseline'?tr('正常样本')+' · ':'')+scenarios()[row.scenario]+' · '+new Date(row.createdAt).toLocaleString(locale)+' · '+row.caseId.slice(0,8);
  const request=async(action,params={})=>{
    const result=await api.artifactField({action,...params});
    if(!result?.ok)throw Error(result?.error || tr('现场材料不可用，请核对本机权限、原问题编号与空间。'));
    return result.value;
  };
  async function action(operation){
    if(busy)return;
    setBusy(true);setMessage('');
    try{await operation();}catch(error){setMessage(error.message);}
    finally{setBusy(false);}
  }
  async function open(caseId){
    const row=await request('open',{caseId});
    setCurrent(row);setDraft(row.draft);setBaseline('');setComparison(null);setRun('');authorize(false);
  }
  async function refresh(caseId){
    const list=await request('list');
    setItems(list);
    if(list.length)await open(caseId || list[0].caseId);
  }
  const receive=()=>action(async()=>{
    const result=await request('receive');
    if(!result)return;
    await refresh(result.caseId);
    setMessage(result.duplicate?tr('现场包已接收过，已打开原记录。'):tr('完整性校验通过，不代表已验证发送者身份。'));
  });
  const caseId=current?.caseId;
  const baselines=items.filter(row=>row.kind==='baseline' && row.scenario===current?.scenario);
  const checklist=current && [scenarios()[current.scenario],tr('原问题编号：{0}',{0:caseId}),
    tr('请在现场助手选择“补充采集”，补充：{0}',{0:current.missing.map(source=>sources()[source]).join('、')})].join('\n');
  return <details className={`rounded-xl border p-4 text-sm ${theme.card} ${theme.text}`}
    onToggle={e=>{if(e.currentTarget.open && !current)void action(()=>refresh());}}>
    <summary className="cursor-pointer font-semibold"><Inbox size={16} className="mx-2 inline text-emerald-500"/>{tr('现场助手')} · {tr('离线接收')}</summary>
    <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3">
      <p className={`text-xs ${theme.textMuted}`}>{tr('保存单文件助手交给现场人员，用浏览器离线打开。接收后仅在本地核对材料，不自动发送。')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={()=>action(async()=>{
          if((await request('helper'))?.saved)setMessage(tr('离线现场助手已保存。'));
        })}><Download size={14}/>{tr('保存离线现场助手')}</button>
        <button type="button" className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs ${theme.button.primary}`} onClick={receive}>
          <FolderOpen size={14}/>{tr('接收现场包')}
        </button>
        {items.length>0 && <SelectMenu ariaLabel={tr('现场问题记录')} className="min-w-0 flex-1" compact disabled={busy}
          isDark={dark} value={caseId || ''} onChange={id=>action(()=>open(id))}
          options={items.map(row=>({value:row.caseId,label:title(row)}))}/>}
      </div>
      {message && <p role="status" className="break-words text-xs">{message}</p>}
      {current && <>
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section className="min-w-0 space-y-2 rounded-xl border border-current/10 p-3">
            <h4 className="font-semibold">{tr('故障时间线')} · {scenarios()[current.scenario]}</h4>
            <p className="break-all text-xs">{tr('原问题编号：{0}',{0:caseId})}</p>
            <p className={`text-xs ${theme.textMuted}`}>{tr('按现场时钟排序，跨机时间未经校准。')}</p>
            <div className="max-h-80 space-y-2 overflow-auto">
              {current.events.map(event=><details key={event.partId+event.source} open={event.source==='observation'}>
                <summary className="cursor-pointer break-all text-xs">
                  {new Date(event.at).toLocaleString(locale)} · {sources()[event.source]} · {statuses()[event.status]} · {event.partId.slice(0,8)}
                </summary>
                <Body {...event}/>
              </details>)}
            </div>
            <details><summary className="cursor-pointer text-xs">{tr('查看校验摘要')}</summary>
              {current.parts.map(part=><p className="break-all font-mono text-xs" key={part.id}>{part.id} · {part.sha256}</p>)}
            </details>
            {current.missing.length>0 && <div className="space-y-2 rounded-lg bg-amber-500/10 p-2 text-xs">
              <p className="whitespace-pre-line break-all">{checklist}</p>
              <button type="button" className={button} onClick={()=>action(async()=>{
                await navigator.clipboard.writeText(checklist);setMessage(tr('已复制'));
              })}>{tr('复制补采清单')}</button>
            </div>}
          </section>
          {current.kind!=='baseline' && <section className="min-w-0 space-y-2 rounded-xl border border-current/10 p-3">
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} onClick={()=>action(async()=>{
                setDraft(await request('draft',{caseId,...(draft && {edit:{title:draft.title,description:draft.description}})}));
                setMessage(tr('问题草稿已保存在本机，未提交。'));
              })}><ClipboardCheck size={14}/>{draft?tr('保存草稿'):tr('创建问题草稿')}</button>
              <button type="button" className={button} disabled={!current.events.some(e=>e.source!=='photo' && e.text)}
                onClick={()=>action(async()=>{await request('ai',{caseId,authorized:true});})}>{tr('仅带入文字到 AI 中心')}</button>
            </div>
            {draft && <>
              <input className={input+' w-full'} aria-label={tr('问题标题')} maxLength={120} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/>
              <textarea className={input+' w-full'} aria-label={tr('问题描述')} rows={4} maxLength={4000} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/>
            </>}
            <div className="block text-xs">{tr('选择同场景正常样本')}
              <SelectMenu ariaLabel={tr('选择同场景正常样本')} isDark={dark} className="mt-1 w-full" compact disabled={busy} value={baseline} onChange={baselineId=>{
                setBaseline(baselineId);setComparison(null);
                if(baselineId)void action(async()=>setComparison(await request('compare',{caseId,baselineId})));
              }} options={[{value:'',label:tr('正常样本')},...baselines.map(row=>({value:row.caseId,label:title(row)}))]}/>
            </div>
            <div className="space-y-2 border-t border-current/10 pt-2 text-xs">
              <input className={input+' w-full'} value={run} maxLength={100} placeholder={tr('复测任务 ID')} onChange={e=>{setRun(e.target.value);authorize(false);}}/>
              <label className="flex gap-2"><input type="checkbox" checked={allow} onChange={e=>authorize(e.target.checked)}/>{tr('确认同一问题，允许关联已有复测记录')}</label>
              <button type="button" disabled={!allow || !run.trim()} className={button} onClick={()=>action(async()=>{
                await request('retest',{caseId,taskId:run.trim(),authorized:allow});await open(caseId);
              })}>{tr('关联复测')}</button>
              {current.retests.map(item=><p className="break-all" key={item.id}>{item.id} · {item.scriptName} · {item.status}</p>)}
            </div>
          </section>}
        </div>
        {comparison && <div className="space-y-2">
          <p className={theme.textMuted}>{tr('左侧为正常样本，右侧为现场材料。仅比较记录内容，不推断故障已恢复。')}</p>
          {comparison.changes.map(row=><details key={row.source} className="rounded-lg border border-current/10 p-2">
            <summary className="cursor-pointer">{sources()[row.source]} · {row.status==='missing'?tr('缺少材料'):row.status==='same'?tr('一致'):tr('不同')}</summary>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <Body source={row.source} text={row.normal}/><Body source={row.source} text={row.observed}/>
            </div>
          </details>)}
        </div>}
      </>}
    </fieldset>
  </details>;
}
