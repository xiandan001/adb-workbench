// Local snapshots are not executable operations. Only identifiers and ordering
// metadata remain outside encrypted payloads. IndexedDB stores a non-exportable key.
const encoder=new TextEncoder();
const allowed=new Set(['ssh','script','appearance','page','layout','workset']);
export const secretsOption='workbench.recover-files';
export const changed='workbench:recovery-changed';
export const optIn=()=>{try{return localStorage.getItem(secretsOption)==='yes';}catch{return false;}};
const scope=row=>encoder.encode([row.id,row.type,row.at].join(':'));
export async function seal(key,row,value){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bytes=encoder.encode(JSON.stringify(value));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:scope(row)},key,bytes);
  return {iv,data};
}
export async function unseal(key,row,box){
  const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:box.iv,additionalData:scope(row)},key,box.data);
  return JSON.parse(new TextDecoder().decode(bytes));
}
let db,secret;
const open=()=>db||=new Promise((resolve,reject)=>{
  const req=indexedDB.open('veylo.local-recovery',1);
  req.onupgradeneeded=()=>{
    req.result.createObjectStore('keys');
    req.result.createObjectStore('entries',{keyPath:'id'});
    req.result.createObjectStore('payloads');
  };
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error);
}).catch(error=>{db=null;throw error;});
async function submit(mode,fn){
  const conn=await open();
  return new Promise((resolve,reject)=>{
    const tx=conn.transaction(['keys','entries','payloads'],mode);
    const req=fn(tx.objectStore('entries'),tx.objectStore('payloads'),tx.objectStore('keys'));
    tx.oncomplete=()=>resolve(req?.result);
    tx.onabort=()=>reject(tx.error);
  });
}

function key(){
  return secret||=(async()=>{
    const read=()=>submit('readonly',(_a,_b,keys)=>keys.get('root'));
    const prior=await read();
    if(prior)return prior;
    const next=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    try{await submit('readwrite',(_a,_b,keys)=>keys.add(next,'root'));return next;}
    catch(error){const other=await read();if(!other)throw error;return other;}
  })().catch(error=>{secret=null;throw error;});
}
const sensitive=type=>type==='ssh'||type==='script';
const notify=()=>window.dispatchEvent(new Event(changed));
let writes=Promise.resolve();
function serial(fn){
  const result=writes.then(fn);
  writes=result.catch(()=>window.dispatchEvent(new Event('desk:recovery-error')));
  return result;
}
export async function journal(){
  await writes;
  const rows=await submit('readonly',entries=>entries.getAll());
  if(!rows.length)return [];
  const k=await key();
  return Promise.all(rows.sort((a,b)=>b.at-a.at).map(async row=>{
    const {id,at,type}=row;
    try{return {id,at,type,name:await unseal(k,row,row.header)};}
    catch{return {id,at,type,name:'—',damaged:true};}
  }));
}
export async function recover(row){
  if(!allowed.has(row.type)||row.damaged)throw Error('INVALID');
  const body=await submit('readonly',(_,store)=>store.get(row.id));
  return unseal(await key(),row,body);
}
export function forget(id){
  return serial(async()=>{
    await submit('readwrite',(entries,data)=>{entries.delete(id);data.delete(id);});
    notify();
  });
}
export function checkpoint(type,name,value,replaceKey){
  if(!allowed.has(type)||sensitive(type)&&!optIn())return;
  serial(async()=>{
    const k=await key();
    const id=replaceKey?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(type+':'+replaceKey)))).join('.'):crypto.randomUUID();
    const row={id,type,at:Date.now()};
    const box=await seal(k,row,{body:value});
    row.header=await seal(k,row,String(name).slice(0,200));
    row.size=box.data.byteLength;
    if(row.size>8*1024*1024)throw Error('SIZE');
    await submit('readwrite',(entries,data)=>{
      entries.put(row);data.put(box,id);
      const all=entries.getAll();
      all.onsuccess=()=>{
        let bytes=0,count=0;
        for(const item of all.result.sort((a,b)=>b.at-a.at)){
          if(['page','layout'].includes(item.type))continue;
          bytes+=item.size;
          if(++count>60||bytes>48*1024*1024){entries.delete(item.id);data.delete(item.id);}
        }
      };
    });
    notify();
  });
}
export const sshIdentity=session=>JSON.stringify([session.profileId,session.host,session.port,session.username]);
export function backupDocument(session,doc,type='draft'){
  if(!doc||doc.readOnly||doc.kind!=='text'||!doc.path||!session.host||!session.username)return;
  const identity=sshIdentity(session);
  const value=type==='saved'?doc.savedText:doc.draft;
  if(typeof value!=='string')return;
  checkpoint('ssh',session.name+' · '+doc.path,{identity,path:doc.path,text:value,type},identity+':'+type+':'+doc.path);
}
