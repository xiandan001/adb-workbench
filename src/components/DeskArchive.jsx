import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Archive, FileImage, Package, Search, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

const size=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';

function ArchivePreview({entry,theme,onClose}){
  useLocale();
  const dialog=useRef(null),worker=useRef(null),timer=useRef(null),open=useRef(null);
  const [page,setPage]=useState(null);
  const [query,setQuery]=useState('');
  const [error,setError]=useState('');
  const [pending,setPending]=useState(null);
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    const instance=new Worker(new URL('./deskArchive.worker.js',import.meta.url),{type:'module'});
    worker.current=instance;
    instance.onmessage=({data})=>{
      if(data.error){setError(data.error);setPending(null);return;}
      if(data.payload){
        window.dispatchEvent(new CustomEvent('workbench:device-studio',{detail:{
          file:data.payload,deviceId:entry.deviceId,section:data.category,readOnly:true,
        }}));
        onClose(null);
      } else setPage(data);
    };
    instance.onerror=()=>{setError('directory');setPending(null);};
    let active=true;
    const native=/\.(?:tar|tgz|tar\.gz|tar\.xz|tar\.bz2|7z|rar)$/i.test(entry.file.name);
    open.current=async id=>{
      if(!native)return instance.postMessage(id===undefined?{file:entry.file}:{id});
      try{
        const result=await window.electronAPI.studioArchive(entry.file,id);
        if(!active)return;
        if(!result.ok)throw Error();
        instance.postMessage(result,result.bytes?[result.bytes.buffer]:[]);
      }catch{if(active){setError(id===undefined?'directory':'entry');setPending(null);}}
    };
    timer.current=setTimeout(()=>open.current(),0);
    return ()=>{active=false;clearTimeout(timer.current);node.close();instance.terminate();};
  },[entry,onClose]);
  const navigate=(query,start,delay=0)=>{
    clearTimeout(timer.current);
    timer.current=setTimeout(()=>worker.current.postMessage({query,start}),delay);
  };
  const action=category=>{
    if(category==='apk')return tr('APK 分析');
    if(category==='vision')return tr('视觉检查');
    if(category==='blocked')return tr('已阻止预览');
    if(category==='unsupported')return tr('加密或不支持');
    return '';
  };
  return createPortal(<dialog ref={dialog} aria-label={tr('压缩包预览')} onCancel={()=>onClose(null)}
    className={'m-auto w-[min(840px,94vw)] max-h-[85vh] rounded-2xl border p-0 shadow-xl backdrop:bg-black/40 '+theme.card+' '+theme.text}>
    <section className="flex max-h-[85vh] flex-col text-sm">
      <header className="flex items-center gap-3 px-5 pt-5">
        <Archive size={19} className="shrink-0 text-emerald-500"/>
        <h2 className="min-w-0 flex-1 truncate font-semibold" title={entry.file.name}>{entry.file.name}</h2>
        <span className={'text-xs '+theme.textMuted}>{size(entry.file.size)}</span>
        <button className="wb-icon-btn wb-ghost" aria-label={tr('关闭')} onClick={()=>onClose(null)}><X size={16}/></button>
      </header>
      <p className={'px-5 py-3 text-xs '+theme.textMuted}>{tr('仅在本机读取目录，选择图片或 APK 后在内存中打开，不会解压到磁盘。')}</p>
      {!page&&!error&&<p className="p-5" role="status">{tr('读取中…')}</p>}
      {error&&<p className="px-5 pb-4 text-amber-600" role="alert">{error==='directory'?
        tr('无法读取目录，请检查压缩包是否完整及系统解码支持。暂不支持分卷、加密和 ZIP64。'):tr('无法安全打开此条目，请检查格式、大小和校验信息。')}</p>}
      {page&&<>
        <div className="flex items-center gap-2 px-5 pb-3">
          <Search size={15} className={theme.textMuted}/>
          <input type="search" className={'min-w-0 flex-1 rounded-lg border px-3 py-2 '+theme.input} maxLength={128}
            placeholder={tr('搜索文件')} aria-label={tr('搜索文件')} value={query} disabled={pending!==null}
            onChange={e=>{setQuery(e.target.value);navigate(e.target.value,0,100);}}/>
          <span className={'text-xs '+theme.textMuted}>{page.matched} / {page.total}</span>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4" key={page.start}>
          {page.items.map(item=>{
            const available=['apk','vision'].includes(item.category);
            return <button key={item.id} type="button" disabled={!available||pending!==null}
              className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left enabled:hover:bg-emerald-500/10 disabled:cursor-default"
              onClick={()=>{setError('');setPending(item.id);void open.current(item.id);}}>
              {item.category==='vision'?<FileImage className="shrink-0 text-emerald-500" size={16}/>:<Package size={16} className={'shrink-0 '+theme.textMuted}/>}
              <bdi className="min-w-0 flex-1 break-all text-xs">{item.name}</bdi>
              <span className={'text-xs '+theme.textMuted}>{item.size===undefined?'—':size(item.size)}</span>
              <span className={'w-28 text-right text-xs '+(available?'text-emerald-500':theme.textMuted)}>
                {pending===item.id?tr('读取中…'):action(item.category)}
              </span>
            </button>;
          })}
        </div>
        <footer className={'wb-actions justify-between px-5 py-4 text-xs '+theme.textMuted}>
          <span>{tr('图片限 12 MiB，APK 限 96 MiB。高压缩比或可疑路径不予预览。')}</span>
          {page.matched>50&&<div className="flex shrink-0 items-center gap-3">
            <button className="wb-icon-btn wb-compact" aria-label={tr('上一页')} disabled={!page.start||pending!==null} onClick={()=>navigate(query,page.start-50)}><ArrowLeft size={16}/></button>
            <span>{page.start/50+1} / {Math.ceil(page.matched/50)}</span>
            <button className="wb-icon-btn wb-compact" aria-label={tr('下一页')} disabled={page.start+50>=page.matched||pending!==null} onClick={()=>navigate(query,page.start+50)}><ArrowRight size={16}/></button>
          </div>}
        </footer>
      </>}
    </section>
  </dialog>,document.body);
}

export default function DeskArchive({theme}){
  const [entry,setEntry]=useState(null);
  useEffect(()=>{
    const receive=({detail})=>{
      if(detail?.file instanceof File&&/\.(?:zip|tar|tgz|gz|tar\.xz|tar\.bz2|7z|rar)$/i.test(detail.file.name))
        setEntry({file:detail.file,deviceId:detail.deviceId,nonce:crypto.randomUUID()});
    };
    window.addEventListener('workbench:archive',receive);
    return ()=>window.removeEventListener('workbench:archive',receive);
  },[]);
  return entry?<ArchivePreview key={entry.nonce} entry={entry} theme={theme} onClose={setEntry}/>:null;
}
