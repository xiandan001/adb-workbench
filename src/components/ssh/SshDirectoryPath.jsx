import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, ChevronRight, CornerDownLeft, Star, X } from 'lucide-react';
import { remoteParent } from '../../shared/sshWorkspace.js';
import { tr, useLocale } from '../../shared/i18n.js';
import { pathSegments } from '../../shared/sshDirectoryView.js';
import { favoriteKey, readFavorites, changeFavorite } from '../../shared/sshDirectoryFavorites.js';
import SshFileContextMenu from './SshFileContextMenu.jsx';

const STARS_CHANGED='workbench:ssh-stars-changed';

export default function SshDirectoryPath({ identity, root, active, connected, recent, onNavigate, theme, showToast }) {
  useLocale();
  // Only explicit stars on a saved profile survive restart. Visits and
  // unsaved hosts never write a remote path to local storage.
  const [storageKey,setStorageKey]=useState(identity?undefined:null);
  const [favorites,setFavorites]=useState([]);
  useEffect(()=>{
    if (!identity) return;
    let key,disposed=false;
    const sync=event=>{
      if (!key || disposed || (event && (event.type==='storage'? event.key : event.detail)!==key)) return;
      try {setFavorites(readFavorites(key));}
      catch {setStorageKey(null);}
    };
    favoriteKey(identity).then(value=>{
      if(disposed) return;
      key=value; setStorageKey(key); sync();
      window.addEventListener(STARS_CHANGED,sync); window.addEventListener('storage',sync);
    },()=>{if(!disposed)setStorageKey(null);});
    return ()=>{
      disposed=true;
      window.removeEventListener(STARS_CHANGED,sync); window.removeEventListener('storage',sync);
    };
  },[identity]);
  const [location,setLocation]=useState(null);
  const [input,setInput]=useState(null);
  if (!active && (location || input!==null)) { setLocation(null); setInput(null); }
  const crumbs=useRef(null);
  const starred=favorites.includes(root);
  const button='inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-slate-400/15 disabled:opacity-35';
  const toggle=()=>{
    if (storageKey===undefined) return;
    if (storageKey) {
      try {
        changeFavorite(storageKey,root,starred,favorites);
        window.dispatchEvent(new CustomEvent(STARS_CHANGED,{detail:storageKey}));
        return;
      } catch { setStorageKey(null); }
    }
    showToast?.(tr('收藏仅在本次会话中有效'));
    setFavorites(changeFavorite(null,root,starred,favorites));
  };
  useLayoutEffect(()=>{
    if (crumbs.current) crumbs.current.scrollLeft=crumbs.current.scrollWidth;
  },[root,input,active]);
  if (input!==null) return <form onSubmit={event=>{event.preventDefault();onNavigate(input);setInput(null);}}
    className="flex h-8 min-w-0 items-center gap-1 px-2">
    <input aria-label={tr('SSH 远端路径')} placeholder={tr('远端目录')} value={input} autoFocus onFocus={event=>event.target.select()}
      onChange={event=>setInput(event.target.value)} onKeyDown={event=>{if (event.key==='Escape') { event.preventDefault();setInput(null); }}}
      className={`h-7 min-w-0 flex-1 rounded border px-2 text-xs ${theme.input}`} />
    <button aria-label={tr('打开')} disabled={!connected} className={button}><CornerDownLeft size={14}/></button>
    <button type="button" aria-label={tr('取消')} className={button} onClick={()=>setInput(null)}><X size={14}/></button>
  </form>;
  const starLabel=starred?tr('取消收藏目录'):tr('收藏当前目录');
  const places=tr('常用与最近目录');
  const items=[...favorites.map(path=>({id:path,label:'★  '+path,disabled:!connected})),
    ...recent.filter(path=>!favorites.includes(path)).map((path,i)=>({id:path,label:path,separator:!i && favorites.length>0,disabled:!connected}))];
  return <div className="flex h-9 min-w-0 shrink-0 items-center px-2">
    <button type="button" aria-label={tr('SSH 上级目录')} title={tr('上级目录')} disabled={!connected || !root || root==='/'}
      className={`${button} ${theme.textMuted}`} onClick={()=>onNavigate(remoteParent(root))}><ArrowUp size={14}/></button>
    <div ref={crumbs} className="flex min-w-0 flex-1 items-center overflow-x-auto text-xs [scrollbar-width:none]">
      {pathSegments(root).map(({name,path},i)=><div key={path} className="flex shrink-0 items-center">
        {i>0 && <ChevronRight size={11} className={theme.textMuted}/>}
        <button type="button" className={`max-w-32 truncate rounded px-1 py-1 hover:bg-slate-400/15 ${path===root?'font-semibold':theme.textMuted}`}
          disabled={!connected} aria-label={path===root || !root?tr('编辑远端路径'):undefined}
          title={path===root || !root?tr('编辑远端路径'):path} onClick={()=>path===root || !root?setInput(root):onNavigate(path)}>{name}</button>
      </div>)}
    </div>
    <button type="button" className={button} aria-pressed={starred} aria-label={starLabel} title={starLabel} disabled={!root || !connected || storageKey===undefined} onClick={toggle}>
      <Star size={13} className={starred?'fill-amber-400 text-amber-500':theme.textMuted}/>
    </button>
    <button type="button" className={button} disabled={!connected || !items.length} aria-label={places} title={places} aria-haspopup="menu" aria-expanded={Boolean(location)}
      onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();setLocation({x:rect.left,y:rect.bottom+3});}}><ChevronDown size={14}/></button>
    {active && location && <SshFileContextMenu {...location} label={places} items={items} theme={theme} onAction={onNavigate} onClose={()=>setLocation(null)}/>}
  </div>;
}
