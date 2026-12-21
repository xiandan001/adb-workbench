import { useLocale } from '../shared/i18n.js';
import IdeExternalSigning from './IdeExternalSigning.jsx';

export function BatchKeyFields({keys,overrides,locked,run,assign}){
  useLocale();
  return keys.files.map(file=>{
    const names=[...overrides].filter(([,item])=>item.token===file.token).map(([name])=>name);
    return <div className="ide-batch-key" key={file.token}>
      <small>{names.join(' · ')}</small>
      <IdeExternalSigning plan external={file} setExternal={keys.update} storeInput={file.storeInput}
        keyInput={file.keyInput} locked={locked} apply={action=>run(async()=>{
          if(action==='keyAliases'){await keys.inspect(file);return;}
          const result=await keys.choose();
          if(result)assign(names,{token:result.token});
        })}/>
    </div>;
  });
}
