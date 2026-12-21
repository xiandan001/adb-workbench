import { useLayoutEffect, useRef } from 'react';
import { FileKey2, LockKeyhole, RefreshCw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import ChoiceMenu from './ChoiceMenu.jsx';

export default function IdeExternalSigning({external,setExternal,storeInput,keyInput,locked,apply,plan=false}){
  useLocale();
  const distinct=!!external.distinct;
  const remembered=external.remembered&&external.remember&&!external.editingPassword;
  const change=patch=>setExternal({...external,...patch});
  const panel=useRef(null);
  useLayoutEffect(()=>{
    if(plan&&!remembered&&(!external.restored||external.editingPassword))
      panel.current?.scrollIntoView({block:'nearest',behavior:'instant'});
  },[plan,remembered,external.restored,external.editingPassword,distinct]);
  return <div ref={panel} className="ide-box ide-external-key" data-restored={external.restored||undefined}>
    <div className="ide-section-head">
      <strong className="ide-label"><FileKey2/>{external.name}</strong>
      <button disabled={locked} onClick={()=>apply('keyFile')}><RefreshCw/>{tr('重新选择')}</button>
    </div>
    {remembered?<div className="ide-section-head ide-password-saved">
      <span><LockKeyhole/>{tr('已在本机加密保存')} · {external.alias}</span>
      <button disabled={locked} onClick={()=>change({editingPassword:true})}>{tr('更改密码')}</button>
    </div>:<>
    {external.passwordUnavailable&&<small role="alert">{tr('无法解密已保存的密码，请重新输入。')}</small>}
    <div className="ide-selects">
      <label>{tr('密钥库密码')}
        <input className="wb-field" type="password" disabled={locked} autoFocus={!external.restored} autoComplete="new-password" maxLength={1024} ref={storeInput}
          onChange={()=>{if(external.aliases.length&&!external.restored)setExternal({...external,aliases:[],alias:''});}}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&!e.repeat){e.preventDefault();apply('keyAliases');}}}/>
      </label>
      {external.aliases.length?<label>{tr('密钥别名')}
        <ChoiceMenu compact={false} aria-label={tr('密钥别名')} value={external.alias} disabled={locked}
          onChange={e=>setExternal({...external,alias:e.target.value})}>
          {!external.alias&&<option value="" disabled>{tr('选择密钥别名')}</option>}
          {external.aliases.map(name=><option key={name} value={name}>{name}</option>)}
        </ChoiceMenu>
      </label>:<button className="ide-read-keys" disabled={locked} onClick={()=>apply('keyAliases')}>{tr('读取别名')}</button>}
    </div>
    <div className="ide-section-head">
      <label className="ide-separate-pass">
        <input type="checkbox" disabled={locked} checked={distinct} onChange={e=>change({distinct:e.target.checked})}/>
        {tr('密钥密码不同')}
      </label>
      {!plan&&<small>{tr('本次使用外部签名，不保存密码。')}</small>}
    </div>
    {distinct&&<label>{tr('密钥密码')}
      <input className="wb-field" ref={keyInput} type="password" autoComplete="new-password" disabled={locked} maxLength={1024}/>
    </label>}
    </>}
    {plan&&<div className="ide-section-head ide-remember">
      <label className="ide-separate-pass">
        <input type="checkbox" disabled={locked} checked={!!external.remember} onChange={event=>{
          const remember=event.target.checked;
          change({remember,...(remember&&external.remembered?{distinct:external.savedDistinct,
            alias:external.savedAlias,editingPassword:false}:{})});
        }}/>
        {tr('本机加密记住密码')}
      </label>
      {external.remembered&&external.remember&&external.editingPassword?
        <button disabled={locked} onClick={()=>change({editingPassword:false,alias:external.savedAlias,distinct:external.savedDistinct})}>
          {tr('取消更改')}</button>:
        !remembered&&<small>{external.remember?tr('保存方案后生效，仅当前系统用户可用。'):
          external.remembered||external.passwordUnavailable?tr('更新方案后将移除已保存的密码。'):tr('本次使用外部签名，不保存密码。')}</small>}
    </div>}
  </div>;
}
