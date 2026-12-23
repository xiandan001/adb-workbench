import {chipLabel} from '../shared/firmwareSuggestion.js';
import {useEffect,useRef,useState} from 'react';
import {Archive,Check,ChevronRight,Eraser,FileBox,History,Search,X} from 'lucide-react';
import {formatDateTime,tr,useLocale} from '../shared/i18n.js';
import {formatBytes} from '../shared/artifactWorkspace.js';
import {diagnoseFlash} from '../shared/firmwareDiagnosis.js';

const modes=()=>({upgrade:tr('整包升级'),'download-only':tr('仅下载'),'firmware-upgrade':tr('固件升级'),'format-all-download':tr('格式化后下载')});
const grade=value=>value==='pass'?tr('通过'):value==='fail'?tr('失败'):tr('未验证');
function outcome(row){
  const result=row.acceptance;
  if(row.phase==='interrupted')return tr('上次任务已中断');
  if(row.phase==='failed')return tr('刷机未完成');
  if(row.phase==='cancelled')return tr('已取消');
  if(!row.endedAt)return tr('进行中');
  if(result?.boot==='fail'||result?.functional==='fail')return tr('验收失败');
  if(result?.boot==='pass'&&result?.functional==='pass')return tr('验收通过');
  return tr('已写入，启动待验证');
}

function HistoryList({items,warning}){
  const [query,search]=useState('');
  const visible=items.filter(row=>[row.platform,row.fileName,row.board,chipLabel(row.chip),row.chip,row.acceptance?.build,row.acceptance?.android,row.sha256,row.code,outcome(row),modes()[row.mode]]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="fw-history">
    <div className="wb-input-group"><Search size={16}/><input type="search" aria-label={tr('搜索刷机记录')}
      placeholder={tr('搜索文件、板卡或结果')} value={query} onChange={e=>search(e.target.value)}/></div>
    {warning&&<p role="alert">{tr('本地记录读写异常，仅显示可用记录。')}</p>}
    {!visible.length&&<p className="fw-muted">{tr('暂无记录')}</p>}
    {visible.map(row=>{
      const duration=row.endedAt>=row.startedAt?((row.endedAt-row.startedAt)/1000).toFixed(1)+' s':'—';
      const result=row.acceptance;
      const problem=diagnoseFlash(row.code);
      return <details key={row.id}>
        <summary><span className="fw-lines"><strong>{row.fileName||row.board||row.platform.toUpperCase()}</strong>
          <small>{[formatDateTime(row.startedAt),row.platform.toUpperCase(),modes()[row.mode],duration].filter(Boolean).join(' · ')}</small></span>
          <span className={row.phase==='failed'||result?.functional==='fail'?'fw-warning':''}>{outcome(row)}</span>
          <ChevronRight size={15}/></summary>
        <div className="fw-history-body">
          <p>{[row.board,chipLabel(row.chip),row.batchSize&&tr('连续刷机')+' '+row.batchIndex+'/'+row.batchSize].filter(Boolean).join(' · ')}</p>
          {(result?.android||result?.build)&&<p>{tr('系统版本')} · {[result.android&&'Android '+result.android,result.build].filter(Boolean).join(' · ')}</p>}
          {row.sha256&&<code>{'SHA-256'} · {row.sha256}</code>}
          {row.code&&<p className="fw-warning">{problem.message} · {row.code}</p>}
          {result&&<p>{tr('启动')} · {grade(result.boot)} · {'ADB'} · {grade(result.adb)} · {tr('基础功能')} · {grade(result.functional)}</p>}
        </div>
      </details>;
    })}
  </div>;
}

export function FlashHistory({close,revision}){
  useLocale();
  const dialog=useRef(null);
  const [data,set]=useState(null);
  useEffect(()=>{
    const el=dialog.current;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    let live=true;
    Promise.resolve().then(()=>window.electronAPI.firmwareHistory()).catch(()=>null)
      .then(result=>{if(live)set(result?.ok?result:{warning:true,items:[]});});
    return ()=>{live=false;};
  },[revision]);
  return <dialog ref={dialog} className="fw-dialog" onCancel={close} onClick={e=>{
    if(e.target===dialog.current)close();
  }} aria-label={tr('刷机记录')}>
    <section>
      <header className="fw-head"><h2><History size={18}/>{tr('刷机记录')}</h2>
        <button className="wb-icon-btn wb-ghost" type="button" aria-label={tr('关闭')} onClick={close}><X/></button></header>
      {data?<HistoryList {...data}/>:<p role="status">{tr('读取中…')}</p>}
    </section>
  </dialog>;
}

export function RecentFirmware({active,view,suggestedBoard,locked,showLibrary,toggleLibrary}){
  useLocale();
  const [items,save]=useState([]),[more,expand]=useState(false);
  const {platform,file}=view;
  useEffect(()=>{
    const api=window.electronAPI;
    if(!active||!api?.firmwareRecentFiles||locked)return;
    let live=true;
    const timer=setTimeout(()=>{
      api.firmwareRecentFiles(suggestedBoard?{board:suggestedBoard}:{}).then(result=>{
        if(live&&result?.ok)save(result.items);
      }).catch(()=>{if(live)save([]);});
    },90);
    return ()=>{live=false;clearTimeout(timer);};
  },[active,file?.firmwareId,locked,platform,suggestedBoard,view.recentRevision]);
  const filtered=items.filter(item=>view.automatic||item.platform===platform);
  const staleIds=filtered.filter(item=>!item.available).map(item=>item.id);
  const clearAll = async () => {
    if (locked || !await view.act('clear', undefined, { allRecent: true })) return;
    save([]);
    expand(false);
  };
  return <section className="fw-recent">
    <header className="fw-head">
      <h2>{tr('最近使用')}</h2>
      <div className="wb-actions">
        {staleIds.length>1&&<button type="button" className="wb-btn wb-ghost wb-compact"
          disabled={locked} onClick={()=>view.act('clear',staleIds)}>{tr('移除失效项')}</button>}
        {filtered.length>3&&<button type="button" className="wb-btn wb-ghost wb-compact" onClick={()=>expand(!more)}>
          {more?tr('收起'):tr('查看全部')+' · '+filtered.length}</button>}
        {items.length>0&&<button type="button" className="wb-btn wb-ghost wb-compact" disabled={locked}
          title={tr('清空 RK 和 MTK 的全部最近记录，保留当前选择和本地文件。')}
          onClick={clearAll}><Eraser/>{tr('清空记录')}</button>}
        <button type="button" className="wb-btn wb-ghost wb-compact" aria-expanded={showLibrary}
          onClick={toggleLibrary}><Archive/>{tr('固件库')}<ChevronRight/></button>
      </div>
    </header>
    {filtered.length?<div className="fw-row-list">{filtered.slice(0,more?filtered.length:3).map(item=>{
      const picked=!!file?.ok&&item.available&&platform===item.platform&&file.filePath===item.filePath;
      const info=<>
        <span className="fw-box"><FileBox size={19}/></span>
        <span className="fw-lines">
          <strong>{[item.fileName,item.project||item.board].filter(Boolean).join(' · ')}</strong>
          <small>{[item.platform.toUpperCase(),chipLabel(item.chip),item.sizeBytes>0&&formatBytes(item.sizeBytes),
            item.filePath?.split(/[\\/]/).slice(-3,-1).join('/')].filter(Boolean).join(' · ')}</small>
        </span>
        {item.available&&item.match&&<span className="fw-chip" title={suggestedBoard}>{item.match==='board'?tr('板卡匹配'):tr('芯片匹配')}</span>}
        <small className="fw-when">{formatDateTime(item.usedAt)}</small>
      </>;
      return <div key={item.id} className={item.available?'fw-recent-item':'fw-recent-item fw-expired'}
        data-picked={picked} title={item.filePath}>
        {item.available?<button type="button" className="fw-recent-select" disabled={locked||picked}
          onClick={()=>view.act('file',null,{recentId:item.id})}>
          {info}
          <span className="fw-use">{picked?<><Check size={14}/>{tr('已选用')}</>:<>{tr('选用')}<ChevronRight size={14}/></>}</span>
        </button>:<>{info}<span className="fw-warning">{tr('文件失效')}</span></>}
        <button type="button" className="wb-btn wb-compact" disabled={locked} title={tr('清除记录')}
          aria-label={tr('清除')+' · '+item.fileName}
          onClick={()=>view.act('clear',item.available?item.id:[item.id])}>{tr('清除')}</button>
      </div>;
    })}</div>:<div className="fw-empty-list">{tr('选过的固件会显示在这里，方便下次直接选用。')}</div>}
  </section>;
}
