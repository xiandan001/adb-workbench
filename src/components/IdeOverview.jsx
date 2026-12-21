import {useEffect,useState} from 'react';
import {ArrowRight,ChevronRight,FolderOpen,Hammer,History,Layers3,Play} from 'lucide-react';
import {tr,formatDateTime,useLocale} from '../shared/i18n.js';
import {planShortcuts,rankProjects} from '../shared/ideWorkspace.js';
import './IdeOverview.css';

const launch=plan=>window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{plan}}));

export default function IdeOverview({compact=false,active=true,device,root,locked,go,apply,currentPackage}){
  useLocale();
  const [data,display]=useState(null),[failed,fail]=useState(false);
  const deviceId=compact?undefined:device?.id;
  useEffect(()=>{
    if(!active||!window.electronAPI?.deskIde)return;
    let live=true,timer;
    async function refresh(retries){
      try{
        const next=await window.electronAPI.deskIde({action:'overview',deviceId});
        if(!live)return;
        if(next.code==='BUSY'&&retries>0){timer=setTimeout(()=>refresh(retries-1),320);return;}
        if(!next.ok)throw Error();
        display(next);fail(false);
      }catch{if(live)fail(true);}
    }
    timer=setTimeout(()=>refresh(3),compact?280:0);
    return ()=>{live=false;clearTimeout(timer);};
  },[active,deviceId,root,compact]);
  if(!data)return compact?null:<section><small role="status">{failed?tr('请重新识别项目。'):tr('正在识别…')}</small></section>;
  const projects=rankProjects(data.projects,device,currentPackage,data.installed,data.history);
  const plans=planShortcuts(data,device,currentPackage);
  if(compact&&!plans.length)return null;
  const reasons={target:tr('当前应用'),installed:tr('设备已安装'),model:tr('机型或固件匹配'),history:tr('此设备部署过')};
  const cards=plans.slice(0,compact?3:6);
  const last=data.history.slice(0,3);
  return <section className={'dev-overview'+(compact?' dev-home':'')}>
    {!compact&&!root&&<div className="dev-start">
      <span><FolderOpen/></span><div><h3>{tr('选择源码项目')}</h3><small>{tr('选择项目根目录，自动识别应用模块、构建变体和签名。')}</small></div>
      <button className="desk-primary" disabled={locked} onClick={()=>apply('project')}>{tr('添加项目')}</button>
    </div>}
    {(plans.length>0||root)&&<div className="dev-group">
      <div className="ide-section-head">
        <h3><Layers3/>{tr('常用编译方案')}</h3>
        {!compact&&<button className="ide-link" onClick={()=>go('device')}><Hammer/>{tr('构建与部署')}<ArrowRight/></button>}
      </div>
      {!cards.length&&<small>{tr('在「批量编译」中保存方案，下次可直接从这里编译。')}</small>}
      <div className="dev-tiles">{cards.map(row=><article key={row.root+row.id}>
        <div><strong title={row.name}>{row.name}</strong>
          <small title={row.root}>{row.projectName} · {tr('{0} 个变体',{0:row.count})}</small></div>
        <button title={row.needsPassword?tr('补充密码'):tr('一键编译')} disabled={locked}
          onClick={()=>compact?launch(row):apply('runPlan',row)}><Play/>{row.needsPassword?tr('补充密码'):tr('一键编译')}</button>
      </article>)}</div>
    </div>}
    {!compact&&projects.length>0&&<div className="dev-group">
      <h3><FolderOpen/>{tr('源码项目')}</h3>
      {projects.map(row=><button key={row.root} className="dev-entry" disabled={locked}
        onClick={()=>row.root===root?go('device'):apply('selectProject',row.root)}>
        <span><strong>{row.name}</strong><small>{row.root}</small></span>
        <span>{row.reasons.map(key=>reasons[key]).join(' · ')}</span><ChevronRight/>
      </button>)}
    </div>}
    {!compact&&last.length>0&&<div className="dev-group">
      <div className="ide-section-head"><h3><History/>{tr('最近构建')}</h3>
        <button className="ide-link" onClick={()=>go('history')}>{tr('构建历史')}<ArrowRight/></button></div>
      {last.map(row=><button key={row.id} className="dev-entry" onClick={()=>go('history',row.id)}>
        <span><strong>{row.planName||row.variant}</strong><small>{formatDateTime(row.started)}</small></span>
        <span>{row.completed}/{row.count} · {!row.ended?tr('进行中'):row.stage==='completed'?tr('已完成'):row.stage==='cancelled'?tr('已取消'):tr('执行失败')}</span>
        <ChevronRight/></button>)}
    </div>}
  </section>;
}
