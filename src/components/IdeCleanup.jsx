import {useEffect,useRef,useState} from 'react';
import {Archive,HardDrive,Loader2,Trash2,X} from 'lucide-react';
import {tr} from '../shared/i18n.js';
import {formatBytes} from '../shared/artifactWorkspace.js';
import './IdeCleanup.css';

const call=params=>window.electronAPI.deskIde({action:'cleanup',...params});
function failure(code){
  if(code==='BUSY')return tr('有任务正在运行，请稍后再试。');
  if(code==='HISTORY_WRITE')return tr('无法保存清理结果，请检查磁盘空间和写入权限后刷新。');
  return tr('记录已变化或暂时不可用，请刷新后重试。');
}

export function CleanupResult({value}){
  if(!value)return null;
  if(value.keep===undefined&&value.skipped&&!value.jobs&&!value.files&&!value.missing)
    return <div role="alert" className="ide-clean-result">
      {tr('清理未完成，记录已保留。请检查文件状态或回收站，不会永久删除文件。')}
    </div>;
  return <div role="status" className="ide-clean-result">
    {value.keep!==undefined?(value.keep?tr('已设置保留最近 {0} 次构建的产物。',{0:value.keep}):tr('已关闭自动清理。')):
      tr('已删除 {0} 条历史，移除 {1} 条失效记录，{2} 个 APK 已移入回收站。',{0:value.jobs,1:value.missing,2:value.files})}
    {!!value.skipped&&<span>{tr('{0} 项未处理，请检查文件状态或回收站。',{0:value.skipped})}</span>}
  </div>;
}

export default function IdeCleanup({request,close,done}){
  const dialog=useRef(null);
  const [kind,choose]=useState(request.kind),[preview,setPreview]=useState(null);
  const [keep,change]=useState(String(request.keep||0));
  const [error,warn]=useState(''),[saving,save]=useState(false);
  const history=kind==='history'||kind==='historyApks',policy=kind==='policy';
  const loading=!policy&&!preview&&!error;
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    return ()=>node.close();
  },[]);
  useEffect(()=>{
    if(policy)return;
    let live=true;
    queueMicrotask(async()=>{
      if(!live)return;
      const value=await call({op:'preview',kind,ids:request.ids,filter:request.filter}).catch(()=>({}));
      if(!live)return;
      if(value.ok)setPreview(value);
      else warn(failure(value.code));
    });
    return ()=>{live=false;};
  },[kind,policy,request]);
  const options=history?{history:tr('只删历史'),historyApks:tr('同时清理 APK')}:
    kind==='apks'?{apks:tr('删除所选产物')}:
    {missing:tr('清理失效'),duplicates:tr('清理重复'),all:tr('清空产物'),...(request.root&&{policy:tr('自动保留')})};
  const hint={
    history:tr('仅删除构建记录和日志，APK 仍可在产物中心管理。'),
    historyApks:tr('删除构建记录和日志，同时清理这些构建生成的 APK 副本。'),
    missing:tr('只移除文件已不存在的产物记录，保留构建历史。'),
    duplicates:tr('在同一项目内按文件内容去重，每组保留最新的可用副本。'),
    all:tr('清理范围内的所有 APK 副本，保留构建历史。'),
    apks:tr('仅清理所选 APK 副本，保留构建历史。'),
    policy:tr('此项目下次成功构建后开始清理，按构建次数保留整批 APK。填 0 关闭。'),
  };
  const ready=policy?/^(?:[0-9]|[1-4]\d|50)$/.test(keep)&&Number(keep)!==(request.keep||0):
    !!(preview?.jobs||preview?.files||preview?.missing);
  async function confirm(){
    save(true);
    const result=await call(policy?{op:'policy',keep:Number(keep),root:request.root}:
      {op:'apply',token:preview.token}).catch(()=>({}));
    if(result.ok)done(result);
    else{warn(failure(result.code));save(false);}
  }
  const dismiss=()=>{
    if(loading)void window.electronAPI.deskIde({action:'cancel'}).catch(()=>{});
    close();
  };
  return <dialog ref={dialog} className="ide-clean-dialog" aria-labelledby="ide-clean-title"
    onCancel={e=>{e.preventDefault();if(!saving)dismiss();}}>
    <div className="ide-section-head">
      <strong className="ide-label" id="ide-clean-title"><Archive/>{history?tr('删除构建历史'):tr('管理构建产物')}</strong>
      <button aria-label={tr('关闭')} disabled={saving} onClick={dismiss}><X/></button>
    </div>
    {Object.keys(options).length>1&&<div className="ide-clean-options">
      {Object.entries(options).map(([key,label])=><button key={key} aria-pressed={kind===key}
        disabled={saving||loading} onClick={()=>{if(key!==kind){setPreview(null);choose(key);warn('');}}}>{label}</button>)}
    </div>}
    <section>
      <strong className="ide-clean-scope">{policy?request.root:request.scope}</strong>
      <p>{hint[kind]}</p>
      {policy?<label>{tr('保留次数（0–50）')}
        <input className="wb-field" type="number" min={0} max={50} step={1} value={keep} disabled={saving}
          onChange={e=>change(e.target.value)}/></label>:
        loading?<div role="status" className="ide-label"><Loader2 className="animate-spin"/>{tr('正在核对文件…')}</div>:
        preview&&<div className="ide-clean-stats">
          {history&&<span>{tr('构建历史')}<b>{preview.jobs}</b></span>}
          {kind!=='history'&&<>
            {kind!=='missing'&&<span>APK<b>{preview.files}</b></span>}
            {(!!preview.missing||kind==='missing')&&<span>{tr('失效记录')}<b>{preview.missing}</b></span>}
            {kind!=='missing'&&<span>{tr('预计移入回收站')}<b>{formatBytes(preview.bytes)}</b></span>}
          </>}
        </div>}
      {!!preview?.skipped&&<small>{tr('已跳过 {0} 项变更、受保护或无法验证的文件。',{0:preview.skipped})}</small>}
      {preview&&!ready&&!error&&<small>{tr('没有可清理的项目。')}</small>}
      {(!!preview?.files||policy)&&<small>{tr('仅将卓控台生成的副本移入回收站，不动原始输出。清空回收站后才会释放空间。')}</small>}
      {error&&<span role="alert" className="ide-error">{error}</span>}
    </section>
    <footer className="ide-buttons">
      <button disabled={saving} onClick={dismiss}>{tr('取消')}</button>
      <button className={policy?'desk-primary':'ide-clean-danger'} disabled={saving||!!error||!ready} onClick={confirm}>
        {saving?<Loader2 className="animate-spin"/>:policy?<HardDrive/>:<Trash2/>}
        {policy?tr('保存'):history?tr('确认删除'):tr('确认清理')}</button>
    </footer>
  </dialog>;
}
