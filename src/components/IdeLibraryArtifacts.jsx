import {useState} from 'react';
import {ArrowLeftRight,FolderOpen,Package,Search,X} from 'lucide-react';
import {formatDateTime,formatNumber,tr,useLocale} from '../shared/i18n.js';
import ChoiceMenu from './ChoiceMenu.jsx';

const name=value=>value?.split(/[\\/]/).pop();
const bytes=value=>formatNumber(value)+' B';
const delta=value=>(value>0?'+':'')+bytes(value);
const signer=row=>row.externalAlias||row.signingConfig||tr('项目默认签名');
const issue=row=>row.issue==='APK_MISSING'?tr('文件不存在'):tr('文件已变更');
const signature=row=>row.signers.length?row.signers.join('\n'):row.signature==='unsigned'?tr('未签名'):
  row.signature==='v1'?'v1 · '+tr('未验证'):tr('未验证');
const period=(value,end=false)=>value?new Date(value+(end?'T24:00:00':'T00:00:00')).getTime():undefined;

function Comparison({result}){
  const {before,after,granted,removed,resources}=result;
  const labels={added:tr('新增'),removed:tr('移除'),changed:tr('变化')};
  const fields=[
    [tr('包名'),row=>row.packageName],[tr('版本'),row=>row.version],[tr('版本号'),row=>row.versionCode],
    [tr('文件大小'),row=>bytes(row.size),delta(after.size-before.size)],
    [tr('签名'),signature],[tr('资源'),row=>bytes(row.resourceSize),delta(after.resourceSize-before.resourceSize)],
  ];
  const total=resources.added+resources.removed+resources.changed;
  return <section className="ide-box ide-library-diff">
    <table><thead><tr><th>{tr('对比结果')}</th><th>A</th><th>B</th></tr></thead>
      <tbody>{fields.map(([label,read,change])=><tr key={label}>
        <th>{label}{change&&<small>{change}</small>}</th>
        <td>{read(before)||'—'}</td><td className={read(before)!==read(after)?'ide-ok':''}>{read(after)||'—'}</td>
      </tr>)}</tbody>
    </table>
    <strong>{tr('权限变化')} · +{formatNumber(granted.count)} / −{formatNumber(removed.count)}</strong>
    {[granted,removed].map((set,index)=>set.count>0&&<div key={index} className="ide-library-changes">
      {set.names.map(item=><code key={item}>{index?'− ':'+ '}{item}</code>)}
      {set.names.length<set.count&&<small>{tr('仅显示前 {0} 项',{0:set.names.length})}</small>}
    </div>)}
    <strong>{tr('资源变化')} · {Object.entries(labels).map(([key,label])=>label+' '+formatNumber(resources[key])).join(' / ')}</strong>
    {total>0&&<div className="ide-library-changes">
      {resources.items.map((item,index)=><div key={index}>
        <span>{labels[item.change]}</span><code>{item.name}</code><span>{delta(item.delta)}</span>
      </div>)}
      {resources.items.length<total&&<small>{tr('仅显示前 {0} 项',{0:resources.items.length})}</small>}
    </div>}
  </section>;
}

function Filters({projects,locked,load}){
  const [fields,setFields]=useState({});
  function input(key,label,type='search'){
    return <input className="wb-field" aria-label={label} placeholder={label} type={type} maxLength={128} disabled={locked}
      value={fields[key]||''} onChange={e=>setFields({...fields,[key]:e.target.value})}/>;
  }
  return <form className="ide-library-filters" onSubmit={e=>{
    e.preventDefault();
    load({...fields,from:period(fields.from),to:period(fields.to,true)});
  }}>
    <ChoiceMenu compact={false} value={fields.root||''} disabled={locked} aria-label={tr('项目')}
      onChange={e=>setFields({...fields,root:e.target.value})}>
      <option value="">{tr('全部项目')}</option>
      {projects.map(path=><option key={path} value={path}>{name(path)} · {path}</option>)}
    </ChoiceMenu>
    {input('channel',tr('渠道'))}
    {input('version',tr('版本'))}
    {input('signing',tr('签名'))}
    <label>{tr('开始日期')}{input('from',tr('开始日期'),'date')}</label>
    <label>{tr('结束日期')}{input('to',tr('结束日期'),'date')}</label>
    <div className="ide-buttons">
      <button type="submit" disabled={locked}><Search/>{tr('筛选')}</button>
      <button type="button" disabled={locked} onClick={()=>{setFields({});load({});}}>{tr('重置')}</button>
    </div>
  </form>;
}

export default function IdeLibraryArtifacts({data,run,refresh,locked}){
  useLocale();
  const [selected,setSelected]=useState([]),[result,setResult]=useState(null);
  const [filter,setFilter]=useState({});
  const {projects,items,offset,pageSize,count}=data;
  function toggle(row){
    setResult(null);
    setSelected(selected.some(item=>item.id===row.id)?selected.filter(item=>item.id!==row.id):[...selected,row]);
  }
  return <>
    <Filters {...{projects,locked}} load={filter=>{setFilter(filter);refresh({filter});}}/>
    <div className="ide-section-head ide-library-selection">
      <div className="ide-buttons">
        {selected.map((row,index)=><button key={row.id} onClick={()=>toggle(row)} disabled={locked} title={row.apk}>
          {index?'B':'A'} · <span className="ide-truncate">{name(row.apk)}</span><X/></button>)}
        {!selected.length&&<small>{tr('按顺序选择两个 APK 进行对比。')}</small>}
      </div>
      <button disabled={locked||selected.length!==2} className="desk-primary"
        onClick={()=>{setResult(null);run({op:'compare',ids:selected.map(row=>row.id)},setResult);}}>
        <ArrowLeftRight/>{tr('对比 APK')} · {selected.length}/2</button>
    </div>
    {result&&<Comparison result={result}/>}
    {!count&&<div className="ide-library-empty"><Package/>{tr('暂无匹配的 APK。')}</div>}
    <div className="ide-library-list">
      {items.map(row=>{
        const checked=selected.some(item=>item.id===row.id);
        return <article key={row.id}>
          <label>
            <input type="checkbox" checked={checked} onChange={()=>toggle(row)}
              disabled={locked||!!row.issue||!checked&&selected.length>=2}/>
            <span>
              <strong title={row.apk}>{name(row.apk)}</strong>
              <small title={row.root}>{name(row.root)} · {row.module} · {row.variant} · {row.version||'—'}</small>
              <small title={row.fingerprint}>{signer(row)}{row.fingerprint?' · '+row.fingerprint.slice(0,12):''}</small>
            </span>
          </label>
          <div>
            <span>{bytes(row.size)}</span><small>{formatDateTime(row.date)}</small>
            {row.issue&&<small className="ide-error">{issue(row)}</small>}
          </div>
          <button className="ide-link" title={tr('打开所在文件夹')} aria-label={tr('打开所在文件夹')}
            disabled={locked||!!row.issue} onClick={()=>run({op:'reveal',ids:[row.id]})}><FolderOpen/></button>
        </article>;
      })}
    </div>
    {count>pageSize&&<div className="ide-buttons">
      <button disabled={locked||offset===0} onClick={()=>refresh({filter,offset:offset-pageSize})}>{tr('上一页')}</button>
      <small>{formatNumber(offset+1)}–{formatNumber(offset+items.length)} / {formatNumber(count)}</small>
      <button disabled={locked||offset+pageSize>=count} onClick={()=>refresh({filter,offset:offset+pageSize})}>{tr('下一页')}</button>
    </div>}
  </>;
}
