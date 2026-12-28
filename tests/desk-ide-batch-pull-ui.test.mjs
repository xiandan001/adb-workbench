import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
import {batchItems,filterVariants,toggleVariants} from '../src/shared/ideVariants.js';

const source=['IdePlanBar','IdeBatch'].map(name=>readFileSync(new URL('../src/components/'+name+'.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export default function','function')).join('\n');
const {code}=transformSync('IdeBatch.jsx',source,{jsx:{runtime:'classic'}});
const old={id:'old',revision:'r1',name:'Legacy',items:[{variant:'release'}]};
const enabled={...old,id:'enabled',name:'Current',autoPull:true};

// Drive both real JSX components through the same hook harness as desk-ide-ui.
async function setup({git=true,initialPlan}={}) {
  const state=[],requests=[],builds=[];
  let index,controls,effects;
  const runtime={
    useLocale:()=>{},tr:key=>key,queueMicrotask,setTimeout:()=>0,clearTimeout:()=>{},
    batchItems,filterVariants,toggleVariants,useEffectEvent:fn=>fn,
    useBatchKeys:()=>({restore(){},saved(){},prune(){},credentials:async()=>new Map()}),
    window:{electronAPI:{deskIde:async request=>{
      requests.push(request);
      if(request.action==='plans')return {ok:true,plans:[old,enabled]};
      if(request.action==='loadPlan')return {ok:true,plan:request.id===old.id?old:enabled};
      if(request.action==='savePlan')return {ok:true,plan:{...request,id:request.id||'new',revision:'r2'}};
      return {ok:request.action==='deletePlan'};
    }}},
    useState(value){
      const n=index++;
      if(!(n in state))state[n]=typeof value==='function'?value():value;
      return [state[n],next=>{state[n]=typeof next==='function'?next(state[n]):next;}];
    },
    useEffect(fn,deps){
      const n=index++;
      if(!state[n]||deps.some((item,i)=>item!==state[n][i])){state[n]=deps;effects.push(fn);}
    },
    React:{createElement:(type,props,...children)=>{
      if(typeof type==='function')return type(props);
      const row={type,props:props||{},children};
      controls.push(row);
      return row;
    }},
  };
  for(const key of ['Bookmark','Check','CopyPlus','Save','Trash2','X','Search','CheckSquare2','Hammer',
    'ChoiceMenu','WindowedDeviceList','BatchKeyFields'])runtime[key]=key;
  const Batch=runInNewContext(code+'\nIdeBatch',runtime);
  const props={root:'fixture',git,initialPlan,module:{path:':app',variants:[{name:'release'}]},
    canBuild:true,errorMessage:String,onPending(){},submit:(items,options)=>builds.push({items,...options})};
  const draw=()=>{
    index=0;controls=[];effects=[];
    Batch(props);
    effects.forEach(fn=>fn());
  };
  const tick=async()=>{await new Promise(setImmediate);draw();};
  draw();await tick();
  const by=(type,label)=>controls.find(c=>c.type===type&&(!label||c.children.includes(label)||c.props['aria-label']===label))?.props;
  const check=()=>controls.find(c=>c.props.type==='checkbox')?.props;
  const click=async label=>{
    const button=by('button',label);
    assert.ok(button&&!button.disabled,label);
    await button.onClick();await tick();
  };
  const change=async (input,value)=>{await input.onChange({target:{value,checked:value}});await tick();};
  return {by,check,click,requests,builds,load:id=>change(by('ChoiceMenu','编译方案'),id),
    toggle:value=>change(check(),value),save:async name=>{
      if(name)await change(by('input','方案名称'),name);
      by('form').onSubmit({preventDefault(){}});
      await tick();
      return requests.at(-1);
    }};
}

test('legacy and custom plans default off; saving and compiling propagate the actual checkbox value',async()=>{
  const h=await setup();
  assert.equal(h.check().checked,false);
  assert.equal(h.check().className,'ide-clean-check');
  await h.load(old.id);
  assert.equal(h.check().checked,false);
  await h.toggle(true);
  await h.click('更新方案');
  const save=await h.save();
  assert.equal(save.action,'savePlan');
  assert.equal(save.autoPull,true);
  assert.equal(save.id,old.id);
  await h.click('开始批量编译');
  assert.equal(h.builds.at(-1).planRevision,'r2');
  assert.equal(h.builds.at(-1).autoPull,true);
  await h.load('');
  assert.equal(h.check().checked,false);
  await h.click('全选匹配项');
  await h.toggle(true);
  await h.click('开始批量编译');
  assert.equal(h.builds.at(-1).planId,undefined);
  assert.equal(h.builds.at(-1).autoPull,true);
});

test('switching, overriding, saving as and deleting never leak an old pull setting',async()=>{
  const h=await setup({initialPlan:enabled});
  assert.equal(h.check().checked,true);
  await h.toggle(false);
  await h.click('开始批量编译');
  assert.equal(h.builds.at(-1).planId,enabled.id);
  assert.equal(h.builds.at(-1).autoPull,false);
  await h.load(old.id);
  assert.equal(h.check().checked,false);
  await h.load(enabled.id);
  assert.equal(h.check().checked,true);
  await h.click('另存为');
  const saved=await h.save('Copy');
  assert.equal(saved.action,'savePlan');
  assert.equal(saved.id,undefined);
  assert.equal(saved.autoPull,true);
  await h.click('删除方案');
  await h.click('确认删除');
  assert.equal(h.check().checked,false);
});

test('missing Git hides the new option but blocks an enabled saved plan until explicitly unchecked',async()=>{
  const h=await setup({git:false});
  assert.equal(h.check(),undefined);
  await h.load(enabled.id);
  assert.equal(h.check().checked,true);
  assert.equal(h.by('button','开始批量编译').disabled,true);
  assert.ok(h.by('small','未识别到 Git 仓库，请取消勾选或重新识别项目。'));
  await h.toggle(false);
  await h.click('开始批量编译');
  assert.equal(h.builds.at(-1).autoPull,false);
  assert.equal(h.requests.some(r=>r.action==='gitPull'),false);
});
