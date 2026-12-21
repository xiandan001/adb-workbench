import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';

function panel(source,component,props,extra={}){
  const jsx=readFileSync(new URL('../src/components/'+source+'.jsx',import.meta.url),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
  const {code}=transformSync(source+'.jsx',jsx,{jsx:{runtime:'classic'}});
  const state=[],elements=[],calls=[];
  let slot;
  const runtime={useLocale:()=>{},tr:value=>value,formatNumber:String,formatDateTime:String,
    useState(initial){
      const i=slot++;
      if(!(i in state))state[i]=typeof initial==='function'?initial():initial;
      return [state[i],value=>{state[i]=value;}];
    },
    React:{createElement(name,props,...children){
      const row={name,props:props||{},children};
      elements.push(row);
      return row;
    }},
  };
  for(const icon of ['X','Star','ArrowRight','ArrowLeftRight','FolderOpen','FileKey2','RefreshCw','Package','Search','ChoiceMenu'])runtime[icon]=icon;
  const render=runInNewContext(code+'\n'+component,{...runtime,...extra});
  const draw=()=>{
    slot=0;elements.length=0;
    render({...props,run:(request,done)=>calls.push({request,done})});
  };
  draw();
  return {draw,calls,inputs:()=>elements.filter(row=>row.name==='input').map(row=>row.props),
    button:label=>elements.find(row=>row.name==='button'&&(row.children.includes(label)||row.props['aria-label']===label)).props,
    field:name=>elements.find(row=>row.name===name||row.name?.name===name).props};
}

test('APK selection is ordered, capped at two and sends only host IDs for compare or reveal',()=>{
  const items=Array.from({length:3},(_,index)=>({id:'item:'+index,root:'C:/project',apk:'file'+index+'.apk',
    variant:'freeDebug',date:1,version:'1',size:100}));
  const view=panel('IdeLibraryArtifacts','IdeLibraryArtifacts',{data:{items,projects:[],offset:0,pageSize:30,count:3}});
  assert.ok(view.button('对比 APK').disabled);
  assert.ok(view.inputs().every(input=>input.type==='checkbox'&&!input.className?.includes('wb-field')));
  for(const index of [2,0]){view.inputs()[index].onChange();view.draw();}
  assert.ok(view.inputs()[1].disabled);
  assert.ok(!view.button('对比 APK').disabled);
  view.button('对比 APK').onClick();
  view.button('打开所在文件夹').onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls.map(row=>row.request))),[
    {op:'compare',ids:['item:2','item:0']},{op:'reveal',ids:['item:0']},
  ]);
  view.inputs()[2].onChange();
  view.draw();
  assert.ok(view.button('对比 APK').disabled);
});

test('filter controls apply all five fields using local inclusive calendar dates',()=>{
  let applied;
  const view=panel('IdeLibraryArtifacts','Filters',{projects:['C:/a'],load:filters=>{applied=filters;}});
  assert.equal(view.field('ChoiceMenu').compact,false);
  assert.ok(view.inputs().every(field=>field.className.includes('wb-field')));
  view.field('ChoiceMenu').onChange({target:{value:'C:/a'}});
  for(const [label,value] of [['渠道','free'],['版本','3'],['签名','signer'],['开始日期','2026-11-01'],['结束日期','2026-11-01']]){
    view.draw();
    view.inputs().find(field=>field['aria-label']===label).onChange({target:{value}});
  }
  view.draw();
  view.field('form').onSubmit({preventDefault(){}});
  assert.deepEqual({...applied},{root:'C:/a',channel:'free',version:'3',signing:'signer',
    from:new Date(2026,10,1).getTime(),to:new Date(2026,10,2).getTime()});
  view.button('重置').onClick();
  assert.deepEqual({...applied},{});
});

test('using a saved key passes a fresh host token to the build panel; unrelated project configs are disabled',()=>{
  const root='C:/project';
  const row={id:'saved',alias:'qa',name:'test.jks',projects:[root],fingerprint:'a'.repeat(64)};
  let selected;
  const view=panel('IdeLibrary','Signature',{row,root,onSelect:record=>{selected=record;}});
  view.button('加入收藏').onClick();
  assert.deepEqual({...view.calls[0].request},{op:'pin',id:'saved'});
  view.button('使用签名').onClick();
  assert.deepEqual({...view.calls[1].request},{op:'use',root,id:'saved'});
  view.calls[1].done({external:{token:'fresh',alias:'qa'}});
  assert.equal(selected.external.token,'fresh');
  row.root='C:/other';
  view.draw();
  assert.ok(view.button('使用签名').disabled);
});

test('leaving the signing manager before picker or restore completes releases the late token',async()=>{
  for(const [request,key] of [[{action:'keyFile'},'keystore'],[{op:'use'},'external']]){
    const calls=[],deferred=Promise.withResolvers();
    let leave,initialized=false;
    const view=panel('IdeLibrary','IdeLibrary',{mode:'signatures'},{
      useEffect:fn=>{leave=fn();},queueMicrotask(){},useRef:current=>({current}),
      useState(value){if(!initialized){initialized=true;value={items:[]};}return [value,()=>{}];},
      window:{electronAPI:{deskIde:async request=>{calls.push(request);return deferred.promise;}}},
    });
    const done=view.field('Signatures').run(request,()=>assert.fail('selection arrived after leaving'));
    leave();
    deferred.resolve({ok:true,[key]:{token:'late'}});
    await done;
    assert.deepEqual({...calls[1]},{action:'releaseKey',token:'late'});
  }
});
