import ChoiceMenu from '../ChoiceMenu.jsx';
import { useMemo, useState } from 'react';
import { ArrowRight, Save } from 'lucide-react';
import { tr, useLocale, formatDateTime } from '../../shared/i18n.js';
import { diffSnapshots, environmentFields, keyLabels, isReadable, labelFor, profileDiff, requestReading, studioError, targetKey } from '../../shared/deviceStudio.js';
import { listStudioData, templateMutation } from '../../shared/deviceLedger.js';
import { confirmAppMessage } from '../../shared/appMessageDialog.js';

function sourceChoices(devices, names, history, pair) {
  const bound = pair?.baseline && devices.some(d=>isReadable(d)&&targetKey(d)===pair.key);
  const local = (key,sample,label)=>({ id:pair.key+':'+key, sample, label:label+' · '+formatDateTime(sample.at) });
  return [
    ...(bound?[local('baseline',pair.baseline,tr('基准快照'))]:[]),
    ...(bound&&pair.latest&&pair.latest!==pair.baseline?[local('latest',pair.latest,tr('最新快照'))]:[]),
    ...devices.filter(isReadable).map(d=>({id:targetKey(d),row:d,label:labelFor(d,names)+' · '+d.id})),
    ...(history?.profiles || []).flatMap(p=>p.snapshots.map(s=>({id:s.id,label:[p.label||p.model,s.build,formatDateTime(s.at)].filter(Boolean).join(' · ')}))),
  ];
}
async function readChoice(source) {
  if (!source) throw Object.assign(Error(),{studioMessage:studioError('CHANGED')});
  if (source.sample) return source.sample;
  if (!source.row) return listStudioData('snapshots', source.id);
  const result = await requestReading(source.row,'snapshot');
  if (!result.ok) throw Object.assign(Error(), {studioMessage:studioError(result.code)});
  return result;
}

export function Compare({row, devices, names, history, run, busy, live, asset, pair, pin, capture}) {
  useLocale();
  const choices = sourceChoices(devices,names,history,pair);
  const [first, firstId] = useState('');
  const [second, secondId] = useState('');
  const [result,setComparison] = useState(null);
  const [group,setGroup] = useState('all');
  const [limit,setLimit] = useState(80);
  const [query,setQuery] = useState('');
  const target = choices.find(item=>item.row===row);
  const before = first ? choices.find(s=>s.id===first) : choices[0]?.sample ? choices[0] : target||choices[0];
  const after = second ? choices.find(s=>s.id===second)
    : before?.sample&&!choices[1]?.sample ? target : choices.find(s=>s!==before);
  const a=before?.sample,b=after?.sample;
  const rows=useSnapshotDiff(a,b);
  const comparison=rows?{a,b,rows,labels:[before.label,after.label]}:result;
  const reset = () => {
    firstId('');secondId('');setComparison(null);setLimit(80);setGroup('all');setQuery('');
  };
  const refresh = async () => { if(await capture())reset(); };
  const temporary=live&&!asset;
  const pairReady=pair?.latest&&pair.latest!==pair.baseline;
  const simple=temporary&&choices.filter(c=>!c.sample).length===1;
  const compare = () => run(async()=>{
    setComparison(null); setLimit(80);
    const [a,b] = await Promise.all([readChoice(before), readChoice(after)]);
    setComparison({ a,b, rows:diffSnapshots(a,b), labels:[before.label,after.label] });
  });
  const knownGroups = {all:tr('全部'),system:tr('系统参数'),metrics:tr('性能'),packages:tr('应用'),services:tr('系统服务')};
  const selected = comparison?.rows.filter(row=>(group==='all'||group===row.group)&&
    [row.label,row.before,row.after].join(' ').toLowerCase().includes(query.toLowerCase()));
  function picker(current, select, label) {
    return <div className="ds-card min-w-0">
      <div className="ds-muted mb-1">{label}</div>
      <ChoiceMenu compact={false} aria-label={label} className="w-full" value={current?.id||''} disabled={busy}
        onChange={e=>{select(e.target.value);setComparison(null);}}>
        {!current&&<option value="">{tr('请选择设备或快照')}</option>}
        {choices.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}
      </ChoiceMenu>
    </div>;
  }
  return <div className="ds-stack">
    {temporary&&<section className="ds-panel ds-stack">
      <div className="ds-row ds-between">
        <h3>{labelFor(row,names)} · {tr('仅本次连接，不存档')}</h3>
        <div className="ds-row">
          {pairReady&&<button className="wb-btn" disabled={busy} onClick={()=>{pin();reset();}}>{tr('将最新快照设为基准')}</button>}
          <button className="wb-btn wb-primary" disabled={busy} onClick={refresh}>{pair?.baseline?tr('采集并对比'):tr('采集基准快照')}</button>
        </div>
      </div>
      {!pairReady&&<p className="ds-muted">{pair?.baseline?
        tr('基准已固定。操作设备后再采集一次，即可查看变化。'):tr('先采集基准快照，操作设备后再采集一次。')}</p>}
    </section>}
    {!simple&&<div className="ds-grid">{picker(before,firstId,tr('参照设备或快照'))}{picker(after,secondId,tr('待比较设备或快照'))}</div>}
    {!simple&&!rows&&<div className="ds-row ds-between">
      <p className="ds-muted">{tr('在线设备读取当前值。历史快照不会再次访问设备。')}</p>
      <button className="wb-btn wb-primary" disabled={busy||!before||!after||before.id===after.id} onClick={compare}>{tr('比较差异')}<ArrowRight size={14}/></button>
    </div>}
    {comparison&&<>
      {comparison.a.platform!==comparison.b.platform&&<p className="ds-alert">{tr('不同平台的指标不可直接判定为回归。')}</p>}
      <p className="ds-muted">{comparison.labels[0]} → {comparison.labels[1]}</p>
      <div className="ds-row">{Object.entries(knownGroups).map(([key,label])=><button className="ds-tab" key={key}
        aria-pressed={key===group} onClick={()=>{setGroup(key);setLimit(80);}}>{label} · {comparison.rows.filter(item=>key==='all'||item.group===key).length}</button>)}
        <input className="wb-field" type="text" value={query} aria-label={tr('搜索差异')} placeholder={tr('搜索差异')} onChange={e=>{setQuery(e.target.value);setLimit(80);}}/>
      </div>
      <table className="ds-table">
        <thead><tr><th>{tr('差异项')}</th><th>{formatDateTime(comparison.a.at)}</th><th>{formatDateTime(comparison.b.at)}</th></tr></thead>
        <tbody>{selected.slice(0,limit).map((entry,i)=><tr key={i}>
          <td>{entry.label}</td><td>{entry.before||entry.before===0?entry.before:tr('未验证')}</td>
          <td className={entry.unknown?'ds-muted':'ds-bad'}>{entry.after||entry.after===0?entry.after:tr('未验证')}</td>
        </tr>)}</tbody>
      </table>
      {!selected.length&&<p className="ds-muted">{tr('当前条件下没有可显示的差异。')}</p>}
      {selected.length>limit&&<button className="wb-btn" onClick={()=>setLimit(n=>n+80)}>{tr('加载更多')}</button>}
    </>}
  </div>;
}

function useSnapshotDiff(a,b) {
  return useMemo(()=>a&&b&&a!==b?diffSnapshots(a,b):null,[a,b]);
}

export function Templates({row,live,busy,history,snapshot,capture,run,reload,apply}) {
  useLocale();
  const [name,setName]=useState('');
  const [chosen,setChosen]=useState('');
  const [excluded,setExcluded]=useState([]);
  const [result,setResult]=useState(null);
  const labels=keyLabels();
  const templates=history?.templates||[];
  const template=templates.find(t=>t.id===chosen)||templates[0];
  const differences=useMemo(()=>template&&snapshot?profileDiff(template,snapshot):null,[template,snapshot]);
  const selected = differences?.fields.filter(f=>f.writable&&!excluded.includes(f.key)) || [];
  const packageChanges=useMemo(()=>template&&snapshot?diffSnapshots(template,snapshot).filter(r=>r.group==='packages'):[],[template,snapshot]);
  if(!live||row?.transport!=='adb')return <p className="ds-muted">{tr('请选择已连接的 Android 设备。')}</p>;
  const save = () => run(async()=>{
    const next={ id:crypto.randomUUID(),at:Date.now(),...environmentFields(snapshot),
      name:name.trim()||[snapshot.info.model||row.model,snapshot.info.build||formatDateTime(snapshot.at)].join(' · ') };
    await templateMutation(next);setChosen(next.id);setName('');setExcluded([]);setResult(null);reload();
  });
  const applyToDevice = () => run(async()=>{
    const product=Object.fromEntries(['model','product','board'].filter(key=>template.info[key]).map(key=>[key,template.info[key]]));
    const result = await apply([row],{type:'environment', product, settings:Object.fromEntries(selected.map(field=>[field.key,field.value]))});
    if(result) setResult(result.results[0]);
  });
  return <div className="ds-stack">
    <div className="ds-panel ds-stack">
      <div className="ds-row ds-between"><h3>{tr('当前测试环境')}</h3><button className="wb-btn wb-primary" disabled={busy} onClick={()=>{setResult(null);void capture();}}>{snapshot?tr('刷新快照'):tr('采集快照')}</button></div>
      <p className="ds-muted">{tr('模板仅记录显示设置和应用版本，不复制账号、凭据或设备标识。应用时只改写已勾选的显示设置。')}</p>
      {snapshot&&<>
        <div className="ds-row"><strong>{snapshot.info.model}</strong><span className="ds-muted">{snapshot.info.build}</span></div>
        <div className="ds-row">{Object.entries(snapshot.settings).map(([key,v])=><span key={key} className="ds-card">{labels[key]} · {v}</span>)}</div>
        <div className="ds-row">
          <input className="wb-field" type="text" placeholder={tr('模板名称')} aria-label={tr('模板名称')} value={name} maxLength={80} onChange={e=>setName(e.target.value)}/>
          <button className="wb-btn" disabled={busy||!Object.keys(snapshot.settings).length} onClick={save}><Save size={15}/>{tr('保存为模板')}</button>
        </div>
      </>}
    </div>
    {result&&<div className={result.ok?'ds-good':'ds-alert'}>{result.ok?tr('设置已写入并回读一致。'):studioError(result.code)}
      {result.applied?.length>0&&<p>{result.applied.map(key=>labels[key]).join(' · ')}</p>}</div>}
    {template&&<div className="ds-panel ds-stack">
      <div className="ds-row ds-between">
        <ChoiceMenu compact={false} aria-label={tr('选择模板')} value={template.id} disabled={busy} onChange={e=>{setChosen(e.target.value);setExcluded([]);setResult(null);}}>
          {templates.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
        </ChoiceMenu>
        <button className="ds-link" disabled={busy} onClick={()=>run(async()=>{
          if(!await confirmAppMessage({type:'warning',message:tr('删除该环境模板？'),detail:template.name,confirmLabel:tr('删除模板')}))return;
          await templateMutation(template,true);reload();
        })}>{tr('删除模板')}</button>
      </div>
      {differences&&!differences.compatible&&<p className="ds-alert">{tr('产品、机型或主板不一致，只能查看差异。')}</p>}
      {differences&&<div className="ds-list">
        {differences.fields.map(({key,current,value,writable})=><div className="ds-row ds-between" key={key}>
          <label><input type="checkbox" checked={writable&&!excluded.includes(key)} disabled={busy||!writable}
            onChange={e=>setExcluded(prev=>e.target.checked?prev.filter(k=>k!==key):[...prev,key])}/>{labels[key]}</label>
          <span>{current??'—'} → {value}</span>
        </div>)}
        {!differences.fields.length&&<p className="ds-muted">{tr('没有需要改写的显示设置。')}</p>}
      </div>}
      {differences&&<><details><summary>{tr('应用版本差异')} · {packageChanges.length}</summary>
        <div className="ds-list max-h-44 overflow-auto">{packageChanges.map(item=><div className="ds-row ds-between" key={item.label}><span>{item.label}</span>
          <span>{item.after||'—'} → {item.before||'—'}</span></div>)}</div></details>
        <button className="wb-btn wb-primary self-end" disabled={!selected.length||busy} onClick={applyToDevice}>{tr('应用选中设置')} · {selected.length}</button></>}
    </div>}
  </div>;
}
