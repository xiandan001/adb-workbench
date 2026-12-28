import {useEffect,useRef,useState} from 'react';
import {ArrowRight,FileKey2,FolderOpen,Loader2,Plus,RefreshCw,Star} from 'lucide-react';
import {formatDateTime,formatNumber,tr,useLocale} from '../shared/i18n.js';
import ChoiceMenu from './ChoiceMenu.jsx';
import IdeLibraryArtifacts from './IdeLibraryArtifacts.jsx';
import './IdeLibrary.css';

const invoke=request=>window.electronAPI.deskIde({action:'library',...request});
const release=token=>{if(token)void invoke({action:'releaseKey',token}).catch(()=>{});};
const date=value=>formatDateTime(value,{dateStyle:'medium'});

function KeyImport({file,setFile,run,locked,root,refresh}){
  const input=useRef(null);
  useEffect(()=>()=>release(file?.token),[file?.token]);
  if(!file)return <button className="desk-primary" disabled={locked||!root} onClick={()=>
    run({action:'keyFile'},value=>setFile(value.keystore))}><Plus/>{tr('导入签名')}</button>;
  const read=()=>run({action:'keyAliases',token:file.token,storePassword:input.current.value},({aliases})=>{
    input.current.value='';
    setFile({...file,aliases,alias:aliases[0]});
  });
  return <div className="ide-box ide-library-import">
    <strong className="ide-label"><FileKey2/>{file.name}</strong>
    <small>{tr('只收藏密钥库引用和证书信息，不保存密码。')}</small>
    <div className="ide-buttons">
      {file.aliases?<ChoiceMenu compact={false} value={file.alias} aria-label={tr('密钥别名')} disabled={locked}
        onChange={e=>setFile({...file,alias:e.target.value})}>
        {file.aliases.map(alias=><option key={alias} value={alias}>{alias}</option>)}
      </ChoiceMenu>:<input className="wb-field" ref={input} type="password" maxLength={1024} autoComplete="new-password" disabled={locked}
        aria-label={tr('密钥库密码')} placeholder={tr('密钥库密码')}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&!e.repeat)read();}}/>}
      <button disabled={locked} onClick={()=>setFile(null)}>{tr('取消')}</button>
      <button className="desk-primary" disabled={locked} onClick={()=>file.aliases
        ?run({op:'import',token:file.token,alias:file.alias,root},()=>{setFile(null);refresh();}):read()}>
        {file.aliases?tr('加入收藏'):tr('读取别名')}</button>
    </div>
  </div>;
}

function Signature({row,locked,root,run,refresh,onSelect}){
  const {id,name,alias,modulePath,signingConfig,fingerprint,projects,validFrom,validTo}=row;
  const [now]=useState(Date.now);
  const expired=validTo&&validTo<now;
  const star=row.favorite?tr('取消收藏'):tr('加入收藏');
  return <article className="ide-box ide-library-key">
    <div className="ide-section-head">
      <div className="ide-label">
        <button className="ide-link" aria-label={star} title={star} aria-pressed={row.favorite} disabled={locked}
          onClick={()=>run({op:row.favorite?'unpin':'pin',id},()=>refresh())}><Star fill={row.favorite?'currentColor':'none'}/></button>
        <strong>{alias||signingConfig||tr('项目默认签名')}</strong>
        <small title={row.root}>{name||row.root.split(/[\\/]/).pop()+' · '+modulePath}</small>
      </div>
      <button disabled={locked||!root||!!row.root&&root!==row.root} onClick={()=>run({op:'use',id,root},onSelect)}>
        {tr('使用签名')}<ArrowRight/></button>
    </div>
    {row.variant&&<small>{tr('最近构建')} · {row.variant} · {formatDateTime(row.date)}</small>}
    {fingerprint?<div className="ide-library-certificate">
      <code>{tr('证书指纹')} · {'SHA-256 '+fingerprint}</code>
      <span>{tr('有效期')} · {validTo?date(validFrom)+' – '+date(validTo):tr('未知')}
        {expired&&<strong className="ide-error"> · {tr('已过期')}</strong>}</span>
      <span>{tr('使用项目')} · {projects.length?projects.map(path=>
        <span className="ide-library-tag" title={path} key={path}>{path.split(/[\\/]/).pop()}</span>):tr('无')}</span>
    </div>:<small>{tr('暂无可验证的构建证书。')}</small>}
  </article>;
}

function Signatures({data,root,locked,running,onSelect,run,refresh}){
  const [query,setQuery]=useState(''),[only,setOnly]=useState(false),[file,setFile]=useState(null);
  const [count,setCount]=useState(32);
  const rows=data.items.filter(row=>(!only||row.favorite)&&
    [row.alias,row.name,row.root,row.modulePath,row.signingConfig,row.fingerprint,...row.projects]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const disabled=locked||running;
  return <>
    <div className="ide-section-head">
      <div className="ide-buttons">
        <input className="wb-field" aria-label={tr('搜索签名')} placeholder={tr('搜索签名')} value={query} onChange={e=>setQuery(e.target.value)}/>
        <button aria-pressed={only} onClick={()=>setOnly(!only)}><Star/>{tr('常用签名')}</button>
      </div>
      <KeyImport {...{root,file,setFile,run,refresh}} locked={disabled}/>
    </div>
    {data.partial&&<small role="alert">{tr('部分编译方案无法读取。')}</small>}
    {!root&&<small>{tr('请先选择源码项目。')}</small>}
    {!rows.length&&<div className="ide-library-empty"><FileKey2/>{tr('暂无匹配的签名。')}</div>}
    {rows.slice(0,count).map(row=><Signature key={row.id} {...{root,row,run,refresh,onSelect}} locked={disabled}/>)}
    {rows.length>count&&<button onClick={()=>setCount(count+32)}>{tr('显示更多')}</button>}
  </>;
}

export default function IdeLibrary({mode,root,locked,running,onSelect,errorMessage,onPending,onJob}){
  useLocale();
  const [data,setData]=useState(null),[pending,setPending]=useState(''),[error,setError]=useState('');
  const [lastQuery,setLastQuery]=useState({});
  const mounted=useRef(false);
  const apk=mode==='artifacts';
  useEffect(()=>{
    mounted.current=true;
    let active=true;
    queueMicrotask(async()=>{
      if(!active)return;
      const result=await invoke({op:mode}).catch(()=>({ok:false}));
      if(!active)return;
      if(result.ok)setData(result);
      else setError(errorMessage(result.code));
    });
    return ()=>{active=false;mounted.current=false;};
  },[mode,root,errorMessage]);
  async function run(request,done,notice=''){
    setError(notice);
    setPending(request.op||request.action);
    onPending?.(true);
    const value=await invoke(request).catch(()=>({ok:false}));
    onPending?.(false);
    if(!mounted.current){
      release(value.keystore?.token||value.external?.token);
      return;
    }
    setPending('');
    if(value.cancelled)return;
    if(!value.ok){
      const message=value.code==='APK_MISSING'?tr('文件不存在'):value.code==='APK_CHANGED'?tr('文件已变更'):errorMessage(value.code);
      if(['reveal','compare'].includes(request.op)&&['APK_MISSING','APK_CHANGED','STALE'].includes(value.code)){
        setData({...data,stale:true});
        return refresh(lastQuery,message);
      }
      setError(message);
      return;
    }
    done?.(value);
  }
  const refresh=(params=lastQuery,notice='')=>run({op:mode,...params},value=>{
    setLastQuery(apk?{...params,offset:value.offset}:params);
    setData({...value,filter:params.filter});
  },notice);
  const disabled=!!locked||!!pending;
  return <section className="ide-library">
    <div className="ide-section-head">
      <h3 className="ide-label">{apk?<FolderOpen/>:<FileKey2/>}
        {apk?tr('产物中心'):tr('签名管理')}
        {data&&<small>{formatNumber(data.count??data.items.length)}</small>}
      </h3>
      <button className="ide-link" disabled={disabled} onClick={()=>refresh()}><RefreshCw/>{tr('刷新')}</button>
    </div>
    {error&&<div role="alert" className="ide-error">{error}</div>}
    {(!data&&!error||pending)&&<small role="status" className="ide-label"><Loader2 className="animate-spin"/>
      {pending==='compare'?tr('正在校验并对比 APK…'):tr('读取中…')}</small>}
    {data&&(apk?<IdeLibraryArtifacts {...{data,run,refresh,root,running,onJob}} locked={disabled}/>:
      <Signatures {...{data,root,running,run,refresh,onSelect}} locked={disabled}/>)}
  </section>;
}
