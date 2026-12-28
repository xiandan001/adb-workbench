import {parseStack,restoreFrames} from '../shared/logStack.js';

self.onmessage=async ({data})=>{
  try{
    const result=await restoreFrames(parseStack(data.text,data.pkg),data.file,data.file.name);
    self.postMessage({ok:true,result});
  } catch(error){
    self.postMessage({ok:false,code:error.message});
  }
};
