import { analyzeApk, apkDiff } from '../../shared/studioApk.js';
let entries=[], token=0;
function describe(result) {
  const {entries, ...metadata}=result;
  return {...metadata,count:entries.length};
}
self.onmessage=async({data})=>{
  if(data.type==='scan'){
    const epoch=++token;
    try{
      const inspect=file=>analyzeApk(file,progress=>self.postMessage({type:'progress',file:file.name,...progress}));
      const current=await inspect(data.file);
      const base=data.base?await inspect(data.base):null;
      if(epoch!==token)return;
      entries=base?apkDiff(base,current):current.entries;
      self.postMessage({type:'metadata',current:describe(current),before:base&&describe(base)});
    }catch{self.postMessage({failed:true});}
  }else{
    const term=data.query.trim().toLowerCase();
    const list=entries.filter(item=>(!data.group||data.group===item.group)&&(!term||item.name.toLowerCase().includes(term)));
    self.postMessage({type:'entries',list:list.slice(data.start,data.start+50),count:list.length,start:data.start});
  }
};
