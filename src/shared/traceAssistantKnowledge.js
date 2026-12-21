const system=/^(?:android\.|com\.android\.|java\.|dalvik\.|system_server$|surfaceflinger$|renderthread$|hwcomposer$|zygote(?:64)?$|audioserver$|cameraserver$)/i;
const identifier=/^[A-Za-z_][\w.]{1,155}(?::\w{1,40})?$/;
const storageKey='workbench.trace.symbols.v1';

// Only explicit confirmations are durable. Never learn an interface's owner
// from temporal coincidence, model text or a different app's issue history.
export function readSymbols(storage){
  try{
    const rows=JSON.parse(storage.getItem(storageKey)||'[]');
    if(Array.isArray(rows))return rows.slice(0,128).filter(row=>typeof row?.scope==='string'&&
      typeof row.name==='string'&&identifier.test(row.name)&&['service','interface'].includes(row.kind));
  }catch{/* Private sessions can still classify local evidence. */}
  return [];
}

export function rememberSymbol(storage,scope,item){
  const {name,kind,confirmed}=item;
  if(!scope||!identifier.test(name)||system.test(name)||!['service','interface'].includes(kind))throw Error('INVALID');
  const rows=readSymbols(storage).filter(row=>row.scope!==scope||row.name!==name);
  if(!confirmed)rows.unshift({scope,name,kind});
  storage.setItem(storageKey,JSON.stringify(rows.slice(0,128)));
  return rows.slice(0,128);
}

export function recognizeSymbols(context,packageName,scope,known){
  const saved=new Map(known.filter(item=>scope&&item.scope===scope).map(item=>[item.name,item]));
  const found=new Map();
  for(const label of [...context.processes,...context.labels].slice(0,160)){
    for(const match of label.matchAll(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,12}(?::\w+)?/g)){
      const raw=match[0];
      if(!identifier.test(raw))continue;
      const name=raw.replace(/(\.(?:I[A-Z]\w*|[A-Z]\w*Service))\.[a-z]\w*$/,'$1');
      const owned=!!packageName&&(name.startsWith(packageName+'.')||name.startsWith(packageName+':'));
      const isInterface=/(?:^|\.)I[A-Z]\w*$/.test(name);
      const isService=/(?:Service|ManagerService)$/.test(name)||owned&&name.includes(':');
      const kind=system.test(name)?'system':saved.get(name)?.kind||(isInterface?'interface':isService?'service':'');
      if(kind)found.set(name,{name,kind,confirmed:saved.has(name),owned:kind!=='system'&&owned});
      if(found.size>=36)break;
    }
    if(found.size>=36)break;
  }
  return [...found.values()].sort((a,b)=>Number(b.confirmed)-Number(a.confirmed)||Number(b.owned)-Number(a.owned));
}

export function relatedIssues(issues,cases,project,packageName,symbols){
  const rows=[];
  for(const row of issues){
    if(packageName?row.packageName!==packageName:!project||row.project!==project)continue;
    if(project&&row.project&&row.project!==project)continue;
    rows.push({id:row.id,title:row.title,summary:row.cause||row.observed,updated:row.updated});
  }
  for(const row of cases){
    if(packageName&&row.packageName===packageName&&row.status==='verified')
      rows.push({id:row.id,title:row.name,summary:row.question,updated:Date.parse(row.updatedAt),verified:true});
  }
  return rows.slice(0,200).map(row=>{
    const text=[row.title,row.summary].join(' ').slice(0,2048);
    const matches=symbols.filter(item=>text.includes(item.name));
    return {...row,summary:row.summary?.slice(0,350),score:matches.length};
  }).sort((a,b)=>b.score-a.score||b.updated-a.updated).slice(0,6);
}
