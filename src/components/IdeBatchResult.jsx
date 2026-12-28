import { useState } from 'react';
import { CheckCircle2, FolderOpen, Loader2, OctagonAlert, Square } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { BuildProgress, BuildFailure } from './IdeBuildStatus.jsx';
import { explanation } from '../shared/ideBuildDiagnostics.js';
import WindowedDeviceList from './WindowedDeviceList.jsx';

export default function IdeBatchResult({job,apply,locked,errorMessage,onReset,diagnose,hidden}){
  useLocale();
  const [failedOnly,setFailedOnly]=useState(false);
  const {items,index,ended}=job;
  const failed=items.filter(row=>row.stage==='failed');
  const finished=items.filter(row=>row.stage==='completed').length;
  const rows=failedOnly?failed:items;
  const labels={completed:tr('已完成'),failed:tr('执行失败'),cancelled:tr('已取消'),
    sign:tr('正在签名'),queued:tr('排队中'),build:tr('正在编译')};
  return <div className="ide-batch ide-batch-results">
    <div className="ide-section-head" role="status">
      <strong>{ended||job.stage==='queued'?labels[job.stage]:tr('正在编译 {0}/{1}',{0:index+1,1:items.length})+' · '+items[index]?.variant}</strong>
      <small>{finished} / {items.length} {tr('已完成')}</small>
    </div>
    <BuildProgress job={job} active={!hidden}/>
    {ended&&failed.length>0&&<BuildFailure key={failed[0].variant} row={failed[0]} {...{job,locked,errorMessage}}
      locate={()=>diagnose(failed[0],false,job)}
      retry={()=>apply('retry',{id:job.id,root:job.root,module:job.module,variant:failed[0].variant})}/>}
    <WindowedDeviceList key={String(failedOnly)} items={rows} itemHeight={60} itemKey={row=>row.variant} className="ide-batch-rows">
      {row=><div className="ide-batch-output" data-stage={row.stage}>
        {row.stage==='completed'?<CheckCircle2/>:row.stage==='failed'?<OctagonAlert/>:
          row.stage==='build'?<Loader2 className="animate-spin"/>:<span/>}
        <div>
          <strong>{row.variant}</strong>
          <small className="ide-truncate">{row.externalAlias?tr('外部签名 · {0}',{0:row.externalAlias}):row.signingConfig||tr('项目默认签名')}</small>
        </div>
        {row.result?.apk?<button title={row.result.apk} className="ide-link" onClick={()=>apply('reveal',row.variant)} disabled={locked}>
          <FolderOpen/>{tr('定位 APK')}</button>:row.code?
          <small className="ide-result-error" title={explanation(row,errorMessage)}>{explanation(row,errorMessage)}</small>:
          <small>{labels[row.stage]||row.stage}</small>}
      </div>}
    </WindowedDeviceList>
    {!ended&&!items[index]?.task&&<code className="ide-truncate">{job.lines.at(-1)}</code>}
    <footer>
      <button onClick={()=>apply('history',job.id)}>{tr('构建详情')}</button>
      {ended&&failed.length>1&&<button disabled={locked} onClick={()=>apply('retry',{id:job.id,module:job.module,root:job.root})}>{tr('重试全部失败项')}</button>}
      {!!failed.length&&<button aria-pressed={failedOnly} onClick={()=>setFailedOnly(!failedOnly)}>
        {tr('执行失败')} · {failed.length}</button>}
      {ended?<button className="desk-primary" disabled={locked} onClick={onReset}>{tr('重新选择变体')}</button>:
        <button disabled={locked} onClick={()=>apply('stopBuild')}><Square/>{tr('取消')}</button>}
    </footer>
  </div>;
}
