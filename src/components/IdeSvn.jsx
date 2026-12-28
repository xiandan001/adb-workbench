import {Fragment,useEffect,useRef,useState} from 'react';
import {ArrowLeft,CheckCircle2,Copy,GitCommitHorizontal,FolderOpen,Loader2,Package,Send,UploadCloud,X} from 'lucide-react';
import {formatBytes} from '../shared/artifactWorkspace.js';
import {tr,useLocale} from '../shared/i18n.js';
import {svnReason} from '../shared/ideSvnFeedback.js';
import {serviceBase,svnTarget} from '../shared/ideSvn.js';
import './IdeSvn.css';

const call=request=>window.electronAPI.deskIde({action:'library',...request});

export function SvnMenu({menu,close,upload,reveal}){
  const ref=useRef(null);
  useEffect(()=>{
    const node=ref.current;
    const box=node.getBoundingClientRect();
    node.style.left=Math.max(8,Math.min(menu.x,window.innerWidth-box.width-8))+'px';
    node.style.top=Math.max(8,Math.min(menu.y,window.innerHeight-box.height-8))+'px';
    node.querySelector('button').focus();
    const dismiss=e=>{if(!node.contains(e.target))close();};
    window.addEventListener('pointerdown',dismiss,true);
    window.addEventListener('scroll',dismiss,true);
    window.addEventListener('resize',close);
    return ()=>{
      window.removeEventListener('pointerdown',dismiss,true);
      window.removeEventListener('scroll',dismiss,true);
      window.removeEventListener('resize',close);
    };
  },[menu,close]);
  return <div ref={ref} role="menu" className="ide-svn-menu"
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))close();}}
    onKeyDown={e=>{
      if(e.key==='Escape')close();
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault();
        const buttons=ref.current.querySelectorAll('button');
        (buttons[0]===e.target?buttons[1]:buttons[0]).focus();
      }
    }}>
    <button role="menuitem" onClick={upload}><UploadCloud/>{tr('上传到 SVN')}</button>
    <button role="menuitem" onClick={reveal}><FolderOpen/>{tr('打开所在文件夹')}</button>
  </div>;
}

export default function IdeSvn({row,close}){
  useLocale();
  const dialog=useRef(null);
  const [form,set]=useState({message:'import'}),[working,busy]=useState('svnPrepare');
  const [uploaded,receipt]=useState(null),[draft,review]=useState(null),[published,finish]=useState(false);
  const [remarks,edit]=useState('');
  const [error,warn]=useState(''),[copied,copiedUrl]=useState(false);
  const name=form.name||row.apk.split(/[\\/]/).pop();
  const url=svnTarget(form,name);
  const patch=values=>set(old=>({...old,...values}));
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    let live=true;
    queueMicrotask(async()=>{
      if(!live)return;
      const value=await call({op:'svnPrepare',ids:[row.id]}).catch(()=>({}));
      if(!live)return;
      if(value.ok){
        set({...value,message:'import',manual:!value.repository});
        receipt(value.uploaded);
      }else warn(svnReason(value.code));
      busy('');
    });
    return ()=>{live=false;node.close();};
  },[row.id]);
  useEffect(()=>{
    if(!draft?.draft)return;
    return ()=>{void call({op:'fscpDiscard',draft:draft.draft}).catch(()=>{});};
  },[draft]);
  async function submit(op){
    if(working)return;
    warn('');busy(op);
    const fields=op==='svnUpload'?{parent:form.parent,subdir:form.subdir,repository:form.repository,message:form.message}:
      op==='fscpPrepare'?(form.fscpConfigured?{}:{fscp:form.fscp}):{remarks,draft:draft.draft};
    const value=await call({op,ids:[row.id],token:form.token,...fields}).catch(()=>({}));
    busy('');
    if(value.cancelled)return;
    if(!value.ok){warn(svnReason(value.code));return;}
    if(op==='svnUpload'){receipt(value);patch({token:value.token});}
    if(op==='fscpPrepare'){review(value);edit(value.remarks);}
    if(op==='fscpPublish')finish(true);
  }
  const input=(key,label,length=255)=><label>{label}
    <input className="wb-field" value={form[key]||''} disabled={!!working} maxLength={length} spellCheck={false}
      autoComplete="off" onChange={e=>patch({[key]:e.target.value})}/>
  </label>;
  const stop=()=>{void window.electronAPI.deskIde({action:'svnCancel'}).catch(()=>{});};
  const op=draft?'fscpPublish':uploaded?'fscpPrepare':'svnUpload';
  const allowed=draft?!!remarks.trim():uploaded?form.fscpConfigured||!!serviceBase(form.fscp):form.available&&url&&form.message?.trim();
  const action=draft?tr('发布到 FSCP'):uploaded?tr('准备发布'):tr('上传到 SVN');
  const title=published?tr('已发布到 FSCP'):draft?tr('发布到 FSCP'):uploaded?tr('已上传到 SVN'):tr('上传到 SVN');
  const changeTarget=()=>{warn('');review(null);copiedUrl(false);};

  return <dialog ref={dialog} className="ide-clean-dialog ide-svn" aria-labelledby="ide-svn-title"
    onCancel={e=>{e.preventDefault();if(!working)close();}}>
    <div className="ide-section-head">
      <strong className="ide-label" id="ide-svn-title">{published||uploaded&&!draft?<CheckCircle2/>:draft?<Send/>:<UploadCloud/>}{title}</strong>
      <button aria-label={tr('关闭')} disabled={!!working} onClick={close}><X/></button>
    </div>
    <div className="ide-svn-content">
    <div className="ide-svn-file">
      <Package/><div><strong>{name}</strong>
        <small>{[row.variant,formatBytes(row.size),row.packageName].filter(Boolean).join(' · ')}</small>
      </div>
    </div>
    {form.token&&!uploaded&&<>
      <div className="ide-svn-pair">
        {input('parent',tr('父目录'))}
        {input('subdir',tr('子目录'))}
      </div>
      <details open={form.manual}>
        <summary>{tr('仓库与提交说明')}<span aria-hidden="true">⌄</span></summary>
        {input('repository',tr('SVN 仓库地址'),2048)}
        {input('message',tr('提交说明'),500)}
      </details>
      <div className="ide-svn-path"><small>{tr('上传目标')}</small>
        <code>{url||svnReason('SVN_TARGET')}</code></div>
      {!form.available&&<div role="alert" className="ide-error">{svnReason('SVN_CLIENT')}</div>}
    </>}
    {uploaded&&<>
      <div className="ide-svn-path ide-svn-receipt">
        <div className="ide-section-head">
          <span className="ide-label ide-ok"><CheckCircle2/>SVN{uploaded.revision?' · r'+uploaded.revision:''}</span>
          {draft&&<span className="ide-svn-commit" title={tr('当前 Git 提交')}>
            <GitCommitHorizontal/><code>{draft.commitId}</code>
          </span>}
          <button className="ide-link" onClick={async()=>{
            try{await navigator.clipboard.writeText(uploaded.url);copiedUrl(true);}
            catch{warn(tr('复制失败，请手动复制。'));}
          }}><Copy/>{copied?tr('已复制'):tr('复制地址')}</button>
        </div>
        <code>{uploaded.url.split('/').map((part,index)=><Fragment key={index}>
          {index>0&&<>/<wbr/></>}{part}
        </Fragment>)}</code>
      </div>
      {!draft&&uploaded.existing&&<small>{tr('同名 APK 内容一致，已复用地址')}</small>}
      {!draft&&!form.fscpConfigured&&<details open>
        <summary>FSCP</summary>
        {input('fscp',tr('FSCP 服务地址'),2048)}
      </details>}
      {draft&&!published&&<>
        {draft.lookupFailed&&<small>{tr('未能查询上次发布，请核对更新说明。')}</small>}
        <label className="ide-svn-notes">
          <span>{tr('更新说明')}<small aria-hidden="true">{remarks.length} / 4000</small></span>
          <textarea className="wb-field" rows={5} value={remarks} maxLength={4000}
            disabled={!!working} onChange={e=>edit(e.target.value)}/>
        </label>
      </>}
    </>}
    {error&&<div role="alert" className="ide-error">{error}</div>}
    </div>
    <footer className="ide-svn-actions">
      {working?<><span role="status" className="ide-label"><Loader2 className="animate-spin"/>
        {working==='svnPrepare'?tr('正在识别仓库和分支…'):working==='svnUpload'?tr('正在核验并上传 APK…'):
          working==='fscpPrepare'?tr('正在准备发布信息…'):tr('正在发布到 FSCP…')}</span>
        <button onClick={stop}>{tr('取消')}</button></>:
      published||!form.token?<button className="desk-primary" onClick={close}>{tr('关闭')}</button>:<>
        {uploaded&&!draft&&<button className="ide-link" onClick={()=>{changeTarget();receipt(null);}}>
          {tr('更换上传目录')}</button>}
        {draft&&<button className="ide-svn-back" onClick={changeTarget}><ArrowLeft/>{tr('返回')}</button>}
        {!draft&&<button onClick={close}>{uploaded?tr('关闭'):tr('取消')}</button>}
        <button className="desk-primary" disabled={!allowed} onClick={()=>submit(op)}>
          {uploaded?<Send/>:<UploadCloud/>}{action}</button>
      </>}
    </footer>
  </dialog>;
}
