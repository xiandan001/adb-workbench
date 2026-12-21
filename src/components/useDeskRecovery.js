import {useEffect,useRef} from 'react';
import {checkpoint} from '../shared/deskRecovery.js';
import {tr} from '../shared/i18n.js';

export default function useDeskRecovery({currentTheme,scrcpySettings,density,activeTab,deviceQuery,commands,showToast}){
  const previous=useRef(null);
  useEffect(()=>{
    const old=previous.current;
    const current={currentTheme,scrcpySettings,density};
    if(old&&JSON.stringify(old)!==JSON.stringify(current)){
      checkpoint('appearance',tr('外观与投屏')+' · '+old.currentTheme,old);
    }
    previous.current=current;
  },[currentTheme,scrcpySettings,density]);
  const last=useRef(null);
  useEffect(()=>{
    const old=last.current;
    if(old&&old.activeTab!==activeTab&&old.activeTab!=='home')checkpoint('page',old.title,old,old.activeTab);
    last.current={activeTab,deviceQuery:activeTab==='devices'?deviceQuery:'',
      title:commands.find(item=>item.action==='tab:'+activeTab)?.title||activeTab};
  },[activeTab,deviceQuery,commands]);
  useEffect(()=>{
    const failed=()=>showToast(tr('无法保存恢复记录，请检查可用空间。'));
    window.addEventListener('desk:recovery-error',failed);
    return ()=>window.removeEventListener('desk:recovery-error',failed);
  },[showToast]);
}
