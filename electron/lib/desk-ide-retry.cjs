'use strict';
const fail=code=>{throw Object.assign(Error(code),{code});};

// Resolve from the original job, never accept build arguments or an APK path
// from a history row supplied by a renderer. A retry is compile-only.
async function retryInput({job,variant,root,module,plans,keys,guard}){
  if(!job?.ended||job.root!==root.file||job.module!==module?.path)fail('STALE');
  const entries=job.items||[job];
  const includeCancelled=variant!==undefined||!entries.some(row=>row.stage==='failed');
  const rows=entries.filter(row=>(row.stage==='failed'||includeCancelled&&row.stage==='cancelled')&&
    (variant===undefined||row.variant===variant));
  if(!rows.length)fail('VARIANT');
  const items=[],issues=[],files=[];
  const projectVariants=new Map(module.variants.map(row=>[row.name,row]));
  let saved;
  if(job.planId){
    const plan=await plans.get(root.file,module.path,job.planId);
    if(plan.revision!==job.planRevision)fail('PLAN_STALE');
    saved=await plans.load(root,module,{id:plan.id,revision:plan.revision},guard,new Set(rows.map(row=>row.variant)));
  }
  const external=new Map(saved?.items.map(row=>[row.variant,row.externalSigning]));
  const used=new Set();
  try{
    for(const row of rows){
      const current=projectVariants.get(row.variant);
      if(!current||(current.packageName||'')!==(row.packageName||''))fail('VARIANT');
      const item={variant:row.variant,packageName:current.packageName||'',signingConfig:row.signingConfig||''};
      if(item.signingConfig&&!module.signingConfigs?.includes(item.signingConfig))fail('SIGNING');
      if(row.externalAlias){
        const input=external.get(row.variant);
        if(!input||input.alias!==row.externalAlias||keys.describe(input,root).fingerprint!==row.externalFingerprint){
          issues.push({variant:row.variant,name:row.externalAlias,code:'EXTERNAL_CHANGED'});
          continue;
        }
        used.add(input.token);
        item.externalSigning=input;
      }
      items.push(item);
    }
    for(const file of saved?.files||[])if(used.has(file.token))files.push(file);
    return {items,issues,files,...(saved&&{id:saved.id,revision:saved.revision,name:saved.name,autoPull:saved.autoPull})};
  }catch(error){used.clear();throw error;}
  finally{for(const file of saved?.files||[])if(!used.has(file.token))keys.release(file.token);}
}
module.exports={retryInput};
