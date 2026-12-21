import { tr } from './i18n.js';

// A portable replay must never fall back to a coordinate on the wrong screen.
export function addUiConditions(steps) {
  const result=[];
  let changes=0;
  for (const step of steps) {
    if(!['tap','longPress'].includes(step.type)||!(step.resourceId||step.text||step.contentDesc)) {
      result.push(step);continue;
    }
    const match=Object.fromEntries(['resourceId','text','contentDesc','className','packageName']
      .filter(key=>typeof step[key]==='string'&&step[key]).map(key=>[key,step[key]]));
    const previous=result.at(-1);
    if(previous?.type!=='waitText'||!Object.entries(match).every(([key,value])=>previous[key]===value)){
      result.push({ id:'step-'+crypto.randomUUID(),type:'waitText',...match,requireUnique:true,
        timeoutMs:step.timeoutMs||10000,label:tr('等待 {0}',{0:step.text||step.contentDesc||step.resourceId}) });
    }
    const action={...step,...match,requireUnique:true};
    delete action.xpath;
    result.push(action);
    if(!step.requireUnique||step.xpath||result.at(-2)!==previous)changes++;
  }
  return {steps:result,changes};
}
