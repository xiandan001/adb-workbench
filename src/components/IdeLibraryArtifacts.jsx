import {useEffect,useEffectEvent,useState} from 'react';
import {ArrowLeftRight,Brush,UploadCloud,HardDrive,Trash2,FolderOpen,Package,Search,X} from 'lucide-react';
import {formatDateTime,formatNumber,tr,useLocale} from '../shared/i18n.js';
import {formatBytes} from '../shared/artifactWorkspace.js';
import IdeCleanup,{CleanupResult} from './IdeCleanup.jsx';
import IdeSvnBatch from './IdeSvnBatch.jsx';
import IdeSvn,{SvnMenu} from './IdeSvn.jsx';
import ChoiceMenu from './ChoiceMenu.jsx';

const name=value=>value?.split(/[\\/]/).pop();
const describe=row=>[name(row.apk),row.variant,formatDateTime(row.date)].join(' · ');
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

export default function IdeLibraryArtifacts({data,run,refresh,locked,running,root,onJob}){
  useLocale();
  const [selected,setSelected]=useState([]),[result,setResult]=useState(null);
  const [request,open]=useState(null),[notice,notify]=useState(null);
  const [menu,showMenu]=useState(null),[upload,showUpload]=useState(null);
  const [batch,showBatch]=useState(null);
  const [previous,setPrevious]=useState(data);
  const filter=data.filter||{};
  const {projects,items,offset,pageSize,count,missing=0}=data;
  const refreshVisible=useEffectEvent(()=>{
    if(!locked&&!running&&!request&&!document.hidden&&!document.querySelector('dialog[open]'))refresh();
  });
  useEffect(()=>{
    let timer;
    function focus(){
      clearTimeout(timer);
      timer=setTimeout(refreshVisible,250);
    }
    window.addEventListener('focus',focus);
    return ()=>{clearTimeout(timer);window.removeEventListener('focus',focus);};
  },[]);
  if(previous!==data){
    setPrevious(data);
    const changed=data.stale||count!==previous.count||missing!==(previous.missing||0);
    // Page changes are not deletions: preserve the A/B order across pages.
    const visible=new Map(items.map(row=>[row.id,row]));
    const replaced=new Set(offset===previous.offset?previous.items.map(row=>row.id):[]);
    const next=changed?[]:selected.map(row=>visible.get(row.id)||
      (replaced.has(row.id)?null:row)).filter(row=>row&&!row.issue);
    setSelected(next);
    setResult(null);
    if(data.stale)notify(null);
  }
  function toggle(row){
    setResult(null);
    setSelected(selected.some(item=>item.id===row.id)?selected.filter(item=>item.id!==row.id):[...selected,row]);
  }
  const chosen=new Set(selected.map(row=>row.id));
  const full=items.every(row=>chosen.has(row.id));
  const filters=[filter.root,filter.channel,filter.version,filter.signing,
    filter.from&&formatDateTime(filter.from),filter.to&&formatDateTime(filter.to-1)].filter(Boolean);
  const remove=rows=>open({kind:'apks',ids:rows.map(row=>row.id),
    scope:rows.length===1?describe(rows[0]):tr('已选 {0} 个 APK',{0:rows.length})});
  function done(value){
    open(null);notify(value);setSelected([]);setResult(null);
    if(value.files||value.missing)onJob?.(current=>current?.ended?null:current);
    refresh({filter,offset});
  }
  return <>
    {batch&&<IdeSvnBatch selection={batch} close={()=>showBatch(null)}/>}
    {upload&&<IdeSvn row={upload} close={()=>showUpload(null)}/>}
    {menu&&!locked&&<SvnMenu menu={menu} close={()=>showMenu(null)}
      upload={()=>{showMenu(null);showUpload(menu.row);}}
      reveal={()=>{showMenu(null);run({op:'reveal',ids:[menu.row.id]});}}/>}
    {request&&<IdeCleanup request={request} close={()=>open(null)} done={done}/>}
    <div className="ide-section-head ide-clean-bar">
      <div className="ide-label"><HardDrive/>{tr('记录大小 {0}',{0:formatBytes(data.bytes||0)})}
        {!!missing&&<small>{tr('已隐藏 {0} 条失效记录',{0:missing})}</small>}
        {!!data.keep&&<small title={root}>{tr('保留最近 {0} 次',{0:data.keep})}</small>}</div>
      <button disabled={locked||running} onClick={()=>open({kind:'missing',filter,root,keep:data.keep,
        scope:filters.length?[tr('当前筛选 · {0} 个 APK',{0:count}),...filters].join(' · '):tr('全部项目 · {0} 个 APK',{0:count})})}>
        <Brush/>{tr('清理与保留')}</button>
    </div>
    {running&&<small>{tr('正在构建，结束后可清理。')}</small>}
    <CleanupResult value={notice}/>
    <Filters {...{projects,locked}} load={filter=>{setSelected([]);setResult(null);notify(null);refresh({filter});}}/>
    <div className="ide-section-head ide-library-selection">
      <div className="ide-buttons">
        {!!items.length&&<button disabled={locked} onClick={()=>{
          setResult(null);setSelected(full?selected.filter(row=>!items.some(item=>item.id===row.id)):
            [...selected,...items.filter(row=>!chosen.has(row.id))]);
        }}>{full?tr('取消本页'):tr('本页全选')}</button>}
        {selected.length?<button className="ide-link" disabled={locked} onClick={()=>{setSelected([]);setResult(null);}}
          title={tr('取消选择')}>{tr('已选 {0} 项',{0:selected.length})}<X/></button>:
          <small>{tr('选中两项可对比 APK')}</small>}
      </div>
      <div className="ide-buttons">
        {selected.length>1&&<button className="ide-svn-bulk" disabled={locked||running||selected.some(item=>item.issue)}
          onClick={()=>showBatch(selected)}><UploadCloud/>{tr('批量上传 SVN')}</button>}
        {!!selected.length&&<button className="ide-clean-action" disabled={locked||running} onClick={()=>remove(selected)}>
          <Trash2/>{tr('删除所选')}</button>}
        <button disabled={locked||selected.length!==2||selected.some(row=>row.issue)} className="desk-primary"
          onClick={()=>{setResult(null);run({op:'compare',ids:selected.map(row=>row.id)},setResult);}}>
          <ArrowLeftRight/>{tr('对比 APK')}</button>
      </div>
    </div>
    {result&&<Comparison result={result}/>}
    {!count&&<div className="ide-library-empty"><Package/>{tr('暂无匹配的 APK。')}</div>}
    <div className="ide-library-list">
      {items.map(row=>{
        const checked=chosen.has(row.id);
        return <article key={row.id} onContextMenu={e=>{
          if(row.issue||locked||running)return;
          e.preventDefault();showMenu({row,x:e.clientX,y:e.clientY});
        }}>
          <label>
            <input type="checkbox" checked={checked} onChange={()=>toggle(row)}
              className="ide-clean-check" disabled={locked}/>
            <span>
              <span className="ide-apk-name">
                {checked&&selected.length<=2&&<b>{selected[0].id===row.id?'A':'B'}</b>}
                <strong title={row.apk}>{name(row.apk)}</strong>
              </span>
              <small title={row.root}>{name(row.root)} · {row.module} · {row.variant} · {row.version||'—'}</small>
              <small title={row.fingerprint}>{signer(row)}{row.fingerprint?' · '+row.fingerprint.slice(0,12):''}</small>
            </span>
          </label>
          <div>
            <span title={bytes(row.size)}>{formatBytes(row.size)}</span><small>{formatDateTime(row.date)}</small>
            {row.issue&&<small className="ide-error">{issue(row)}</small>}
          </div>
          <span className="ide-clean-row">
          <button className="ide-link ide-svn-trigger" title={tr('上传到 SVN')} aria-label={tr('上传到 SVN')+' · '+name(row.apk)}
            disabled={locked||!!running||!!row.issue} onClick={()=>showUpload(row)}><UploadCloud/>SVN</button>
          <button className="ide-link" title={tr('打开所在文件夹')} aria-label={tr('打开所在文件夹')}
            disabled={locked||!!row.issue} onClick={()=>run({op:'reveal',ids:[row.id]})}><FolderOpen/></button>
          <button className="ide-clean-icon" disabled={locked||running} title={tr('删除产物')}
            aria-label={tr('删除产物')+' · '+describe(row)} onClick={()=>remove([row])}><Trash2/></button>
          </span>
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
