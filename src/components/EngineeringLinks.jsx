import {useState} from 'react';
import {tr,useLocale} from '../shared/i18n.js';

export default function EngineeringLinks({runId,theme}){
  useLocale();
  const [fields,change]=useState({project:'',build:'',revision:'',sha256:'',issue:'',round:''});
  const [draft,preview]=useState(null);
  const [links,show]=useState([]);
  const [busy,lock]=useState(false);
  const [message,note]=useState('');
  const api=window.electronAPI?.engineeringAction;
  if(!api)return null;
  const labels={project:tr('项目'),build:tr('构建号'),revision:tr('修订'),sha256:tr('固件摘要'),issue:tr('问题编号'),round:tr('轮次')};
  const actions={links:tr('查看关联'),link:tr('关联问题'),json:'JSON',junit:'JUnit XML',draft:tr('生成缺陷草稿'),
    build:tr('读取构建并申请测试'),confirm:tr('确认提交')};
  const outcomes={persistent:tr('持续异常'),new:tr('新增'),recovered:tr('恢复'),unknown:tr('未验证'),unchanged:tr('通过')};
  const clear=()=>{preview(null);note('');show([]);};
  const execute=async action=>{
    lock(true);clear();
    try{
      const res=await api(action,{runId,...fields,...(action==='confirm'?{draft}:{})});
      if(res.cancelled)return;
      if(!res.ok){note(res.error);return;}
      if(res.event)change({...fields,...res.event});
      if(res.draft)preview(res.draft);
      if(res.links)show(res.links);
      if(res.linked)show([res.linked]);
      note(res.ticket?.taskId || tr('已完成'));
    }catch{note(tr('读取失败'));}finally{lock(false);}
  };
  const cls='rounded-lg px-2 py-1.5 disabled:opacity-40 '+theme.button.secondary;
  return <details className="space-y-2 rounded-lg border border-current/15 p-3 text-xs">
    <summary className="cursor-pointer text-sm font-semibold">{tr('研发协作')} · {'ONES / Gerrit / Jenkins'}</summary>
    <p className={theme.textMuted}>{tr('本地关联与导出不联网。申请测试仅创建待审项，不会刷机。')}</p>
    <fieldset className="space-y-2" disabled={busy}>
      <div className="grid gap-2 sm:grid-cols-3">
        {Object.entries(labels).map(([key,label])=><label key={key}>{label}
          <input value={fields[key]} className={'mt-1 w-full min-w-0 rounded border p-2 '+theme.input}
            maxLength={100} onChange={e=>{clear();change({...fields,[key]:e.target.value});}}/>
        </label>)}
      </div>
      <div className="flex flex-wrap gap-2">
        {Object.keys(actions).filter(k=>k!=='confirm').map(k=><button className={cls} type="button" key={k}
          disabled={!fields.project||(k==='link'&&!fields.issue)} onClick={()=>execute(k)}>{actions[k]}</button>)}
      </div>
      {draft&&<>
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(draft,null,2)}</pre>
        <button className={cls} type="button" onClick={()=>execute('confirm')}>{actions.confirm}</button>
      </>}
    </fieldset>
    <p role="status">{message}</p>
    {links.filter(link=>!fields.issue||fields.issue===link.issue).map((link,i)=><p key={i} className="break-all">
      {link.issue} · {link.evidence} · {link.parent} · {outcomes[link.status]||tr('未验证')}
    </p>)}
  </details>;
}
