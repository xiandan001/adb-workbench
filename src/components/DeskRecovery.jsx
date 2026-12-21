import {useState,useEffect} from 'react';
import {History,Trash2} from 'lucide-react';
import {tr,formatDateTime,useLocale} from '../shared/i18n.js';
import {optIn,secretsOption,journal,recover,changed,forget} from '../shared/deskRecovery.js';
import WindowedDeviceList from './WindowedDeviceList.jsx';

export default function DeskRecovery({restore}){
  useLocale();
  const [list,show]=useState([]),[error,fail]=useState(''),[enabled,toggle]=useState(optIn),[locked,lock]=useState(false);
  const [file,preview]=useState(null);
  useEffect(()=>{
    let live=true,epoch=0;
    const refresh=()=>{
      const next=++epoch;
      journal().then(rows=>{if(live&&next===epoch)show(rows);}).catch(()=>{if(live)fail(tr('无法读取或保存本地记录。'));});
    };
    refresh();window.addEventListener(changed,refresh);
    return ()=>{live=false;window.removeEventListener(changed,refresh);};
  },[]);
  const labels={ssh:'SSH',script:tr('任务脚本'),appearance:tr('外观与投屏'),page:tr('最近页面'),workset:tr('工作集'),layout:tr('组合工作区')};
  const open=async (row,sessionId)=>{
    if(locked)return;
    lock(true);fail('');preview(null);
    try{
      const {body}=await recover(row);
      if(row.type==='ssh'){
        const detail={...body,sessionId};
        const updated=!window.dispatchEvent(new CustomEvent('desk:restore-ssh',{detail,cancelable:true}));
        if(!updated){preview({...body,choices:detail.choices,row});return;}
      }
      await restore(row.type,body);
    }catch(failure){fail(failure.message||tr('无法读取或保存本地记录。'));}
    finally{lock(false);}
  };
  return <section className="desk-paper">
    <h3><History/>{tr('恢复中心')}</h3>
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={enabled} onChange={e=>{
        try{localStorage.setItem(secretsOption,e.target.checked?'yes':'no');toggle(e.target.checked);}
        catch{fail(tr('保存偏好失败'));}
      }}/>{tr('在本机保留 SSH 草稿和脚本旧版')}
    </label>
    <p className="desk-empty my-2">{tr('恢复不执行命令或远端写入。最多保留 60 份本地快照，关闭后可手动删除已存记录。')}</p>
    {error&&<p role="alert" className="text-red-500">{error}</p>}
    {file&&<div className="my-3">
      <strong className="break-all">{file.path}</strong>
      {file.choices?<div className="desk-controls">
        <p>{tr('请选择要恢复草稿的 SSH 会话')}</p>
        {file.choices.map(target=><button key={target.id} disabled={locked} onClick={()=>open(file.row,target.id)}>
          {target.label} · {target.id.slice(-8)}
        </button>)}
      </div>:<p className="desk-empty">{tr('请打开原会话中的同一文件再恢复，或从下方复制。不会覆盖未保存的修改。')}</p>}
      <textarea className="wb-field w-full font-mono text-xs" rows={6} readOnly value={file.text}/>
      <button onClick={()=>preview(null)}>{tr('关闭')}</button></div>}
    <WindowedDeviceList items={list} itemHeight={48} itemKey={r=>r.id} className="max-h-80 overflow-auto" empty={<p className="desk-empty">{tr('暂无记录')}</p>}>
      {row=><div className="desk-link">
        <button className="desk-row" disabled={locked||row.damaged} onClick={()=>open(row)}>
          <small>{labels[row.type]}</small><span>{row.name}</span><small>{formatDateTime(row.at)}</small>
          <span className="!flex-none text-emerald-500">{tr('恢复')}</span>
        </button>
        <button disabled={locked} aria-label={tr('移除')} onClick={()=>forget(row.id).catch(()=>fail(tr('删除失败')))}><Trash2 size={14}/></button>
      </div>}
    </WindowedDeviceList>
  </section>;
}
