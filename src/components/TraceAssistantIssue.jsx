import {useRef,useState} from 'react';
import {ClipboardList,Download,Paperclip,Save} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {writeIssue} from '../shared/deskBook.js';
import {draftTraceIssue,evidenceImage,issueSections,traceIssueHtml} from '../shared/traceAssistantIssue.js';

async function localScreenshot(file){
  if(!['image/png','image/jpeg'].includes(file.type)||!file.size||file.size>6*1024*1024)throw Error();
  const bitmap=await createImageBitmap(file);
  try{
    const factor=Math.min(1,1280/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bitmap.width*factor));
    canvas.height=Math.max(1,Math.round(bitmap.height*factor));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    return {title:tr('截图'),url:canvas.toDataURL()};
  }finally{bitmap.close();}
}

export default function TraceAssistantIssue(props){
  useLocale();
  const [draft,setDraft]=useState(null),[image,attach]=useState(null);
  const [error,warn]=useState(''),[saved,setSaved]=useState(false),[busy,pending]=useState(false);
  const picker=useRef(null);
  function generate(event){
    if(draft){setDraft(null);attach(null);setSaved(false);warn('');return;}
    const next=draftTraceIssue(props);
    next.image=evidenceImage(event.currentTarget.closest('.trace-workspace'),next);
    setDraft(next);
  }
  async function select(event){
    const file=event.target.files[0];
    event.target.value='';
    if(!file)return;
    pending(true);warn('');
    try{attach(await localScreenshot(file));}
    catch{warn(tr('请选择不超过 6 MiB 的 PNG 或 JPEG 截图。'));}
    finally{pending(false);}
  }
  async function save(){
    pending(true);warn('');
    try{await writeIssue(draft.issue);setSaved(true);}
    catch{warn(tr('无法保存本机记录。'));}
    finally{pending(false);}
  }
  const images=[draft?.image,image].filter(Boolean);
  function download(){
    const html=traceIssueHtml(draft.issue,images);
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
    link.download='Perfetto-'+Date.now()+'.html';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),3000);
  }
  return <section className="trace-assistant-issue">
    <button type="button" aria-expanded={!!draft} onClick={generate} disabled={busy}><ClipboardList size={14}/>
      {draft?tr('收起问题单'):tr('整理问题单')}</button>
    {draft&&<>
      <strong>{draft.issue.title}</strong>
      {issueSections(draft.issue).map(([heading,text])=><details key={heading}>
        <summary>{heading}</summary><pre>{text}</pre>
      </details>)}
      {images.map(({url,title})=><figure key={title}><img src={url} alt={title}/><small>{title}</small></figure>)}
      <input hidden ref={picker} type="file" accept="image/png,image/jpeg" onChange={select}/>
      <div className="trace-inline">
        <button type="button" disabled={busy} onClick={()=>picker.current.click()}><Paperclip size={13}/>{tr('附加截图')}</button>
        {image&&<button type="button" onClick={()=>attach(null)}>{tr('移除截图')}</button>}
      </div>
      <small>{tr('工作台保存文字和证据链接，导出的 HTML 包含图片。')}</small>
      <div className="trace-inline">
        <button type="button" disabled={busy||saved} onClick={save}><Save size={13}/>{saved?tr('已保存'):tr('保存到工作台')}</button>
        <button type="button" disabled={busy} onClick={download}><Download size={13}/>{tr('导出问题单')}</button>
      </div>
      {error&&<small role="alert">{error}</small>}
    </>}
  </section>;
}
