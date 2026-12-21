import { useState } from 'react';
import { ClipboardCopy } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { assessRelease, crossChecks } from '../shared/labRelease';

export default function QualityRelease({report,group,theme,disabled,onOpen,onAxis}) {
  useLocale();
  const [copied,done]=useState('');
  const release=assessRelease(report,group);
  const tests=crossChecks(report,group);
  const labels={block:tr('存在阻断'),review:tr('需要补验'),pass:tr('本项通过')};
  const recommendations={
    repeat:tr('原条件复测，先补齐缺口并核查偶发失败。'),
    station:tr('保持原设备、固件和脚本不变，换工位验证。'),
    device:tr('保持固件和工位不变，换已知正常的同型号设备。'),
    firmware:tr('固定设备和工位，对比已知稳定固件。'),
    transport:tr('其余条件不变，仅切换连接方式并重新核对设备。'),
    script:tr('在同一环境比对脚本版本和输入，检查失败是否跟随脚本。'),
  };
  const note=row=>recommendations[row.kind]+(row.observed?' '+tr('已有通过对照：{0}',{0:row.value}):'');
  const title=report.scriptName+' · '+group.key;
  const status=labels[release.verdict];
  const metrics=[
    [tr('成功轮次'),group.success],[tr('失败轮次'),group.failed],
    [tr('未覆盖'),group.uncovered],[tr('待复核'),release.excluded.length+release.missing.length],
  ];
  const summary=[title,status,...metrics.map(([key,value])=>key+': '+value),tr('规则版本')+' '+report.rules.revision,
    ...group.runs.map(r=>[r.taskId,r.firmware,r.station,r.success+'/'+r.actual,labels[r.decision]].join(' · ')),
    ...release.excluded.map(r=>r.taskId+' · '+r.issues.join(' · ')),...tests.map(note),
    tr('仅覆盖当前脚本及选定范围，不代表整版放行。')].join('\n');
  const button='inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 disabled:opacity-40 '+theme.button.secondary;
  return <section className="space-y-3 rounded-xl border border-current/10 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="mr-auto break-all">{tr('版本验收')} · {title}</strong>
      <strong className={release.verdict==='pass'?'text-emerald-600':release.verdict==='block'?'text-red-500':'text-amber-600'}>{status}</strong>
      <button type="button" className={button} onClick={async()=>{
        try { await navigator.clipboard.writeText(summary);done(tr('已复制')); } catch { done(tr('复制失败')); }
      }}><ClipboardCopy size={13}/>{copied||tr('复制验收摘要')}</button>
    </div>
    <div className="grid grid-cols-2 gap-2 tabular-nums sm:grid-cols-4">
      {metrics.map(([key,value])=><div key={key} className="rounded-md bg-current/5 p-2">
        <span className={theme.textMuted}>{key}</span><strong className="mt-1 block text-base">{value}</strong>
      </div>)}
    </div>
    <p className={theme.textMuted}>{tr('仅覆盖当前脚本及选定范围，不代表整版放行。')}</p>
    {release.blockers.map(row=><button type="button" key={row.taskId} className={button} disabled={disabled||!row.firstFailure}
      onClick={()=>onOpen(row.firstFailure)}>{tr('阻断')} · {row.taskId}</button>)}
    {!!tests.length&&<details>
      <summary className="cursor-pointer font-semibold">{tr('交叉复测建议')} · {tests.length}</summary>
      <ol className="mt-2 list-decimal space-y-2 pl-5 leading-5">
        {tests.map(item=><li key={item.kind}>{note(item)}{' '}
          {['station','firmware'].includes(item.kind)&&item.kind!==report.axis&&<button type="button" className="text-emerald-600 underline disabled:opacity-40"
            disabled={disabled} onClick={()=>onAxis(item.kind)}>{tr('查看对应趋势')}</button>}</li>)}
      </ol>
      <p className={'mt-2 '+theme.textMuted}>{tr('对照差异仅表示关联，不会自动刷写或执行。')}</p>
    </details>}
  </section>;
}
