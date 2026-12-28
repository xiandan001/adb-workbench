import { useEffect, useState } from 'react';
import { Bookmark, Check, CopyPlus, Save, Trash2, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import ChoiceMenu from './ChoiceMenu.jsx';
import './IdePlans.css';

export default function IdePlanBar({initialId,root,module,git,autoPull,setAutoPull,locked,canSave,run,prepare,restore,errorMessage,onSaved}){
  useLocale();
  const [plans,setPlans]=useState([]),[id,setId]=useState(initialId||'');
  const [editing,edit]=useState(''),[name,rename]=useState(''),[notice,notify]=useState('');
  const active=plans.find(item=>item.id===id);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>notify(''),3500);
    return ()=>clearTimeout(timer);
  },[notice]);
  const scope={root,module:module.path};
  useEffect(()=>{
    let current=true;
    window.electronAPI.deskIde({action:'plans',root,module:module.path}).then(result=>{
      if(!current)return;
      if(result.ok)setPlans(result.plans);
      else notify(errorMessage(result.code));
    }).catch(()=>{if(current)notify(errorMessage());});
    return ()=>{current=false;};
  },[root,module.path,errorMessage]);
  async function request(data){
    const result=await window.electronAPI.deskIde({...scope,...data});
    if(!result.ok)throw Error(errorMessage(result.code));
    return result;
  }
  async function load(next){
    notify('');edit('');
    const item=plans.find(row=>row.id===next);
    const result=item?await request({action:'loadPlan',id:next,revision:item.revision}):null;
    restore(result?.plan,result?.project);
    setId(next);
  }
  function begin(mode){
    edit(mode);notify('');
    rename(mode==='update'?active.name:'');
  }
  async function write(){
    const replace=editing==='update';
    const items=await prepare(true);
    const result=await request({action:'savePlan',name:name.trim(),items,autoPull,
      ...(replace?{id,revision:active.revision}:{})});
    const {plan}=result;
    onSaved(plan);
    setPlans(list=>[plan,...list.filter(row=>row.id!==plan.id)]);
    setId(plan.id);edit('');notify(tr('方案已保存'));
  }
  async function remove(){
    await request({action:'deletePlan',id,revision:active.revision});
    setPlans(list=>list.filter(row=>row.id!==id));setId('');edit('');notify('');
    restore(null);
  }
  return <section className="ide-plans" aria-label={tr('编译方案')}>
    <div className="ide-plan-bar">
      <Bookmark/><strong>{tr('编译方案')}</strong>
      {editing==='delete'?<>
        <span className="ide-truncate">{tr('删除方案“{0}”？',{0:active.name})}</span>
        <button disabled={locked} className="ide-plan-danger" onClick={()=>run(remove)}>{tr('确认删除')}</button>
      </>:editing?<form onSubmit={e=>{e.preventDefault();if(!locked&&name.trim()&&canSave)run(write);}}>
        <input className="wb-field" autoFocus maxLength={64} aria-label={tr('方案名称')} placeholder={tr('输入方案名称')} value={name} disabled={locked}
          onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();edit('');}}}
          onChange={e=>rename(e.target.value)}/>
        <button className="desk-primary" type="submit" disabled={locked||!name.trim()||!canSave}><Check/>{tr('保存')}</button>
      </form>:<>
        <ChoiceMenu compact={false} aria-label={tr('编译方案')} disabled={locked||!plans.length} value={id}
          onChange={e=>run(()=>load(e.target.value))}>
          <option value="">{plans.length?tr('自定义选择'):tr('暂无保存的方案')}</option>
          {plans.map(row=><option key={row.id} value={row.id}>{row.name} · {row.count}</option>)}
        </ChoiceMenu>
        <button className="ide-link" disabled={locked||!canSave} onClick={()=>begin(active?'update':'add')}>
          <Save/>{active?tr('更新方案'):tr('保存方案')}</button>
        {active&&<>
          <button disabled={locked||!canSave} title={tr('另存为')} aria-label={tr('另存为')} onClick={()=>begin('copy')}><CopyPlus/></button>
          <button disabled={locked} title={tr('删除方案')} aria-label={tr('删除方案')} onClick={()=>begin('delete')}><Trash2/></button>
        </>}
      </>}
      {editing&&<button disabled={locked} title={tr('取消')} aria-label={tr('取消')} onClick={()=>edit('')}><X/></button>}
      {(git||autoPull)&&<label className="ide-plan-pull">
        <input className="ide-clean-check" type="checkbox" checked={autoPull} disabled={locked}
          onChange={e=>{notify('');setAutoPull(e.target.checked);}}/>
        {tr('编译前自动拉取最新代码')}
      </label>}
    </div>
    {autoPull&&!git&&<small role="alert">{tr('未识别到 Git 仓库，请取消勾选或重新识别项目。')}</small>}
    {notice&&<small role="status">{notice}</small>}
  </section>;
}
