import { inspectExtension } from './deskExtension.js';
import { runRules } from './deskExtensionRuntime.js';

// Each worker accepts a single verified package, runs one declared operation
// and terminates. Only the host can supply input, render output or navigate.
globalThis.onmessage=async({data})=>{
  globalThis.onmessage=null;
  try{
    const manifest=await inspectExtension(data.source);
    const action=manifest.actions[data.index];
    if(!action||!manifest.permissions.includes('input:text'))throw Error('capability');
    const result=await runRules(action,data.input,percent=>globalThis.postMessage({percent}));
    globalThis.postMessage({result});
  }catch(error){
    globalThis.postMessage({error:error.message==='lineLimit'?'lineLimit':'invalid'});
  }
};
