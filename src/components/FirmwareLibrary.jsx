import { useEffect, useRef, useState } from 'react';
import { Archive, FileUp, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { confirmAppMessage } from '../shared/appMessageDialog';
import SelectMenu from './SelectMenu';
import { isDarkTheme } from '../shared/theme';
import { firmwareSuggestion } from '../shared/firmwareSuggestion';

const initial = { product:'', hardware:'', build:'', branch:'main', order:1, parent:0,
  channel:'test', issues:'', fallback:'', packageName:'', version:'' };

function Registration({ theme, file, onSubmit, items,board }) {
  const [draft, change] = useState(()=>({...initial,...firmwareSuggestion(file,items,board)}));
  const [customParent, custom] = useState(false);
  const labels = { product:tr('产品标识'), hardware:tr('硬件修订'), build:tr('构建标识'),
    order:tr('构建顺序'), parent:tr('父构建序号'), branch:tr('分支'), issues:tr('已知问题'),
    fallback:tr('回退版本'), packageName:tr('包名'), version:tr('预期应用版本') };
  const fields = keys => keys.map(key => <label className="grid min-w-0 gap-1.5" key={key}>
    <span className={theme.textMuted}>{labels[key]}</span>
    <input type={['order','parent'].includes(key)?'number':'text'} min={key==='order'?1:0} maxLength={128}
      className={'min-w-0 rounded-lg border px-3 py-2 '+theme.input} value={draft[key]}
      onChange={event=>{
        const value = event.target.type==='number' ? Number(event.target.value) : event.target.value;
        if(key==='parent')custom(true);
        change(old=>({...old,[key]:value,...(key==='order'&&!customParent&&{parent:Math.max(0,value-1)})}));
      }}/></label>);
  const channels = [{value:'test',label:tr('测试版')},{value:'release',label:tr('正式版')},{value:'custom',label:tr('客户定制版')}];
  const last = items.find(item=>!draft.product||item.product===draft.product);
  return <div className="space-y-3 rounded-xl border border-current/10 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="mr-auto break-all">{file.fileName}</strong>
      {last && <button type="button" className="text-emerald-600 dark:text-emerald-400" onClick={()=>{
        custom(false);
        change({...initial, product:last.product, hardware:last.hardware, branch:last.branch, channel:last.channel,
          packageName:last.packageName, version:last.version, parent:last.order, order:last.order+1});
      }}>{tr('沿用上一构建信息')}</button>}
      <SelectMenu compact className="w-36" ariaLabel={tr('版本类型')} isDark={isDarkTheme(theme)}
        options={channels} value={draft.channel} onChange={channel=>change({...draft,channel})}/>
    </div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{fields(['product','hardware','build','order','parent','branch'])}</div>
    <p className={theme.textMuted}>{tr('按文件名、板卡与已登记版本预填，请核对构建标识和硬件修订。')}</p>
    <details>
      <summary className="cursor-pointer">{tr('应用验收与回退信息（可选）')}</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">{fields(['packageName','version','issues','fallback'])}</div>
    </details>
    {Boolean(draft.packageName.trim())!==Boolean(draft.version.trim())&&
      <p className="text-amber-600" role="alert">{tr('请同时填写包名与预期应用版本。')}</p>}
    <button type="button" disabled={!draft.product.trim()||!draft.hardware.trim()||!draft.build.trim()||!draft.branch.trim()||
      draft.order<=draft.parent||draft.parent<0||Boolean(draft.packageName.trim())!==Boolean(draft.version.trim())}
      className={'rounded-lg px-4 py-2 disabled:opacity-40 '+theme.button.primary} onClick={()=>onSubmit(draft)}>
      {tr('计算整包摘要并登记')}
    </button>
  </div>;
}

export default function FirmwareLibrary({platform,file,theme,locked,digest,board}) {
  const locale=useLocale();
  const [data,set]=useState(null), [query,search]=useState(digest||''), [busy,lock]=useState(false);
  const panel=useRef(null);
  useEffect(()=>{
    if(digest&&panel.current&&!locked){
      panel.current.open=true;
      panel.current.scrollIntoView({block:'nearest'});
    }
  },[digest,locked]);
  const [error,warn]=useState(''), [show,toggle]=useState(false);
  const gate=useRef(false), picker=useRef(null);
  const items=data?.items||[];
  async function action(input) {
    if(gate.current)return;
    gate.current=true;
    lock(true);warn('');
    try {
      if(input.action==='import'){
        if(!input.file||input.file.size>512000)throw Error();
        input={action:'import',manifest:JSON.parse((await input.file.text()).replace(/^\uFEFF/,''))};
      }
      const result=await window.electronAPI.firmwareLibrary(platform,{revision:data?.revision,details:true,...input});
      if(!result?.ok)throw Error();
      set(result);
      if(input.action!=='list'){toggle(false);search('');}
    } catch { warn(tr('版本库操作未完成，请检查平台、构建信息和文件，刷新后重试。')); }
    finally { gate.current=false;lock(false); }
  }
  const visible=items.filter(row=>[row.product,row.hardware,row.branch,row.build,row.sha256,row.source,row.issues]
    .join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const button='inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 disabled:opacity-40 '+theme.button.secondary;
  const channels={test:tr('测试版'),release:tr('正式版'),custom:tr('客户定制版')};
  const labels={pass:tr('通过'),fail:tr('失败'),unknown:tr('未验证')};
  const fields={branch:tr('分支'),channel:tr('版本类型'),packageName:tr('包名'),version:tr('预期应用版本'),
    issues:tr('已知问题'),fallback:tr('回退版本'),source:tr('来源')};
  const differences={added:tr('新增'),removed:tr('移除'),changed:tr('已更改')};
  return <details ref={panel} className={'min-w-0 rounded-xl border p-4 sm:p-5 '+theme.card}
    onToggle={e=>{if(e.currentTarget.open&&!locked)void action({action:'list'});}}>
    <summary className="cursor-pointer text-sm font-semibold">{tr('固件版本库')} · {platform.toUpperCase()}</summary>
    <fieldset disabled={locked||busy} className="mt-4 min-w-0 space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" className={'min-w-0 flex-1 basis-52 rounded-lg border px-3 py-2 '+theme.input}
          placeholder={tr('搜索版本、产品、摘要或问题')} aria-label={tr('搜索版本、产品、摘要或问题')}
          value={query} onChange={e=>search(e.target.value)}/>
        <button type="button" className={button} onClick={()=>action({action:'list'})} aria-label={tr('刷新')}>
          {busy?<Loader2 size={14} className="animate-spin"/>:<RefreshCw size={14}/>}
        </button>
        <input ref={picker} hidden type="file" accept=".json" onChange={e=>{
          const file=e.target.files?.[0];e.target.value='';if(file)void action({action:'import',file});
        }}/>
        <button type="button" disabled={!data} className={button} onClick={()=>picker.current.click()}>
          <FileUp size={14}/>{tr('导入构建清单')}
        </button>
        {file?.firmwareId&&file.ok&&<button type="button" disabled={!data} aria-expanded={show} className={button} onClick={()=>toggle(!show)}>
          <Archive size={14}/>{show?tr('收起'):tr('登记所选固件')}
        </button>}
      </div>
      {show&&file?.ok&&<Registration key={file.firmwareId} {...{file,theme,items,board}} onSubmit={build=>action({action:'register',build,firmwareId:file.firmwareId})}/>}
      {error&&<p role="alert" className="text-amber-600">{error}</p>}
      {data?.missing&&<p role="alert" className="text-amber-600">{tr('验收记录读取不完整，暂不统计。')}</p>}
      {data&&!visible.length&&<p className={'rounded-xl border border-dashed border-current/15 p-4 text-center '+theme.textMuted}>
        {query?tr('没有匹配的记录'):tr('选择固件后可登记版本，或导入同一产品线的构建清单。')}
      </p>}
      <div className="max-h-96 space-y-2 overflow-auto">
        {visible.map(row=><details key={row.sha256} open={row.sha256===digest&&query===digest} className="min-w-0 rounded-lg border border-current/10 p-3">
          <summary className="cursor-pointer break-all">
            <strong>{row.build}</strong> · {row.product} / {row.hardware} · {channels[row.channel]} · {row.branch}
            <span className={'ml-2 '+theme.textMuted}>{tr('刷后验收')} · {tr('通过')} {row.counts.pass} · {tr('失败')} {row.counts.fail} · {tr('未验证')} {row.counts.unknown}</span>
          </summary>
          <div className={'mt-3 space-y-2 break-all '+theme.textMuted}>
            <p>{row.parent} → {row.order} · {row.source} · {row.available?tr('可用'):tr('不可用')}</p>
            <p className="font-mono">{tr('固件摘要')} · {row.sha256}</p>
            {row.issues&&<p>{tr('已知问题')} · {row.issues}</p>}
            {row.fallback&&<p>{tr('回退版本')} · {row.fallback}</p>}
            {row.packageName&&<p>{row.packageName} · {row.version}</p>}
            {row.delta&&<details className="rounded-lg border border-current/10 p-2">
              <summary className="cursor-pointer">{tr('版本差异')} · {row.delta.parent} → {row.build}</summary>
              <p className="my-2">{row.delta.fields.map(key=>fields[key]).join(' · ')}</p>
              <p>{row.delta.sha256.slice(0,12)}… → {row.sha256.slice(0,12)}…</p>
              {row.delta.changes?.map(change=><p className="mt-1" key={change.key}>
                {differences[change.type]} · {change.key} · {change.bytes>0?'+':''}{change.bytes.toLocaleString(locale)} B
              </p>)}
              {!row.delta.changes&&<p>{tr('旧版本缺少分文件摘要，仅比较登记信息和整包摘要。')}</p>}
            </details>}
            {row.runs.map(run=><details key={run.runId}>
              <summary className="cursor-pointer">{new Date(run.writtenAt).toLocaleString(locale)} · {run.stationId} · {labels[run.status]} · {run.bootMs??'—'} ms</summary>
              <p className="mt-1 select-text">{run.runId}</p>
              <p>{tr('硬件修订')} · {run.hardware||'—'} · {tr('构建标识')} · {run.actual||'—'} · {tr('应用版本')} · {run.app||'—'}</p>
            </details>)}
            <button type="button" className={button} onClick={async()=>{
              if(await confirmAppMessage({type:'question',title:tr('移除版本记录'),message:row.build,detail:tr('只移除登记信息，不会删除固件和测试证据。'),confirmLabel:tr('移除')}))
                await action({action:'remove',sha256:row.sha256});
            }}><Trash2 size={14}/>{tr('移除版本记录')}</button>
          </div>
        </details>)}
      </div>
    </fieldset>
  </details>;
}
