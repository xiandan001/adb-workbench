const savedKey='workbench.ide.last.v1';
const tabs=['overview','device','source','history','artifacts','signatures'];
export function readIdeScene(storage=globalThis.localStorage){
  try{
    const saved=JSON.parse(storage.getItem(savedKey));
    if(!saved||!tabs.includes(saved.tab))return {};
    return saved;
  }catch{return {};}
}
export function saveIdeScene(scene,storage=globalThis.localStorage){
  const {root,tab,deviceId,module,variant,batch,plan}=scene;
  if(!tabs.includes(tab))return;
  try{
    const raw=JSON.stringify({root,tab,deviceId,module,variant,batch,plan});
    if(storage.getItem(savedKey)!==raw)storage.setItem(savedKey,raw);
  }catch{/* Private sessions are allowed to skip restoration. */}
}
export function rankProjects(rows,device,currentPackage,packages=[],events=[]){
  const installed=new Set(packages);
  const model=String(device?.model||'').trim().toLowerCase();
  const build=String(device?.proof?.version||device?.systemVersion||'').trim().toLowerCase();
  const words=(model+' '+build).split(/[^a-z0-9]+/).filter(s=>s.length>=3&&/\d/.test(s));
  return rows.filter(p=>!p.unavailable).map(item=>{
    const previous=events.find(e=>e.root===item.root&&e.deviceId===device?.id&&e.deploy&&e.stage==='completed');
    const name=item.name.toLowerCase();
    const reasons=[];
    if(currentPackage&&item.packages?.includes(currentPackage))reasons.push('target');
    if(previous)reasons.push('history');
    if(item.packages?.some(id=>installed.has(id)))reasons.push('installed');
    if(words.some(word=>name.includes(word)))reasons.push('model');
    const score=reasons.reduce((sum,key)=>sum+({target:12,history:8,installed:4,model:2})[key],0);
    return {...item,score,reasons};
  }).sort((a,b)=>b.score-a.score);
}
export function planShortcuts(data,device,currentPackage){
  const projects=rankProjects(data.projects||[],device,currentPackage,data.installed,data.history);
  const byRoot=new Map(projects.map(p=>[p.root,p]));
  return (data.rows||[]).map(row=>{
    const previous=(data.history||[]).filter(j=>j.planId===row.id);
    const score=(byRoot.get(row.root)?.score||0)+(row.packages.includes(currentPackage)?8:0)
      +(row.root===data.root?2:0)+Math.min(previous.length,6);
    return {...row,score,latest:previous[0]};
  }).sort((a,b)=>b.score-a.score||b.updated-a.updated);
}
