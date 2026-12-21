import ChoiceMenu from '../ChoiceMenu.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Files, PackageOpen } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { studioError, targetKey } from '../../shared/deviceStudio.js';
import { connectionTarget } from '../../shared/deviceDiscovery.js';

const isPackage=file=>/\.(?:apk|hap|hsp)$/i.test(file.name);
const harmonyFile=file=>/\.(?:hap|hsp)$/i.test(file.name);
const size=bytes=>bytes>=1048576?(bytes/1048576).toFixed(2)+' MiB':bytes>=1024?(bytes/1024).toFixed(1)+' KiB':bytes+' B';
const delta=n=>(n>=0?'+':'−')+size(Math.abs(n));
const colors=['#4b97cf','#15af87','#9575d1','#eca444','#7d8b9a'];
function FilesPanel({list,group,query,setGroup,setQuery,setPage,before}) {
  const labels={added:tr('新增'),changed:tr('变化'),removed:tr('移除')};
  return <section className="ds-panel ds-stack">
    <div className="ds-row">
      <h3>{before?tr('文件变化'):tr('文件明细')} · {list.count}</h3>
      <input className="wb-field" aria-label={tr('搜索文件')} type="text" placeholder={tr('搜索文件')} value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
      <ChoiceMenu compact={false} aria-label={tr('文件类型')} value={group} onChange={e=>{setGroup(e.target.value);setPage(0);}}>
        <option value="">{tr('全部')}</option>
        {['dex','lib','res','assets','other'].map(id=><option key={id} value={id}>{id}</option>)}
      </ChoiceMenu>
    </div>
    <table className="ds-table"><thead><tr><th className="w-3/5">{tr('路径')}</th><th>{tr('压缩后')}</th><th>{before?tr('增减'):tr('原始大小')}</th></tr></thead>
      <tbody>{list.list.map(file=><tr key={file.name}><td>{before&&<span className="ds-accent">{labels[file.change]} · </span>}{file.name}</td>
        <td>{file.change==='removed'?'—':size(file.packed)}</td><td>{before?delta(file.delta):size(file.size)}</td></tr>)}</tbody>
    </table>
    {list.count>50&&<div className="ds-row self-end">
      <button className="wb-icon-btn wb-compact" disabled={!list.start} onClick={()=>setPage(list.start-50)} aria-label={tr('上一页')}><ArrowLeft size={15}/></button>
      <span>{Math.floor(list.start/50)+1} / {Math.ceil(list.count/50)}</span>
      <button className="wb-icon-btn wb-compact" disabled={list.start+50>=list.count} onClick={()=>setPage(list.start+50)} aria-label={tr('下一页')}><ArrowRight size={15}/></button>
    </div>}
  </section>;
}
function Integrity({value}) {
  const status=value.integrity.status;
  const labels={
    verified:tr('签名及 APK 内容校验通过'),unsigned:tr('未检测到 APK 签名'),v1:tr('仅检测到 v1 文件，未验证完整性'),
    format:tr('签名块格式无效'),unsupported:tr('签名算法暂不支持，未验证完整性'),
    stripped:tr('声明的签名方案缺失'),digest:tr('安装包内容与签名摘要不一致'),
    signature:tr('签名校验失败'),certificate:tr('证书与签名公钥不一致'),
  };
  return <span className={status==='verified'?'ds-good':['v1','unsupported'].includes(status)?'ds-muted':'ds-bad'}>
    {labels[status]} {value.integrity.hashes?.join(' / ')}
  </span>;
}

function DebugAccess({file,current,row,busy,run}){
  const [result,setResult]=useState(null);
  const inspect=()=>run(async()=>{
    setResult(null);
    const data=await window.electronAPI.studioDebug(file,{binding:connectionTarget(row),application:current.packageName});
    if(!data.cancelled)setResult(data);
  });
  const reasons={NOT_INSTALLED:tr('未找到对应的已安装基础包。'),NOT_DEBUGGABLE:tr('应用不可调试或设备未授予 run-as 权限。'),
    MISMATCH:tr('设备上的 APK 与所选文件不一致，未读取调试数据。')};
  return <section className="ds-panel ds-stack">
    <div className="ds-row ds-between">
      <h3>{tr('调试数据')}</h3>
      <button type="button" className="wb-btn" disabled={busy} onClick={inspect}>{tr('授权本次调试检查')}</button>
    </div>
    {result?.ok?<><div className="ds-row"><span>{'PID'} · {result.pids.join(', ')||'—'}</span>
      <span>{'PSS'} · {result.pss?size(result.pss*1024):'—'}</span></div>
      <div className="ds-metrics">{Object.entries(result.usage).map(([key,amount])=><div className="ds-card" key={key}>
        <p className="ds-muted">{key}</p><strong>{amount===null?'—':size(amount*1024)}</strong></div>)}</div></>:
      result?<p className="ds-alert">{reasons[result.code]||studioError(result.code)}</p>:
        <p className="ds-muted">{tr('仅核对已安装 APK、进程、内存和沙箱目录用量，不读取文件内容或修改应用。')}</p>}
  </section>;
}

function Metadata({current,before}) {
  const fields=[
    [tr('包名'),'packageName'],[tr('版本名称'),'versionName'],[tr('版本号'),'versionCode'],
    ['minSdk','min'],['targetSdk','target'],['ABI','abis'],['debuggable','debuggable'],
    ['allowBackup','backup'],['usesCleartextTraffic','cleartext'],
  ];
  const sign=data=>data.signatures.map(cert=>cert.scheme+' · '+cert.hash).concat(data.v1?['v1 · META-INF']:[]);
  const show=(data,key)=>key==='abis'?data[key].join(', '):data[key];
  const permissions=[...new Set([...current.permissions,...(before?.permissions||[])])];
  const groups=Object.entries(current.groups);
  return <>
    <section className="ds-stack ds-panel">
      <div className="ds-row ds-between"><h3><button type="button" className="hover:underline" title={tr('查看详情')}
        onClick={()=>window.dispatchEvent(new CustomEvent('workbench:link',{detail:{
          title:current.packageName,group:tr('安装包'),description:size(current.size),destination:{kind:'apk'},
          fields:[...fields.map(([label,key])=>[label,String(show(current,key)??'—')]),
            [tr('证书指纹'),sign(current).join('\n')],[tr('声明权限'),current.permissions.join('\n')]]
        }}))}>{current.packageName}</button></h3>
        <strong className="ds-accent">{size(current.size)} {before&&' · '+delta(current.size-before.size)}</strong>
      </div>
      <div className="flex h-2 rounded-full overflow-hidden">{groups.map(([key,total],i)=>
        <span key={key} style={{background:colors[i],width:(100*total/current.size)+'%'}}/>)}</div>
      <div className="ds-row ds-between">{groups.map(([key,total],i)=><span key={key} className="ds-muted">
        <span style={{color:colors[i]}}>● </span>{key} · {size(total)} {before&&' ('+delta(total-before.groups[key])+')'}</span>)}</div>
      <dl className="ds-kv">{fields.map(([label,key])=>{
        const value=show(current,key),old=before&&show(before,key);
        return <div key={key} className="contents"><dt>{label}</dt><dd>{before&&old!==value&&<span className="ds-muted">{old||'—'} → </span>}{value||'—'}</dd></div>;
      })}</dl>
      {before&&before.packageName!==current.packageName&&<p className="ds-alert">{tr('包名不同，仅对比文件内容。')}</p>}
      {before&&before.signatures.length>0&&current.signatures.length>0&&before.signatures[0].hash!==current.signatures[0].hash&&
        <p className="ds-alert">{tr('首个签名证书指纹不同，请检查安装来源。')}</p>}
      <div className="ds-row">{before&&<><Integrity value={before}/><ArrowRight size={14}/></>}<Integrity value={current}/></div>
      <details><summary>{tr('证书指纹')} · {'SHA-256'}</summary>
        {[before,current].filter(Boolean).map((data,i)=><div key={i} className="ds-card mt-2">
          {sign(data).length?sign(data).map((text,n)=><p key={n}><code>{text}</code></p>):tr('未识别')}</div>)}
        <p className="ds-muted mt-2">{tr('核验 v2/v3 签名、证书公钥及安装包分块摘要。完整性通过不代表发布者可信。')}</p></details>
      <details><summary>{tr('声明权限')} · {current.permissions.length}</summary>
        <div className="ds-list max-h-52 overflow-auto">{permissions.map(label=><div key={label}>
          {before&&(!current.permissions.includes(label)?'− ':!before.permissions.includes(label)?'+ ':'')}{label}</div>)}</div></details>
      <details><summary>{tr('组件')} · {current.components.length}</summary>
        <div className="ds-list max-h-52 overflow-auto">{current.components.map((item,i)=><div key={i}>
          <span className="ds-muted">{item.kind} · </span>{item.name} {item.exported==='true'&&<b className="ds-accent">{tr('已导出')}</b>}
          {item.permission&&' · '+item.permission}</div>)}</div></details>
      <details><summary>{'AndroidManifest.xml'}</summary><pre className="max-h-60 overflow-auto text-xs mt-2">{current.xml}</pre></details>
    </section>
  </>;
}

function Report({file,base,row,busy,run,readOnly,live}){
  const worker=useRef(null);
  const [progress,setProgress]=useState(null);
  const [report,setReport]=useState(null), [list,setList]=useState(null);
  const [query,setQuery]=useState(''),[group,setGroup]=useState(''),[page,setPage]=useState(0);
  useEffect(()=>{
    const instance=new Worker(new URL('./apk.worker.js',import.meta.url),{type:'module'});
    worker.current=instance;
    instance.onmessage=e=>{
      if(e.data.type==='progress')setProgress(e.data);
      else if(e.data.type==='entries')setList(e.data);
      else setReport(e.data);
    };
    instance.onerror=()=>setReport({failed:true});
    instance.postMessage({type:'scan',file,base});
    return ()=>instance.terminate();
  },[file,base]);
  useEffect(()=>{
    if(!report?.current)return;
    const timer=setTimeout(()=>worker.current.postMessage({type:'query',query,group,start:page}),80);
    return ()=>clearTimeout(timer);
  },[report,query,group,page]);
  if(!report)return <span className="ds-muted" role="status">{tr('正在本机分析 APK…')}
    {progress&&<span> {progress.file} · {Math.round(progress.index*100/progress.count)}%</span>}</span>;
  if(report.failed)return <p className="ds-alert">{tr('无法解析 APK。请确认文件完整，且为标准 APK 格式。')}</p>;
  return <><Metadata {...report}/>
    {!readOnly&&live&&row.transport==='adb'&&report.current.integrity.status==='verified'&&
      <DebugAccess key={targetKey(row)} {...{file,current:report.current,row,busy,run}}/>}
    {list&&<FilesPanel {...{list,query,setQuery,group,setGroup,setPage,before:report.before}}/>}</>;
}

export default function ApkAnalyzer({files=[],row,live,run,apply,busy,readOnly}){
  useLocale();
  const [items,setItems]=useState(()=>files.filter(isPackage));
  const [selected,setSelected]=useState(0),[base,setBase]=useState(-1);
  const [nonce,setNonce]=useState(0),[result,setResult]=useState(null);
  const harmony=items[selected]&&harmonyFile(items[selected]);
  const compatible=file=>live&&harmonyFile(file)===(row.transport==='hdc');
  const enabled=items.length>0&&compatible(items[selected])&&!busy&&(!readOnly||nonce>0);
  const take=batch=>{
    const next=Array.from(batch).filter(isPackage);
    if(!next.length||busy)return;
    setItems(next);setSelected(0);setBase(-1);setNonce(n=>n+1);setResult(null);
  };
  const install=all=>run(async()=>{
    if(!enabled||all&&!items.every(compatible))return;
    setResult(null);
    const files=all?items:[items[selected]];
    const response=await apply([row],{type:'install',files});
    if(response)setResult({...response.results[0],files});
  });
  const options=items.map((file,i)=><option key={i} value={i}>{file.name}</option>);
  return <div className="ds-stack">
    <section className={'ds-panel ds-row '+(items.length?'ds-between':'justify-center min-h-44')} onDragOver={e=>e.preventDefault()}
      onDrop={e=>{e.preventDefault();e.stopPropagation();take(e.dataTransfer.files);}}>
      <label className="ds-file wb-btn"><Files size={14}/>{tr('选择或拖入 APK / HAP / HSP')}<input type="file" accept=".apk,.hap,.hsp" multiple disabled={busy} className="sr-only"
        onChange={e=>{take(e.target.files);e.target.value='';}}/></label>
      {!items.length?<p className="ds-muted">{tr('仅在本机解析。选择多个文件可对比版本或批量安装。')}</p>:
        readOnly&&!nonce?<p className="ds-muted">{tr('压缩包内的 APK 仅供分析，不会安装。')}</p>:<div className="ds-row">
          <button className="wb-btn" disabled={!enabled} onClick={()=>install(false)}><PackageOpen size={15}/>{harmony?tr('安装应用'):tr('安装 APK')}</button>
          {items.length>1&&<button className="wb-btn wb-primary" disabled={!enabled||!items.every(compatible)} onClick={()=>install(true)}>{tr('全部安装')} · {items.length}</button>}
        </div>}
    </section>
    {!!items.length&&<>
      {result&&<div className="ds-card">{result.id} · {result.ok?tr('已执行'):studioError(result.code)}
        {result.files.map((file,i)=><p className={result.applied?.includes(i)?'ds-good':'ds-bad'} key={i}>
          {file.name} · {result.applied?.includes(i)?tr('已安装'):tr('未验证')}</p>)}</div>}
      <div className="ds-grid">
        <ChoiceMenu compact={false} value={selected} aria-label={tr('待分析的 APK')} disabled={busy} onChange={e=>{
          const next=Number(e.target.value);setSelected(next);if(next===base)setBase(-1);setResult(null);
        }}>{options}</ChoiceMenu>
        {!harmony&&items.filter(item=>!harmonyFile(item)).length>1&&<ChoiceMenu compact={false} aria-label={tr('基准 APK')} disabled={busy} value={base} onChange={e=>setBase(Number(e.target.value))}>
          <option value={-1}>{tr('选择对比版本')}</option>{options.filter((_,i)=>i!==selected&&!harmonyFile(items[i]))}
        </ChoiceMenu>}
      </div>
      {harmony?<p className="ds-muted">{tr('鸿蒙安装包，请选择在线鸿蒙设备，核对目标后安装。')}</p>:
        <Report file={items[selected]} base={items[base]} {...{row,live,busy,run}} readOnly={readOnly&&!nonce}
          key={[nonce,selected,base].join(':')}/>}
    </>}
  </div>;
}
