import {useEffect,useState} from 'react';
import {ArrowLeft,ChevronRight,FileCode2,FolderOpen,RefreshCw,RotateCcw,Search,Sparkles,Trash2} from 'lucide-react';
import {formatDateTime,tr,useLocale} from '../shared/i18n.js';
import IdeCleanup,{CleanupResult} from './IdeCleanup.jsx';
import WindowedDeviceList from './WindowedDeviceList.jsx';
import { BuildFailure, BuildProgress } from './IdeBuildStatus.jsx';

function jobLabel(key){
  return ({completed:tr('已完成'),failed:tr('执行失败'),cancelled:tr('已取消'),queued:tr('排队中'),
    build:tr('正在编译'),sign:tr('正在签名'),install:tr('正在安装'),launch:tr('正在启动应用'),
    running:tr('进行中'),skipped:tr('未执行')})[key]||'—';
}

export function BuildSteps({row}){
  useLocale();
  if(!row.steps)return null;
  return <div className="dev-steps">
    {Object.entries({build:tr('编译'),sign:tr('签名'),install:tr('安装'),launch:tr('启动')}).map(([key,title])=>
      <span key={key} data-state={row.steps[key]}>{title} · {key==='launch'&&row.result?.noLauncher?
        tr('无启动入口'):key==='sign'&&row.steps.sign==='skipped'&&!row.signingConfig&&!row.externalAlias?tr('项目默认'):jobLabel(row.steps[key])}</span>)}
  </div>;
}

export function BuildRecord({row,job,handle,locked,errorMessage,diagnose}){
  useLocale();
  const lines=row.lines?.join('\n')||'';
  return <div className="dev-record">
    <BuildSteps row={row}/>
    {row.stage==='failed' ? <BuildFailure key={job.id+row.variant} {...{job,row,locked,errorMessage}}
      locate={()=>diagnose(row,false,job)} retry={job.ended?()=>handle('retry',job,row.variant):null}/>
      : row.code&&<p className="ide-error">{errorMessage(row.code)}</p>}
    {row.result?.noLauncher&&<p className="ide-ok">{tr('已安装，应用没有桌面启动入口。')}</p>}
    {row.result?.apk&&<code className="dev-path">{row.result.apk}</code>}
    <div className="ide-buttons">
      {row.result?.apk&&<button disabled={locked} onClick={()=>handle('reveal',job,row.variant)}><FolderOpen/>{tr('定位 APK')}</button>}
      {job.ended&&row.stage==='cancelled'&&<button disabled={locked} onClick={()=>handle('retry',job,row.variant)}>
        <RotateCcw/>{job.deploy?tr('仅编译'):tr('重试此项')}</button>}
      {!!lines&&<>{!row.problem&&<button disabled={locked} onClick={()=>diagnose(row,false,job)}><FileCode2/>{tr('定位源码')}</button>}
        <button disabled={locked} onClick={()=>diagnose(row,true,job)}><Sparkles/>{tr('AI 分析')}</button></>}
    </div>
    {!!lines&&<pre>{lines}</pre>}
  </div>;
}

export default function IdeHistory({onJob,selected,setSelected,handle,locked,diagnose,errorMessage,active,running}){
  useLocale();
  const [checked,mark]=useState([]),[request,open]=useState(null),[notice,notify]=useState(null);
  const [rows,setRows]=useState([]),[filter,setFilter]=useState(''),[failure,setFailure]=useState('');
  const [refresh,reload]=useState(0),[detail,display]=useState(null),[focus,select]=useState(''),[failed,toggle]=useState(false);
  useEffect(()=>{
    if(!active)return;
    let live=true,timer,revision;
    const update=async()=>{
      try{
        const data=await window.electronAPI.deskIde(selected?{action:'job',id:selected,revision}:{action:'history'});
        if(!live)return;
        if(!data.ok)throw Error(errorMessage(data.code));
        if(!data.unchanged){
          if(selected){
            if(!data.job)throw Error(tr('这条构建记录已过期。'));
            display(data.job);onJob(current=>current?.id===data.job.id?data.job:current);revision=data.job.revision;
          }else setRows(data.history||[]);
        }
        setFailure('');
        if(data.unchanged||data.job&&!data.job.ended||data.history?.some(row=>!row.ended))timer=setTimeout(update,900);
      }catch(e){if(live){setFailure(e.message);timer=setTimeout(update,2500);}}
    };
    void update();
    return ()=>{live=false;clearTimeout(timer);};
  },[selected,active,errorMessage,refresh,onJob]);
  const job=selected&&detail?.id===selected?detail:null;
  const channels=job?.items||[];
  const failedRows=channels.filter(row=>row.stage==='failed');
  const item=job?.items?channels.find(r=>r.variant===focus)||failedRows[0]||channels[job.index]||channels[0]:job;
  const visible=rows.filter(row=>[row.root,row.module,row.planName,row.variant].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const completed=visible.filter(row=>row.ended).map(row=>row.id);
  const marked=completed.filter(id=>checked.includes(id));
  const disabled=locked||running||rows.some(row=>!row.ended)&&!selected;
  const remove=row=>open({kind:'history',ids:[row.id],scope:row.planName||row.variant});
  function done(value){
    onJob(current=>request.ids.includes(current?.id)?null:current);
    open(null);display(null);setSelected('');select('');toggle(false);
    mark([]);notify(value);reload(n=>n+1);
  }
  return <section className="dev-history">
    {request&&<IdeCleanup request={request} close={()=>open(null)} done={done}/>}
    <div className="ide-section-head">
      {selected?<button onClick={()=>{setSelected('');select('');toggle(false);}}><ArrowLeft/>{tr('构建历史')}</button>:
        <div className="ide-variant-search"><Search/><input className="wb-field" type="search" aria-label={tr('搜索构建记录')}
          placeholder={tr('搜索构建记录')} value={filter} onChange={e=>{mark([]);setFilter(e.target.value);}}/></div>}
      <div className="ide-buttons">
        {!selected&&completed.length>0&&<>
          <button disabled={disabled} onClick={()=>mark(marked.length===completed.length?[]:completed)}>
            {marked.length===completed.length?tr('取消全选'):tr('全选')}</button>
          {marked.length?<button className="ide-clean-action" disabled={disabled}
            onClick={()=>open({kind:'history',ids:marked,scope:tr('选中的 {0} 条记录',{0:marked.length})})}>
            <Trash2/>{tr('删除所选')} · {marked.length}</button>:
            <button disabled={disabled} onClick={()=>open({kind:'history',ids:completed,
              scope:filter.trim()?tr('筛选结果 · {0} 条',{0:completed.length}):tr('全部构建历史')})}>
              <Trash2/>{filter.trim()?tr('清空筛选结果'):tr('清空历史')}</button>}
        </>}
        {!!job?.ended&&<button disabled={disabled} onClick={()=>remove(job)}><Trash2/>{tr('删除记录')}</button>}
        <button title={tr('刷新')} aria-label={tr('刷新')} onClick={()=>reload(n=>n+1)}><RefreshCw/></button>
      </div>
    </div>
    {failure&&<small role="alert">{failure}</small>}
    {running&&<small>{tr('正在构建，结束后可清理。')}</small>}
    {!selected&&<CleanupResult value={notice}/>}
    {!selected&&visible.map(row=><div className="ide-history-item" key={row.id}>
      <input type="checkbox" className="ide-clean-check" aria-label={tr('选择记录')+' · '+(row.planName||row.variant)}
        checked={marked.includes(row.id)} disabled={disabled||!row.ended} onChange={e=>
          mark(e.target.checked?[...marked,row.id]:marked.filter(id=>id!==row.id))}/>
      <button className="dev-history-row" onClick={()=>{notify(null);setSelected(row.id);}}>
        <div><strong>{row.planName||row.variant}</strong><small>{row.root} · {row.module}</small></div>
        <span data-state={row.stage}>{row.completed}/{row.count} · {jobLabel(row.stage)}</span>
        <small>{formatDateTime(row.started)}</small><ChevronRight/>
      </button>
      <button className="ide-clean-icon" title={tr('删除记录')} aria-label={tr('删除记录')+' · '+(row.planName||row.variant)}
        disabled={disabled||!row.ended} onClick={()=>remove(row)}><Trash2/></button>
    </div>)}
    {!selected&&!visible.length&&<small>{tr('暂无记录')}</small>}
    {job&&<>
      <div className="ide-section-head">
        <strong>{job.planName||job.variant} · {jobLabel(job.stage)}</strong>
        <small>{formatDateTime(job.started)} · {job.module}</small>
      </div>
      <small>{job.root}</small>
      <BuildProgress job={job} active={active}/>
      <div className="ide-buttons">
        {!!failedRows.length&&<button aria-pressed={failed} onClick={()=>toggle(!failed)}>{tr('执行失败')} · {failedRows.length}</button>}
        {job.ended&&failedRows.length>1&&<button disabled={locked} className="desk-primary" onClick={()=>handle('retry',job)}>
          <RotateCcw/>{tr('重试全部失败项')}</button>}
        {!job.ended&&<button disabled={locked} onClick={()=>handle('stopBuild',job)}>{tr('取消')}</button>}
      </div>
      {!!channels.length&&<WindowedDeviceList className="dev-channels" items={failed?failedRows:channels} itemHeight={40} itemKey={r=>r.variant}>
        {row=><button aria-pressed={row.variant===item?.variant} onClick={()=>select(row.variant)}>
          <strong>{row.variant}</strong><span>{row.externalAlias||row.signingConfig||tr('项目默认')}</span><small>{jobLabel(row.stage)}</small>
        </button>}
      </WindowedDeviceList>}
      {item&&<><strong>{item.variant}</strong><BuildRecord {...{row:item,job,handle,locked,diagnose,errorMessage}}/></>}
    </>}
  </section>;
}
