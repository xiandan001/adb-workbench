'use strict';
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const {readDisplay,readWindowDisplay,mapGesture,verifiedField,sensitiveText}=require('./task-recording-guard.mjs');

async function display(ref,android,harmony){
  if(ref.transport!=='hdc'){
    const input=await android("wm size; dumpsys input | grep -E 'SurfaceOrientation:|logicalFrame='");
    return readDisplay(input)??readWindowDisplay(await android("dumpsys window displays | grep -E 'mDisplayId=|cur=|mDisplayInfo='"));
  }
  const path=join(tmpdir(),'recorder-measure-'+randomUUID()+'.png');
  try{
    const media=require('./harmony-media.cjs');
    const result=await harmony(options=>media.captureScreenshot(ref.id,path,options));
    if(!result.ok)return;
    return media.inspectPng(await fs.readFile(path));
  }finally{await fs.unlink(path).catch(()=>{});}
}

async function resolveRecording(task,id,step,{runAdb,parseUiNodes,withHarmonyTask,captureHarmonyLayout}){
  if(task.cancelled)return;
  const ref=task.deviceRefs?.[id];
  if(!ref||ref.id!==id)return;
  const android=async command=>{
    if(task.cancelled)return '';
    const result=await runAdb(task,['-s',id,'shell',command],7000);
    if(!result.ok||task.cancelled)return '';
    return result.stdout||result.output||'';
  };
  const harmony=read=>withHarmonyTask(task,id,read);
  const isHarmony=ref.transport==='hdc';
  if(step.guardedInput&&step.type==='input'){
    if(sensitiveText(step.text))return;
    const nodes=isHarmony?(await harmony(options=>captureHarmonyLayout(id,options))).nodes:
      parseUiNodes(await android('uiautomator dump /dev/tty'));
    if(task.cancelled||!verifiedField(nodes,step.selector,isHarmony))return;
  }
  if(!step.gestureSource)return step;
  const size=await display(ref,android,harmony);
  if(!size||task.cancelled)return;
  return mapGesture(step,size);
}
module.exports={resolveRecording};
