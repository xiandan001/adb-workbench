const available=new Set(['devices','firmware','serial','ssh','troubleshoot','quality','tasks','performance','perfetto','ai-workspace','artifacts','history','settings']);
function reject(code='invalid'){throw Object.assign(new Error(code),{code});}
function record(value,fields){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!fields.includes(key)))reject('capability');
}
function text(value,max=100){
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\p{Cc}\p{Cf}]/u.test(value))reject();
  return value.trim();
}
function list(values,max=24){
  if(!Array.isArray(values)||values.length<1||values.length>max)reject();
  return values;
}
function version(value){
  if(typeof value!=='string'||!/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(value))reject('version');
  return value.split('.').map(Number);
}
function compare(a,b){
  const left=version(a),right=version(b);
  return left[0]-right[0]||left[1]-right[1]||left[2]-right[2];
}
function terms(values) {
  const tokens=list(values,6).map(item=>text(item,128));
  return [...new Set(tokens)];
}
function rule(item){
  record(item,['label','severity','any','all','exclude','minimum','caseSensitive','suggestion']);
  if(!['info','warning','error'].includes(item.severity)||!item.any&&!item.all)reject();
  if(item.caseSensitive!==undefined&&typeof item.caseSensitive!=='boolean')reject();
  if(item.minimum!==undefined&&(!Number.isSafeInteger(item.minimum)||item.minimum<1||item.minimum>1000000))reject();
  return {label:text(item.label),severity:item.severity,
    any:item.any===undefined?[]:terms(item.any),all:item.all===undefined?[]:terms(item.all),
    exclude:item.exclude===undefined?[]:terms(item.exclude),caseSensitive:!!item.caseSensitive,
    minimum:item.minimum||1,suggestion:item.suggestion===undefined?'':text(item.suggestion,360)};
}

function action(item,api,permissions){
  const title=text(item?.title);
  if(api===1||item.kind==='navigate'){
    record(item,api===1?['title','page']:['title','page','kind']);
    if(!available.has(item.page))reject('capability');
    permissions.add('navigate:'+item.page);
    return {title,kind:'navigate',page:item.page};
  }
  if(!['diagnose','report'].includes(item.kind))reject('capability');
  record(item,['title','kind','rules','sections','description']);
  const rules=list(item.rules,20).map(rule);
  if(new Set(rules.map(row=>row.label)).size!==rules.length)reject();
  permissions.add('input:text');
  const options=['counts','observations','recommendations'];
  let sections=options;
  if(item.kind==='report'){
    permissions.add('output:report');
    sections=list(item.sections,3);
    if(sections.some(key=>!options.includes(key))||new Set(sections).size!==sections.length)reject('capability');
  }else if(item.sections!==undefined)reject();
  return {kind:item.kind,title,rules,sections,description:item.description?text(item.description,360):''};
}

export function validateManifest(pack,hostVersion){
  const v1=pack?.api===1;
  if(!v1&&pack?.api!==2)reject('version');
  const common=['api','name','publisher','version','actions'];
  record(pack,v1?common:[...common,'pluginId','requires','permissions']);
  const name=text(pack.name),publisher=text(pack.publisher);
  const used=new Set();
  const actions=list(pack.actions).map(item=>action(item,pack.api,used));
  const permissions=[...used].sort();
  if(v1)return {api:1,name,publisher,version:text(pack.version,32),pluginId:'legacy:'+name,permissions,actions};
  const pluginId=text(pack.pluginId,90);
  if(!/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(pluginId))reject();
  version(pack.version);
  record(pack.requires,['min','max']);
  if(compare(pack.requires.min,pack.requires.max)>0||compare(pack.requires.min,hostVersion)>0||compare(hostVersion,pack.requires.max)>0)reject('version');
  const declared=list(pack.permissions,26);
  if(declared.length!==used.size||new Set(declared).size!==declared.length||declared.some(key=>!used.has(key)))reject('capability');
  return {api:2,pluginId,name,publisher,version:pack.version,requires:pack.requires,permissions,actions};
}

export function extensionChange(current,candidate){
  const old=current.find(item=>item.pluginId===candidate.pluginId);
  if(old){
    if(old.id!==candidate.id||old.publisher!==candidate.publisher)reject('publisher');
    if(old.api===2&&compare(candidate.version,old.version)<=0)reject('downgrade');
    if(old.api===1&&old.version===candidate.version)reject('downgrade');
  }else if(current.length>=32)reject('size');
  return {old,added:candidate.permissions.filter(value=>!old?.permissions.includes(value))};
}
