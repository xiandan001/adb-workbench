import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { orderProviders, readProviderOrder } from '../src/components/ai-tools/aiProviderOrder.js';
import vm from 'node:vm';
import {transformSync} from 'rolldown/utils';

const source=readFileSync(new URL('../src/components/ai-tools/AiQuickModel.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
const component=transformSync('model.jsx',source,{jsx:{runtime:'classic',pragma:'jsx'}}).code;
const find=(node,condition)=>Array.isArray(node)?node.map(x=>find(x,condition)).find(Boolean):
  node?.children && (condition(node)?node:find(node.children,condition));

test('quick model switch only changes app routing and only reads remote models after a request', async()=>{
  const values=[],calls=[];let index=0,init;
  const view=vm.runInNewContext(component+';AiQuickModel',{
    orderProviders,readProviderOrder,
    useState(initial){const i=index++;if(!(i in values))values[i]=initial;return [values[i],x=>{values[i]=x;}];},
    useRef(initial){return values[index++]??={current:initial};},useEffect(fn){init??=fn;},useLocale(){},tr:s=>s,
    jsx:(type,props,...children)=>({type,props,children}),Check:'i',ChevronLeft:'i',ChevronRight:'i',
    AiToolsDialog:'dialog',Cpu:'i',Loader2:'i',Search:'i',
  });
  const api=async(command,args)=>{
    calls.push([command,args]);
    if(command==='snapshot')return {capabilities:['app_model_apply','app_model_restore','chatgpt_status','chatgpt_apply','chatgpt_models'],
      membership:{activated:true},providers:[{id:'a',baseUrl:'https://example.test',name:'local',model:'one',hasCredential:true}]};
    if(command==='app_model_get')return {ok:true,appModel:null};
    if(command==='chatgpt_status')return {profiles:[{id:'x',connected:true,sharing:false},{id:'c',connected:true,sharing:true}]};
    if(command==='models_list'||command==='chatgpt_models')return {models:[{id:'two'}]};
    return {ok:true,appModel:args};
  };
  const render=()=>{index=0;return view({theme:{},onRequest:api,onClose(){}});};
  render();init();await new Promise(r=>setImmediate(r));
  const rows=find(render(),n=>n.props?.className==='ai-quick-list').children[0];
  assert.equal(rows.length,3);
  assert.deepEqual(calls.map(x=>x[0]),['snapshot','app_model_get','chatgpt_status']);
  await rows[2].children[0].props.onClick();
  assert.equal(calls.at(-1)[0],'app_model_apply');assert.equal(calls.at(-1)[1].model,'one');
  await rows[1].children[1].props.onClick();
  assert.equal(calls.at(-1)[0],'chatgpt_models');
  const options=find(render(),n=>n.props?.className==='ai-quick-list').children[1];
  await options[0].children[0].props.onClick();
  assert.equal(calls.at(-1)[0],'chatgpt_apply');assert.equal(calls.at(-1)[1].profileId,'c');
  assert(!calls.some(([name])=>name.startsWith('config_')||name==='provider_save'));
});
