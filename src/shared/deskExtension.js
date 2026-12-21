import metadata from '../../package.json' with {type:'json'};
import { extensionChange, validateManifest } from './deskExtensionManifest.js';
export const hostVersion=metadata.version;
export const extensionKey='workbench.signed-extensions.v1';
export const maxExtensionBytes=65536;

function decode(value,size){
  if(typeof value!=='string'||!/^[a-z0-9+/]+=*$/i.test(value))throw Error('signature');
  const raw=Uint8Array.from(atob(value),c=>c.charCodeAt(0));
  if(raw.length!==size)throw Error('signature');
  return raw;
}

export async function inspectExtension(source){
  if(typeof source!=='string'||source.length>maxExtensionBytes||new TextEncoder().encode(source).length>maxExtensionBytes)throw Error('size');
  const envelope=JSON.parse(source);
  if(envelope?.api&&Array.isArray(envelope.actions)&&!envelope.signature)throw Error('unsigned');
  if(!envelope||typeof envelope!=='object'||Array.isArray(envelope))throw Error('invalid');
  if(Object.keys(envelope).length!==3)throw Error('signature');
  const {payload,signature,publicKey}=envelope;
  if(typeof payload!=='string')throw Error('invalid');
  const raw=decode(publicKey,32);
  const key=await crypto.subtle.importKey('raw',raw,{name:'Ed25519'},false,['verify']);
  if(!await crypto.subtle.verify('Ed25519',key,decode(signature,64),new TextEncoder().encode(payload)))throw Error('signature');
  const id=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),n=>n.toString(16).padStart(2,'0')).join('');
  return {id,...validateManifest(JSON.parse(payload),hostVersion)};
}

export async function readExtensions(storage=localStorage){
  const raw=JSON.parse(storage.getItem(extensionKey)||'[]');
  if(!Array.isArray(raw)||raw.length>32)throw Error('invalid');
  const used=new Set();
  return Promise.all(raw.map(async(entry,index)=>{
    try{
      const candidate=await inspectExtension(entry.source);
      if(used.has(candidate.pluginId))throw Error('duplicate');
      used.add(candidate.pluginId);
      return {...candidate,source:entry.source,enabled:entry.enabled===true};
    } catch {
      // Preserve an incompatible package for explicit removal. It cannot run.
      return {pluginId:'blocked:'+index,source:entry?.source,enabled:false,blocked:true,actions:[]};
    }
  }));
}

export async function modifyExtension(change,storage=localStorage){
  const snapshot=storage.getItem(extensionKey);
  const rows=await readExtensions(storage);
  let items;
  if(change.type==='install'){
    const candidate=await inspectExtension(change.source);
    const {old}=extensionChange(rows,candidate);
    if((old?.source||'')!==(change.previous||''))throw Error('changed');
    items=[{...candidate,enabled:old?.enabled??true,source:change.source},...rows.filter(row=>row!==old)];
  }else{
    const target=rows.find(row=>row.pluginId===change.pluginId&&row.source===change.source);
    if(!target)throw Error('changed');
    if(change.type==='remove')items=rows.filter(row=>row!==target);
    else if(change.type==='toggle'&&!target.blocked&&typeof change.enabled==='boolean')
      items=rows.map(row=>row===target?{...row,enabled:change.enabled}:row);
    else throw Error('invalid');
  }
  if(storage.getItem(extensionKey)!==snapshot)throw Error('changed');
  storage.setItem(extensionKey,JSON.stringify(items.map(({source,enabled})=>({source,enabled}))));
  return items;
}

export async function allowedAction(row,index,storage=localStorage){
  const latest=(await readExtensions(storage)).find(item=>item.pluginId===row.pluginId);
  if(!latest?.enabled||latest.source!==row.source||!Number.isSafeInteger(index)||!latest.actions[index])throw Error('changed');
  return latest.actions[index];
}
