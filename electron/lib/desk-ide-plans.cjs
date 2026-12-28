'use strict';
const {createPlanStore}=require('./desk-ide-plan-store.cjs');
const passwords=require('./desk-ide-passwords.cjs');
const fail=code=>{throw Object.assign(Error(code),{code});};

function createBuildPlans({settings,keys,safeStorage}){
  const store=createPlanStore(settings);

  // Never use an IPC-supplied path, plan id or ciphertext to recover a secret.
  // Re-read the saved revision, including after another window edits/deletes it.
  async function recalled(input,root,module,row,cache){
    const ref=keys.reference(input,root);
    if(!ref||ref.module!==module.path)fail('PLAN_PASSWORD_SCOPE');
    if(!cache.has(ref.id))cache.set(ref.id,await store.get(root.file,module.path,ref.id));
    const saved=cache.get(ref.id),file=saved.files[ref.index];
    if(saved.revision!==ref.revision)fail('PLAN_STALE');
    const descriptor=keys.describe(input,root);
    if(!file?.sealed||!saved.items.some(item=>item.variant===row.variant&&item.packageName===row.packageName&&item.keyIndex===ref.index)||
        (input.distinct!==undefined&&file.distinct!==input.distinct)||
        Object.keys(descriptor).some(key=>file[key]!==descriptor[key]))fail('PLAN_PASSWORD_SCOPE');
    if(!cache.has(input.token))cache.set(input.token,await passwords.open(safeStorage,root,module,saved,ref.index));
    return cache.get(input.token);
  }

  async function buildInputs(rows,root,module,guard){
    const cache=new Map(),result=[];
    for(const row of rows){
      const input=row?.externalSigning;
      if(!input?.useRemembered){result.push(row);continue;}
      const pair=await recalled(input,root,module,row,cache);
      guard();
      result.push({...row,externalSigning:{token:input.token,alias:input.alias,...pair}});
    }
    return result;
  }

  async function save(root,module,request,guard){
    if(!Array.isArray(request.items)||!request.items.length||request.items.length>1024)fail('PLAN');
    if(request.autoPull!==undefined&&typeof request.autoPull!=='boolean')fail('PLAN');
    const variants=new Map(module.variants.map(row=>[row.name,row]));
    const files=[],indexes=new Map(),items=[],inputs=[],pairs=new Map(),cache=new Map();
    for(const row of request.items){
      const variant=variants.get(row?.variant);
      if(!variant||variant.packageName!==row.packageName)fail('VARIANT');
      const signingConfig=row.signingConfig??'';
      if(typeof signingConfig!=='string'||(signingConfig&&!module.signingConfigs?.includes(signingConfig)))fail('SIGNING');
      const item={variant:variant.name,packageName:variant.packageName,signingConfig};
      if(row.externalSigning){
        if(signingConfig)fail('SIGNING');
        const input=row.externalSigning;
        const remember=input.remember===true;
        if(remember&&input.useRemembered===true){
          if(typeof input.distinct!=='boolean')fail('PLAN_PASSWORD_SCOPE');
          const pair=await recalled(input,root,module,row,cache);
          pairs.set(input.token,pair);
        }
        if(!indexes.has(input.token)){
          const descriptor=keys.describe(input,root);
          if(remember&&!input.useRemembered){
            if(input.distinct===true&&!input.keyPassword)fail('KEYSTORE_PASSWORD');
            const {storePassword,keyPassword}=keys.take(input,root);
            pairs.set(input.token,{storePassword,keyPassword:input.distinct?keyPassword:storePassword});
          }
          indexes.set(input.token,files.length);
          inputs.push(input);
          files.push({...descriptor,distinct:input.distinct===true});
        }
        item.keyIndex=indexes.get(input.token);
        const first=inputs[item.keyIndex];
        if(first.alias!==input.alias||first.remember!==input.remember||first.distinct!==input.distinct||
          first.useRemembered!==input.useRemembered)fail('EXTERNAL_CHANGED');
      }
      items.push(item);
    }
    guard();
    const result=await store.save(root.file,module.path,{name:request.name,items,files,autoPull:request.autoPull,
      ...(request.id?{id:request.id,revision:request.revision}:{})},async plan=>{
      for(const [token,index] of indexes){
        if(!pairs.has(token))continue;
        guard();
        plan.files[index].sealed=await passwords.seal(safeStorage,root,module,plan,index,pairs.get(token));
      }
      guard();
    });
    guard();
    for(const [token,index] of indexes){
      keys.bind(inputs[index],root,pairs.has(token)?{module:module.path,id:result.id,revision:result.revision,index}:null);
    }
    return result;
  }

  async function load(root,module,request,guard,retryNames){
    const saved=await store.get(root.file,module.path,request.id);
    if(request.revision!==saved.revision)fail('PLAN_STALE');
    const variants=new Map(module.variants.map(row=>[row.name,row]));
    const restored=new Map(),files=[],issues=[],items=[];
    try{
      for(const row of saved.items){
        if(retryNames&&!retryNames.has(row.variant))continue;
        guard();
        const {variant,signingConfig,packageName,keyIndex}=row;
        const available=variants.get(variant);
        if(!available||available.packageName!==packageName){
          issues.push({variant,code:available?'PACKAGE_MISMATCH':'VARIANT'});continue;
        }
        if(signingConfig&&!module.signingConfigs?.includes(signingConfig)){
          issues.push({variant,code:'SIGNING',name:signingConfig});continue;
        }
        const item={variant,packageName,signingConfig};
        if(keyIndex!==undefined){
          const descriptor=saved.files[keyIndex];
          if(!restored.has(keyIndex)){
            let reference;
            const {file,identity,storeType,alias,fingerprint}=descriptor;
            try{reference=await keys.restore({file,identity,storeType,alias,fingerprint},root,guard);}
            catch(error){if(error.code!=='EXTERNAL_CHANGED')throw error;}
            if(reference){
              const visible={...reference,distinct:descriptor.distinct};
              files.push(visible);
              if(descriptor.sealed){
                try{
                  await passwords.open(safeStorage,root,module,saved,keyIndex);
                  keys.bind(reference,root,{id:saved.id,revision:saved.revision,module:module.path,index:keyIndex});
                  visible.remembered=true;
                  reference.useRemembered=true;
                }catch{visible.passwordUnavailable=true;}
              }
            }
            restored.set(keyIndex,reference);
          }
          const reference=restored.get(keyIndex);
          if(!reference){
            issues.push({variant,code:'EXTERNAL_CHANGED',name:descriptor.alias});continue;
          }
          item.externalSigning={token:reference.token,alias:reference.alias,...(reference.useRemembered&&{useRemembered:true})};
        }
        items.push(item);
      }
      guard();
      return {id:saved.id,name:saved.name,revision:saved.revision,autoPull:saved.autoPull,files,items,issues};
    }catch(error){for(const file of files)keys.release(file.token);throw error;}
  }
  const consent=(root,module,items,id,revision,signal,retry)=>
    require('./desk-ide-consent.cjs').planConsent(store,root,module,items,id,revision,signal,retry);
  return {save,load,buildInputs,consent,list:store.list,remove:store.remove,
    get:store.get,targets:store.targets,signers:store.signers};
}

module.exports={createBuildPlans};
