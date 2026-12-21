import {useEffect,useState} from 'react';
import {ArrowLeft,ChevronRight,FileCode2,FolderOpen,RefreshCw,RotateCcw,Search,Sparkles} from 'lucide-react';
import {formatDateTime,tr,useLocale} from '../shared/i18n.js';
import WindowedDeviceList from './WindowedDeviceList.jsx';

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
    {row.code&&<p className="ide-error">{errorMessage(row.code)}</p>}
    {row.result?.noLauncher&&<p className="ide-ok">{tr('已安装，应用没有桌面启动入口。')}</p>}
    {row.result?.apk&&<code className="dev-path">{row.result.apk}</code>}
    <div className="ide-buttons">
      {row.result?.apk&&<button disabled={locked} onClick={()=>handle('reveal',job,row.variant)}><FolderOpen/>{tr('定位 APK')}</button>}
      {job.ended&&['failed','cancelled'].includes(row.stage)&&<button disabled={locked} onClick={()=>handle('retry',job,row.variant)}>
        <RotateCcw/>{job.deploy?tr('仅编译'):tr('重试此项')}</button>}
      {!!lines&&<><button disabled={locked} onClick={()=>diagnose(row,false,job)}><FileCode2/>{tr('定位源码')}</button>
        <button disabled={locked} onClick={()=>diagnose(row,true,job)}><Sparkles/>{tr('AI 分析')}</button></>}
    </div>
    {!!lines&&<pre>{lines}</pre>}
  </div>;
}

export default function IdeHistory({onJob,selected,setSelected,handle,locked,diagnose,errorMessage,active}){
  useLocale();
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
      }catch(e){if(live)setFailure(e.message);}
    };
    void update();
    return ()=>{live=false;clearTimeout(timer);};
  },[selected,active,errorMessage,refresh,onJob]);
  const job=selected&&detail?.id===selected?detail:null;
  const channels=job?.items||[];
  const failedRows=channels.filter(row=>row.stage==='failed');
  const item=job?.items?channels.find(r=>r.variant===focus)||failedRows[0]||channels[job.index]||channels[0]:job;
  const visible=rows.filter(row=>[row.root,row.module,row.planName,row.variant].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  return <section className="dev-history">
    <div className="ide-section-head">
      {selected?<button onClick={()=>{setSelected('');select('');toggle(false);}}><ArrowLeft/>{tr('构建历史')}</button>:
        <div className="ide-variant-search"><Search/><input className="wb-field" type="search" aria-label={tr('搜索构建记录')}
          placeholder={tr('搜索构建记录')} value={filter} onChange={e=>setFilter(e.target.value)}/></div>}
      <button title={tr('刷新')} aria-label={tr('刷新')} onClick={()=>reload(n=>n+1)}><RefreshCw/></button>
    </div>
    {failure&&<small role="alert">{failure}</small>}
    {!selected&&visible.map(row=><button className="dev-history-row" key={row.id} onClick={()=>setSelected(row.id)}>
      <div><strong>{row.planName||row.variant}</strong><small>{row.root} · {row.module}</small></div>
      <span>{row.completed}/{row.count} · {jobLabel(row.stage)}</span><small>{formatDateTime(row.started)}</small><ChevronRight/>
    </button>)}
    {!selected&&!visible.length&&<small>{tr('暂无记录')}</small>}
    {job&&<>
      <div className="ide-section-head">
        <strong>{job.planName||job.variant} · {jobLabel(job.stage)}</strong>
        <small>{formatDateTime(job.started)} · {job.module}</small>
      </div>
      <small>{job.root}</small>
      {!job.ended&&<progress className="wb-meter" aria-label={job.planName||job.variant} value={job.progress} max={100}/>}
      <div className="ide-buttons">
        {!!failedRows.length&&<button aria-pressed={failed} onClick={()=>toggle(!failed)}>{tr('执行失败')} · {failedRows.length}</button>}
        {job.ended&&failedRows.length>0&&<button disabled={locked} className="desk-primary" onClick={()=>handle('retry',job)}>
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
