import { useEffect, useRef, useState } from 'react';
import { Blocks, ChevronDown, Download, FileJson, FileUp, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { allowedAction, extensionKey, hostVersion, inspectExtension, maxExtensionBytes, modifyExtension, readExtensions } from '../shared/deskExtension.js';
import { extensionChange } from '../shared/deskExtensionManifest.js';
import DeskExtensionRun from './DeskExtensionRun.jsx';
import example from '../../examples/extensions/android-health.signed.json' with {type:'json'};
import './DeskExtensions.css';

function downloadExample(){
  const data=new Blob([JSON.stringify(example,null,2)],{type:'application/json;charset=utf-8'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(data);
  link.download='android-health.signed.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}

function ExtensionFormat(){
  return <details className="extension-format">
    <summary><FileJson/>{tr('格式示例')}<ChevronDown/></summary>
    <div className="extension-guide">
      <div>
        <strong>{tr('安装包结构')}</strong>
        <p>{tr('仅含以下三个字段，签名算法为 Ed25519。')}</p>
        <pre dir="ltr">{JSON.stringify({
          payload:example.payload.slice(0,42)+'…',
          publicKey:example.publicKey.slice(0,12)+'…',
          signature:example.signature.slice(0,12)+'…',
        },null,2)}</pre>
        <button onClick={downloadExample}><Download/>{tr('下载已签名示例')}</button>
      </div>
      <div>
        <strong>{tr('示例清单')}</strong>
        <p>{tr('清单提供本地诊断、报告或页面跳转。修改后需重新签名，不能直接安装清单。')}</p>
        <pre dir="ltr">{JSON.stringify(JSON.parse(example.payload),null,2)}</pre>
      </div>
    </div>
  </details>;
}

function permission(value){
  if(value==='input:text')return tr('读取本次提供的文本');
  if(value==='output:report')return tr('生成本地文本报告');
  return tr('打开页面：{0}',{0:value.slice(9)});
}

function Permissions({row,added=[]}){
  return <div className="flex flex-wrap gap-1.5 py-2">
    {row.permissions.map(key=><span className={'rounded-md px-2 py-1 text-xs '+(added.includes(key)?
      'bg-amber-500/10 text-amber-600':'bg-[var(--soft)]')} key={key}>{permission(key)}</span>)}
  </div>;
}

function problem(error){
  if(error instanceof SyntaxError)return tr('文件不是有效的 JSON，请检查格式。');
  return {
    unsigned:tr('这是一份未签名的清单，请选择已签名的扩展包。'),
    signature:tr('签名无效，请使用发布方提供的原始扩展包。'),
    version:tr('此扩展版本与当前应用不兼容。'),
    publisher:tr('签名或发布方与已安装版本不同，已阻止替换。'),
    downgrade:tr('请选择更高版本的扩展。'),
    capability:tr('扩展的声明权限与操作不匹配。'),
    changed:tr('扩展已变化，请刷新后重试。'),
    size:tr('安装包不能超过 64 KiB，最多安装 32 个扩展。'),
  }[error.message]||tr('请检查扩展签名、格式和兼容版本。');
}

export default function DeskExtensions({run}){
  useLocale();
  const input=useRef(null);
  const [rows,set]=useState([]),[candidate,review]=useState(null),[error,fail]=useState('');
  const [busy,lock]=useState(false),[selected,select]=useState(null);
  const [revision,reload]=useState(0);
  const ticket=useRef(0);
  useEffect(()=>{
    let live=true;
    const changed=event=>{
      if(event.key&&event.key!==extensionKey)return;
      ticket.current=null;
      select(null);review(null);reload(value=>value+1);
    };
    window.addEventListener('storage',changed);
    readExtensions().then(items=>{if(live)set(items);}).catch(()=>{if(live)fail(tr('扩展验证失败，已停止加载。'));});
    return ()=>{live=false;window.removeEventListener('storage',changed);};
  },[revision]);
  function choose(event){
    const [file]=event.target.files;event.target.value='';
    void inspect(file);
  }
  async function inspect(file){
    if(!file)return;
    const id=ticket.current=Symbol();
    review(null);lock(true);
    try{
      if(file.size>maxExtensionBytes)throw Error('size');
      const source=await file.text();
      const pack=await inspectExtension(source);
      const change=extensionChange(await readExtensions(),pack);
      if(id!==ticket.current)return;
      review({...pack,...change,source});fail('');
    }catch(e){fail(problem(e));}finally{lock(false);}
  }
  async function save(change){
    lock(true);
    try{
      const next=await modifyExtension(change);
      select(null);set(next);review(null);fail('');
    }catch(e){fail(e.name==='QuotaExceededError'?tr('无法保存扩展，请检查可用空间。'):problem(e));}
    finally{lock(false);}
  }
  async function open(row,index){
    const id=ticket.current=Symbol();
    try{
      const action=await allowedAction(row,index);
      if(ticket.current!==id)return;
      fail('');
      if(action.kind==='navigate')run({action:'tab:'+action.page});
      else select({row,index,action});
    }catch(e){fail(problem(e));}
  }
  return <section className="desk-paper desk-extensions">
    <header>
      <h3><Blocks/>{tr('本地扩展')}<small>{hostVersion}</small></h3>
      <small>{tr('仅支持已签名的 .json 文件，最大 64 KiB。')}</small>
      <button className="desk-primary" disabled={busy} onClick={()=>input.current.click()}><FileUp/>{tr('安装或更新')}</button>
      <input hidden ref={input} type="file" accept=".json" onChange={choose}/>
    </header>
    <p>{tr('扩展只执行已声明的本地规则或页面导航，不能执行命令或联网。')}</p>
    <ExtensionFormat/>
    {!candidate&&!rows.some(row=>row.pluginId==='local.example.android-health')&&<button disabled={busy}
      onClick={()=>inspect(new Blob([JSON.stringify(example)]))}><Blocks size={15}/>{tr('试用内置示例：Android 日志速查')}</button>}
    {error&&<p role="alert" className="flex items-center gap-2">{error}
      <button className="wb-icon-btn wb-compact" onClick={()=>{fail('');reload(v=>v+1);}} aria-label={tr('刷新')}><RefreshCw size={16}/></button></p>}
    {candidate&&<section className="my-3 rounded-xl border border-current/15 p-4">
      <strong>{candidate.name} · {candidate.publisher} · {candidate.old&&candidate.old.version+' → '}{candidate.version}</strong>
      <p className="mt-2 break-all text-xs">{tr('请向发布方核对签名指纹')} · {'SHA-256'} · {candidate.id}</p>
      <Permissions row={candidate} added={candidate.old?candidate.added:[]}/>
      {candidate.old&&candidate.added.length>0&&<p role="status" className="mb-2 text-xs">{tr('高亮的是新增权限，请核对。')}</p>}
      <div className="mb-3 max-h-36 overflow-y-auto">{candidate.actions.map((action,index)=><p key={index} className="my-1 break-all text-xs">
        {action.title}{action.page?' → '+action.page:' · '+tr('{0} 条规则',{0:action.rules.length})}</p>)}</div>
      <div className="wb-actions">
        <button className="desk-primary" disabled={busy} onClick={()=>save({type:'install',source:candidate.source,previous:candidate.old?.source})}>
          <ShieldCheck/>{candidate.old?tr('信任并更新'):tr('信任并启用')}</button>
        <button className="wb-btn" onClick={()=>review(null)}>{tr('取消')}</button>
      </div>
    </section>}
    {rows.map(row=><div key={row.pluginId} className="my-2 border-t border-current/10 py-3">
      <div className="desk-bar"><strong>{row.blocked?tr('签名或版本无效，已隔离'):row.name+' · '+row.version}</strong>
        <small>{row.publisher}</small>
        <div className="wb-actions">{!row.blocked&&<button className="wb-btn" disabled={busy} aria-pressed={row.enabled}
          onClick={()=>save({...row,type:'toggle',enabled:!row.enabled})}>{row.enabled?tr('停用'):tr('启用')}</button>}
          <button className="wb-icon-btn wb-danger" disabled={busy} aria-label={tr('移除')} onClick={()=>save({...row,type:'remove'})}><Trash2 size={16}/></button></div>
      </div>
      {!row.blocked&&<details className="mb-2 text-xs"><summary>{tr('查看权限与签名')}</summary>
        <Permissions row={row}/><p className="select-text break-all opacity-80">{row.id}</p>
      </details>}
      {row.enabled&&<div className="desk-controls">{row.actions.map((action,index)=>
        <button key={index} disabled={busy} aria-pressed={selected?.row===row&&selected.index===index}
          onClick={()=>open(row,index)}>{action.title}</button>)}</div>}
      {row.enabled&&selected?.row===row&&<DeskExtensionRun {...selected} close={()=>select(null)}/>}
    </div>)}
  </section>;
}
