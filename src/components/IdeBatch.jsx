import { useEffectEvent, useEffect, useState } from 'react';
import { CheckSquare2, Hammer, Search } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { batchItems, filterVariants, toggleVariants } from '../shared/ideVariants.js';
import ChoiceMenu from './ChoiceMenu.jsx';
import WindowedDeviceList from './WindowedDeviceList.jsx';
import { BatchKeyFields } from './IdeBatchKeys.jsx';
import { useBatchKeys } from './useBatchKeys.js';
import IdePlanBar from './IdePlanBar.jsx';

function PlanIssues({issues,locked,discard}){
  const labels={
    VARIANT:tr('找不到构建变体'),PACKAGE_MISMATCH:tr('应用包名已变化'),
    SIGNING:tr('签名配置已失效'),EXTERNAL_CHANGED:tr('外部签名文件已变化'),
  };
  return <div className="ide-plan-issues" role="alert">
    <div className="ide-section-head">
      <strong>{tr('需要处理 {0} 项',{0:issues.length})}</strong>
      <button disabled={locked} onClick={discard}>{tr('移除失效项')}</button>
    </div>
    <div>{issues.map(row=><p key={row.variant}>{[row.variant,labels[row.code],row.name].filter(Boolean).join(' · ')}</p>)}</div>
  </div>;
}

export default function IdeBatch({root,module,git,refreshProject,locked,canBuild,submit,errorMessage,onPending,initialPlan,setPlan}) {
  useLocale();
  const [query,search]=useState(''),[kind,filter]=useState('');
  const [selected,select]=useState(()=>new Set()),[overrides,sign]=useState(()=>new Map());
  const [only,showOnly]=useState(false),[error,fail]=useState('');
  const keys=useBatchKeys(errorMessage);
  const [issues,setIssues]=useState([]);
  const [planRef,setPlanRef]=useState(null);
  const [autoPull,setAutoPull]=useState(initialPlan?.autoPull===true);
  function rememberPlan(plan){
    setPlan?.(plan?.id?{id:plan.id,revision:plan.revision}:null);
    setPlanRef(plan?.id?{planId:plan.id,planRevision:plan.revision}:null);
  }
  const visible=filterVariants(module.variants,query,kind).filter(row=>!only||selected.has(row.name));
  const all=visible.length>0&&visible.every(row=>selected.has(row.name));
  const canSave=!!selected.size&&!issues.length&&(!autoPull||!!git);
  const disabled=locked||!canBuild||!canSave;
  function restore(plan,project){
    rememberPlan(plan);
    setAutoPull(plan?.autoPull===true);
    const items=plan?.items||[];
    const next=new Map();
    for(const row of items){
      if(row.externalSigning)next.set(row.variant,{token:row.externalSigning.token});
      else if(row.signingConfig)next.set(row.variant,{signingConfig:row.signingConfig});
    }
    const invalid=plan?.issues||[];
    for(const row of invalid){
      if(row.code==='SIGNING'||row.code==='EXTERNAL_CHANGED')next.set(row.variant,{missing:true});
    }
    if(project)refreshProject(project);
    keys.restore(plan?.files||[]);
    setIssues(invalid);
    const names=new Set([...items.map(row=>row.variant),...next.keys()]);
    select(names);sign(next);
    search('');filter('');showOnly(names.size>0);fail('');
  }
  const restoreInitial=useEffectEvent(restore);
  useEffect(()=>{
    if(!initialPlan)return;
    let live=true;
    queueMicrotask(()=>{if(live)restoreInitial(initialPlan);});
    return ()=>{live=false;};
  },[initialPlan]);
  const choose=(rows,checked)=>{
    const next=toggleVariants(selected,rows,checked);
    if(!checked){
      const remaining=new Map([...overrides].filter(([name])=>next.has(name)));
      const removed=new Set(rows.map(row=>row.name));
      setIssues(old=>old.filter(issue=>!removed.has(issue.variant)||!overrides.get(issue.variant)?.missing));
      keys.prune(remaining);sign(remaining);
    }
    if(!next.size)showOnly(false);
    select(next);fail('');
  };
  const assign=(names,patch)=>{
    const next=new Map(overrides);
    for(const name of names){
      if(patch)next.set(name,patch);else next.delete(name);
    }
    setIssues(old=>old.filter(issue=>!names.includes(issue.variant)));
    keys.prune(next);sign(next);fail('');
  };
  async function run(action){
    if(locked)return;
    onPending(true);fail('');
    try{await action();}catch(e){fail(e.message||errorMessage());}
    finally{onPending(false);}
  }
  async function change(row,value){
    if(value==='@file'){
      const file=await keys.choose();
      if(file)assign([row.name],{token:file.token});
    }else if(value.startsWith('@'))assign([row.name],{token:value.slice(1)});
    else assign([row.name],value?{signingConfig:value}:null);
  }
  async function prepare(forPlan=false){
    const secrets=await keys.credentials(forPlan);
    const items=batchItems(module.variants,selected,overrides);
    if(issues.length||items.length!==selected.size)throw Error(errorMessage('VARIANT'));
    for(const item of items){
      const token=overrides.get(item.variant)?.token;
      if(!token)continue;
      if(!secrets.has(token))throw Error(errorMessage('EXTERNAL_CHANGED'));
      item.externalSigning=secrets.get(token);
    }
    return items;
  }
  return <section className="ide-batch">
    <IdePlanBar initialId={initialPlan?.id} {...{root,module,git,autoPull,setAutoPull,locked,run,prepare,restore,errorMessage,canSave}}
      onSaved={plan=>{keys.saved();rememberPlan(plan);}}/>
    {!!issues.length&&<PlanIssues issues={issues} locked={locked} discard={()=>{
      choose(issues.map(issue=>({name:issue.variant})),false);setIssues([]);
    }}/>}
    <div className="ide-batch-filter">
      <div className="ide-variant-search">
        <Search/>
        <input className="wb-field" type="search" value={query} placeholder={tr('搜索构建变体')} aria-label={tr('搜索构建变体')}
          onChange={e=>search(e.target.value)}/>
      </div>
      <div className="ide-filter-tabs">
        {[['',tr('全部')],['debug','Debug'],['release','Release']].map(([key,label])=>
          <button key={key} aria-pressed={kind===key} onClick={()=>filter(key)}>{label}</button>)}
      </div>
    </div>
    <div className="ide-batch-list">
      <div className="ide-batch-header">
        <button disabled={locked||!visible.length} onClick={()=>choose(visible,!all)}>
          <CheckSquare2/>{all?tr('取消全选'):tr('全选匹配项')} · {visible.length}
        </button>
        <button aria-pressed={only} disabled={!selected.size} onClick={()=>showOnly(!only)}>
          {tr('已选 {0} 项',{0:selected.size})}
        </button>
        <button disabled={locked||!selected.size} onClick={()=>choose(module.variants,false)}>{tr('清空')}</button>
      </div>
      <WindowedDeviceList key={JSON.stringify([kind,query,only])} items={visible} itemKey={row=>row.name} itemHeight={46}
        className="ide-batch-rows" empty={<p>{tr('没有匹配的变体')}</p>}>
        {row=>{
          const checked=selected.has(row.name);
          const override=overrides.get(row.name);
          const label=[tr('项目默认'),row.defaultSigning].filter(Boolean).join(' · ');
          return <div className="ide-batch-row" data-checked={checked}>
            <label>
              <input type="checkbox" checked={checked} aria-label={row.name} disabled={locked}
                onChange={()=>choose([row],!checked)}/>
              <span className="ide-truncate" title={row.name}>{row.name}</span>
            </label>
            {checked?<ChoiceMenu aria-label={row.name+' · '+tr('APK 签名')} disabled={locked}
              value={override?.missing?'@missing':override?.token?'@'+override.token:override?.signingConfig||''}
              onChange={e=>run(()=>change(row,e.target.value))}>
              {override?.missing&&<option value="@missing" disabled>{tr('重新指定签名')}</option>}
              <option value="">{label}</option>
              <option value="@file">{tr('外部签名文件…')}</option>
              {keys.files.map(file=><option key={file.token} value={'@'+file.token}>
                {[file.name,file.alias].filter(Boolean).join(' · ')}
              </option>)}
              {module.signingConfigs?.map(name=><option value={name} key={name}>{name}</option>)}
            </ChoiceMenu>:<small className="ide-truncate">{label}</small>}
          </div>;
        }}
      </WindowedDeviceList>
    </div>
    <BatchKeyFields {...{keys,overrides,locked,run,assign}}/>
    {error&&<p className="ide-error" role="alert">{error}</p>}
    <footer>
      <small>{overrides.size?tr('{0} 项使用指定签名，其余沿用项目默认。',{0:overrides.size}):tr('沿用各变体默认签名，仅编译，不安装。')}</small>
      <button className="desk-primary" disabled={disabled} onClick={()=>run(async()=>submit(await prepare(),{...planRef,autoPull}))}>
        <Hammer/>{tr('开始批量编译')}{selected.size>0?' · '+selected.size:''}
      </button>
    </footer>
  </section>;
}
