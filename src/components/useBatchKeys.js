import { createRef, useEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n.js';

const invoke=request=>window.electronAPI.deskIde(request);
const discard=token=>{void invoke({action:'releaseKey',token}).catch(()=>{});};

export function useBatchKeys(errorMessage){
  const handles=useRef(new Set());
  const [files,setFiles]=useState([]);
  const live=useRef(false);
  useEffect(()=>{
    live.current=true;
    const tokens=handles.current;
    return ()=>{live.current=false;tokens.forEach(discard);tokens.clear();};
  },[]);
  const update=file=>setFiles(old=>old.map(row=>row.token===file.token?file:row));
  const restore=rows=>{
    if(!live.current){rows.forEach(row=>discard(row.token));return;}
    handles.current.forEach(discard);handles.current.clear();
    setFiles(rows.map(row=>{
      handles.current.add(row.token);
      return {...row,remember:!!row.remembered,savedAlias:row.alias,savedDistinct:row.distinct,
        aliases:[row.alias],restored:true,storeInput:createRef(),keyInput:createRef()};
    }));
  };
  const prune=overrides=>{
    const used=new Set([...overrides.values()].map(row=>row.token));
    for(const token of handles.current)if(!used.has(token)){discard(token);handles.current.delete(token);}
    setFiles(old=>old.filter(row=>used.has(row.token)));
  };
  const choose=async()=>{
    const result=await invoke({action:'keyFile'});
    if(!result.ok)throw Error(errorMessage(result.code));
    if(result.cancelled)return;
    const {keystore}=result;
    if(!live.current){discard(keystore.token);return;}
    handles.current.add(keystore.token);
    const file={...keystore,aliases:[],alias:'',storeInput:createRef(),keyInput:createRef()};
    setFiles(old=>[...old,file]);
    return file;
  };
  async function inspect(file){
    const storePassword=file.storeInput.current?.value;
    if(!storePassword)throw Error(tr('请填写密钥库密码。'));
    const response=await invoke({action:'keyAliases',token:file.token,storePassword});
    if(!response.ok)throw Error(errorMessage(response.code));
    const {aliases}=response;
    const alias=aliases.includes(file.alias)?file.alias:aliases.length===1?aliases[0]:'';
    update({...file,aliases,alias});
    return alias;
  }
  async function credentials(forPlan=false){
    const values=new Map();
    for(const file of files){
      try{
        const saved=file.remembered&&file.remember&&!file.editingPassword;
        const remember=forPlan&&!!file.remember;
        const metadata=forPlan?{remember,distinct:!!file.distinct}:{};
        if(saved){
          values.set(file.token,{token:file.token,alias:file.alias,useRemembered:true,...metadata});
          continue;
        }
        const storePassword=file.storeInput.current?.value;
        const keyPassword=file.keyInput.current?.value;
        const needPasswords=remember||!forPlan;
        if(needPasswords&&!storePassword)throw Error(tr('请填写密钥库密码。'));
        if(needPasswords&&file.distinct&&!keyPassword)throw Error(tr('请填写密钥密码。'));
        const alias=file.aliases.length&&(!needPasswords||!file.restored)?file.alias:await inspect(file);
        if(!alias)throw Error(tr('选择密钥别名'));
        values.set(file.token,{token:file.token,alias,...metadata,...(needPasswords?{storePassword,keyPassword}:{})});
      }catch(error){
        file.storeInput.current?.scrollIntoView({block:'center'});
        throw Error(file.name+' · '+error.message);
      }
    }
    return values;
  }
  function saved(){
    setFiles(rows=>rows.map(row=>({...row,remembered:!!row.remember,editingPassword:false,passwordUnavailable:false,
      savedAlias:row.alias,savedDistinct:row.distinct})));
  }
  return {files,choose,prune,update,credentials,inspect,restore,saved};
}
