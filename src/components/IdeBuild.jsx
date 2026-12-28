import { Layers3, Hammer, Play, Square, FileCode2, CheckCircle2, OctagonAlert } from 'lucide-react';
import { formatNumber, tr, useLocale } from '../shared/i18n.js';
import ChoiceMenu from './ChoiceMenu.jsx';
import IdeExternalSigning from './IdeExternalSigning.jsx';
import IdeVariantSelect from './IdeVariantSelect.jsx';
import { BuildProgress, BuildFailure } from './IdeBuildStatus.jsx';
import { BuildSteps } from './IdeHistory.jsx';
import IdeBatch from './IdeBatch.jsx';
import IdeBatchResult from './IdeBatchResult.jsx';
import './IdeBatch.css';

function buildStage(stage) {
  return ({queued:tr('排队中'),sign:tr('正在签名'),build:tr('正在编译'),install:tr('正在安装'),launch:tr('正在启动应用'),
    completed:tr('已完成'),failed:tr('执行失败'),cancelled:tr('已取消')})[stage];
}

export function IdeBuild({root,git,project,refreshProject,module,variant,pick,job,deviceId,locked,apply,errorMessage,diagnose,isDark,
  signing,setSigning,external,setExternal,storeInput,keyInput,batch,switchBatch,submitBatch,initialPlan,setPlan,hidden,onPending,onReset}){
  useLocale();
  const active=job&&!job.ended;
  const disabled=locked||!!active||!variant||!project?.wrapper;
  const signatures=module?.signingConfigs||[];
  const variants=module?.variants||[];
  return <section className="ide-build" hidden={hidden}>
    <div className="ide-section-head">
      <h3>{tr('构建与部署')}</h3>
      {module&&<div className="workbench-tabs workbench-tabs-scroll" data-dark={isDark} role="group" aria-label={tr('构建与部署')}>
        <button aria-pressed={!batch} disabled={locked||!!active} onClick={()=>{if(batch)switchBatch(false);}}><Hammer/>{tr('单个构建')}</button>
        <button aria-pressed={batch} disabled={locked||!!active} onClick={()=>{if(!batch)switchBatch(true);}}>
          <Layers3/>{job?.items?tr('批量结果'):tr('批量编译')}
        </button>
      </div>}
    </div>
    {batch&&module?<>
      {project.modules.length>1&&<ChoiceMenu compact={false} aria-label={tr('应用模块')} value={module.path} disabled={!!active||locked||!!job?.items}
        onChange={event=>pick({path:event.target.value})}>
        {project.modules.map(row=><option value={row.path} key={row.path}>{row.path}</option>)}
      </ChoiceMenu>}
      {!project.wrapper&&<small>{errorMessage('WRAPPER')}</small>}
      {job?.items?<IdeBatchResult key={job.id} {...{job,apply,locked,errorMessage,onReset,diagnose,hidden}}/>:
        <IdeBatch git={git} key={root+'|'+module.path+'|'+(initialPlan?.id||'')+'|'+(initialPlan?.revision||0)} initialPlan={initialPlan} setPlan={setPlan} {...{root,module,refreshProject,locked,onPending,errorMessage}} canBuild={project.wrapper} submit={submitBatch}/>}
    </>:<>
    {module?<div className="ide-selects" data-signing="true">
      <label>{tr('应用模块')}
        <ChoiceMenu compact={false} aria-label={tr('应用模块')} value={module.path} disabled={!!active||locked}
          onChange={event=>pick({path:event.target.value})}>
          {project.modules.map(row=><option value={row.path} key={row.path}>{row.path}</option>)}
        </ChoiceMenu>
      </label>
      <IdeVariantSelect value={variant?.name} variants={variants} disabled={!!active||locked}
        onChange={name=>pick({path:module.path,name})}/>
      <label>{tr('APK 签名')}
        <ChoiceMenu compact={false} aria-label={tr('APK 签名')} disabled={!!active||locked}
          value={external||(active&&job.externalAlias)?'@file':active?job.signingConfig||'':signing}
          onChange={e=>e.target.value==='@file'?apply('keyFile'):setSigning(e.target.value)}>
          <option value="">{[tr('项目默认'),variant?.defaultSigning].filter(Boolean).join(' · ')}</option>
          <option value="@file">{tr('外部签名文件…')}</option>
          {signatures.map(name=><option key={name} value={name}>{name}</option>)}
        </ChoiceMenu>
      </label>
    </div>:<small>{project?tr('没有识别到 Android 应用模块，仍可定位源码。'):tr('请先选择源码项目。')}</small>}
    {external&&<IdeExternalSigning key={external.token} {...{external,setExternal,storeInput,keyInput,locked,apply}}/>}
    {signing&&<small className="ide-ok">{tr('仅本次构建使用 {0}，不会修改项目的默认签名。',{0:signing})}</small>}
    {project&&!project.wrapper&&<small>{errorMessage('WRAPPER')}</small>}
    <div className="ide-buttons">
      {active?<button disabled={locked} onClick={()=>apply('stopBuild')}><Square/>{tr('取消')}</button>:<>
        <button disabled={disabled||!deviceId} className="desk-primary" onClick={()=>apply('build',true)}><Play/>{tr('编译并部署')}</button>
        <button disabled={disabled} onClick={()=>apply('build',false)}><Hammer/>{tr('仅编译')}</button>
      </>}
    </div>
    {variant?.packageName&&<small className="ide-truncate" title={variant.packageName}>{variant.packageName}</small>}
    {job&&!job.items&&<div className="ide-box ide-progress" role="status">
      <div className="ide-section-head">
        <strong>{job.stage==='completed'?<CheckCircle2/>:job.code?<OctagonAlert/>:null}{buildStage(job.stage)}</strong>
        <small>{[job.module,job.variant,job.deviceId].filter(Boolean).join(' · ')}</small>
      </div>
      <BuildSteps row={job}/>
      {job.result?.noLauncher&&<small className="ide-ok">{tr('已安装，应用没有桌面启动入口。')}</small>}
      <BuildProgress key={job.id} job={job} active={!hidden}/>
      {job.stage==='failed' ? <BuildFailure key={job.id+'-error'} row={job} {...{job,locked,errorMessage}}
        retry={()=>apply('retry',job)} locate={()=>diagnose(job,false,job)}/> : job.code&&<p className="ide-error">{errorMessage(job.code)}</p>}
      <button className="ide-link" onClick={()=>apply('history',job.id)}>{tr('构建详情')}</button>
      {(job.signingConfig||job.externalAlias)&&<small>{job.externalAlias?tr('外部签名 · {0}',{0:job.externalAlias}):tr('本次签名：{0}',{0:job.signingConfig})}
        {job.result?.signerSha256&&<code>{' · SHA-256 '+job.result.signerSha256}</code>}</small>}
      {job.result?.apk&&<button className="ide-link" title={job.result.apk} disabled={locked} onClick={()=>apply('reveal')}>
        <FileCode2/>{tr('定位 APK')}<span className="ide-truncate">{job.result.apk}</span>
      </button>}
      {job.result&&<small>{[job.result.packageName,job.result.version,formatNumber(Math.ceil(job.result.size/1024))+' KiB',job.result.activity].filter(Boolean).join(' · ')}</small>}
      {active&&!job.task&&<code className="ide-truncate">{job.lines.at(-1)}</code>}
      {job.lines.length>0&&<details>
        <summary>{tr('构建日志')}</summary><pre>{job.lines.join('\n')}</pre>
      </details>}
      {job.code&&!job.problem&&job.lines.length>0&&<button className="ide-link" onClick={()=>diagnose(job,false,job)}><FileCode2/>{tr('定位源码')}</button>}
    </div>}
    </>}
  </section>;
}
