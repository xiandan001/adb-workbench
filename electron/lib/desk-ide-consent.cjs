'use strict';
const {createHash}=require('node:crypto');
const {buildFingerprint}=require('./desk-ide-inputs.cjs');

function exactBatch(plan,items){
  return plan.items.length===items.length&&plan.items.every((row,index)=>{
    const item=items[index];
    if(row.variant!==item.variant||row.packageName!==item.packageName||row.signingConfig!==item.signingConfig)return false;
    const external=item.externalSigning;
    if(row.keyIndex===undefined)return !external;
    const file=plan.files[row.keyIndex];
    return external&&file.file===external.file&&file.identity===external.identity&&file.storeType===external.storeType&&
      file.alias===external.alias&&file.fingerprint===external.fingerprint;
  });
}

// Called only with the host-resolved build items. The renderer supplies a
// reference, not a permission, and an ad-hoc edit cannot grant future access.
async function planConsent(store,root,module,items,id,revision,signal,retry=false){
  if(!id&&!revision)return;
  const saved=await store.get(root.file,module.path,id);
  if(saved.revision!==revision)throw Object.assign(Error('PLAN_STALE'),{code:'PLAN_STALE'});
  if(!exactBatch(saved,items)){
    if(!retry)return;
    const names=new Set(items.map(item=>item.variant));
    const selected=saved.items.filter(row=>names.has(row.variant));
    if(!exactBatch({...saved,items:selected},items))throw Object.assign(Error('PLAN_STALE'),{code:'PLAN_STALE'});
    // Only a host-derived retry may inherit an existing full-plan approval.
    // Recompute its original scope without opening unrelated saved passwords.
    const variants=new Map(module.variants.map(row=>[row.name,row]));
    items=saved.items.map(row=>{
      const variant=variants.get(row.variant);
      if(!variant||(variant.packageName||'')!==row.packageName||
          row.signingConfig&&!module.signingConfigs?.includes(row.signingConfig))
        throw Object.assign(Error('PLAN_STALE'),{code:'PLAN_STALE'});
      return {...row,flavorNames:variant.flavorNames,buildType:variant.buildType,
        externalSigning:row.keyIndex===undefined?undefined:saved.files[row.keyIndex]};
    });
  }
  let reason='UNSUPPORTED';
  const scripts=await buildFingerprint(root.file,module.dir,signal,value=>{reason=value;});
  if(!scripts)return {unverified:reason,name:saved.name};
  const identity=[root.file,root.ino,root.birth,module.path,module.dir,id];
  const targets=items.map(item=>{
    const key=item.externalSigning;
    return [item.variant,item.packageName,item.flavorNames,item.buildType,item.signingConfig,
      key&&[key.file,key.identity,key.storeType,key.alias,key.fingerprint]];
  });
  const digest=createHash('sha256').update(JSON.stringify([saved.autoPull?'batch-v1-pull':'batch-v1',identity,targets,scripts])).digest('hex');
  return {
    name:retry?undefined:saved.name,
    approved:saved.approval===digest,
    async verify(){
      if(await buildFingerprint(root.file,module.dir,signal)!==scripts)
        throw Object.assign(Error('STALE'),{code:'STALE'});
    },
    // A retry dialog authorizes this run only, never a new full-plan grant.
    remember:guard=>retry?guard():store.approve(root.file,module.path,id,revision,digest,guard),
  };
}
module.exports={planConsent};
