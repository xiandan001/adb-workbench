import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';

function panel(source,component,props,extra={}){
  const jsx=readFileSync(new URL('../src/components/'+source+'.jsx',import.meta.url),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default function','function').replaceAll('export function','function');
  const {code}=transformSync(source+'.jsx',jsx,{jsx:{runtime:'classic'}});
  const state=[],elements=[],calls=[];
  let slot,changed;
  const runtime={useLocale:()=>{},tr:value=>value,formatBytes:String,formatNumber:String,formatDateTime:String,
    useEffect(){},useEffectEvent:fn=>fn,IdeLibraryArtifacts:'IdeLibraryArtifacts',Loader2:'Loader2',
    useState(initial){
      const i=slot++;
      if(!(i in state))state[i]=typeof initial==='function'?initial():initial;
      return [state[i],value=>{state[i]=value;changed=true;}];
    },
    React:{createElement(name,props,...children){
      const row={name,props:props||{},children};
      elements.push(row);
      return row;
    }},
  };
  for(const icon of ['X','Star','ArrowRight','ArrowLeftRight','FolderOpen','FileKey2','RefreshCw','Package','Search','ChoiceMenu','CleanupResult','IdeCleanup','Brush','HardDrive','Trash2','UploadCloud','IdeSvn','IdeSvnBatch','SvnMenu'])runtime[icon]=icon;
  const render=runInNewContext(code+'\n'+component,{...runtime,...extra});
  const draw=()=>{
    slot=0;elements.length=0;changed=false;
    render({...props,run:(request,done)=>calls.push({request,done})});
    if(changed)draw();
  };
  draw();
  return {draw,calls,elements,inputs:()=>elements.filter(row=>row.name==='input').map(row=>row.props),
    button:label=>elements.find(row=>row.name==='button'&&(row.children.includes(label)||row.props['aria-label']===label)).props,
    field:name=>elements.find(row=>row.name===name||row.name?.name===name).props};
}

test('artifact refresh preserves cross-page choices but drops stale comparisons and hidden rows',()=>{
  const row=id=>({id,root:'C:/project',apk:id+'.apk',variant:'debug',date:1,size:100});
  const props={data:{items:[row('A')],projects:[],offset:0,pageSize:1,count:2}};
  const view=panel('IdeLibraryArtifacts','IdeLibraryArtifacts',props);
  const change=patch=>{props.data={...props.data,...patch};view.draw();};
  view.inputs()[0].onChange();view.draw();
  change({items:[row('B')],offset:1});
  view.inputs()[0].onChange();view.draw();
  change({items:[row('B')]});
  assert.equal(view.button('对比 APK').disabled,false);
  view.button('对比 APK').onClick();
  const call=view.calls[0];
  assert.deepEqual([...call.request.ids],['A','B']);
  call.done({});view.draw();
  assert.ok(view.field('Comparison').result);
  change({count:0,missing:2,items:[],offset:0});
  assert.ok(view.button('对比 APK').disabled);
  assert.ok(!view.elements.some(row=>row.name?.name==='Comparison'));
  view.button('清理与保留').onClick();view.draw();
  assert.equal(view.field('IdeCleanup').request.kind,'missing');
});

test('fully skipped cleanup shows an alert instead of a zero-count success',()=>{
  const view=panel('IdeCleanup','CleanupResult',{value:{jobs:0,missing:0,files:0,skipped:1}});
  assert.equal(view.field('div').role,'alert');
  assert.match(view.elements[0].children.join(''),/记录已保留.*不会永久删除/);
});

test('failed reveal and compare refresh once using the current filter and clamped page',async()=>{
  const calls=[],filter={channel:'free'};
  const view=panel('IdeLibrary','IdeLibrary',{mode:'artifacts',errorMessage:code=>code},{
    useEffect:fn=>fn(),queueMicrotask(){},useRef:current=>({current}),
    window:{electronAPI:{deskIde:async request=>{
      calls.push(request);
      if(request.op==='artifacts')return {ok:true,items:[],offset:0,count:0};
      return {ok:false,code:request.op==='reveal'?'APK_MISSING':'APK_CHANGED'};
    }}},
  });
  await view.button('刷新').onClick();view.draw();
  await view.field('IdeLibraryArtifacts').refresh({filter,offset:30});view.draw();
  for(const op of ['compare','reveal']){
    calls.length=0;
    await view.field('IdeLibraryArtifacts').run({op,ids:['missing']});view.draw();
    assert.deepEqual(calls.map(call=>call.op),[op,'artifacts']);
    assert.equal(calls[1].offset,0);
    assert.equal(calls[1].filter,filter);
    assert.ok(view.elements.some(item=>item.props.role==='alert'));
  }
});

test('window focus refresh is debounced, skipped during dialogs and removed with the panel',()=>{
  let refreshes=0,focus,dispose,dialog=false;
  const timers=new Set();
  panel('IdeLibraryArtifacts','IdeLibraryArtifacts',{data:{items:[],count:0},refresh:()=>refreshes++},{
    useEffect:fn=>{dispose=fn();},
    setTimeout:fn=>{timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn),
    document:{querySelector:()=>dialog},
    window:{addEventListener:(type,fn)=>{if(type==='focus')focus=fn;},removeEventListener:()=>{focus=null;}},
  });
  focus();focus();
  assert.equal(timers.size,1);
  for(const fn of timers)fn();
  assert.equal(refreshes,1);
  dialog=true;focus();
  for(const fn of timers)fn();
  assert.equal(refreshes,1);
  dispose();
  assert.equal(timers.size,0);
  assert.equal(focus,null);
});

test('APK selection is ordered, supports bulk deletion and sends only host IDs for compare or reveal',()=>{
  const items=Array.from({length:3},(_,index)=>({id:'item:'+index,root:'C:/project',apk:'file'+index+'.apk',
    variant:'freeDebug',date:1,version:'1',size:100}));
  const view=panel('IdeLibraryArtifacts','IdeLibraryArtifacts',{data:{items,projects:[],offset:0,pageSize:30,count:3}});
  assert.ok(view.button('对比 APK').disabled);
  assert.ok(view.inputs().every(input=>input.type==='checkbox'&&!input.className?.includes('wb-field')));
  for(const index of [2,0]){view.inputs()[index].onChange();view.draw();}
  assert.ok(!view.inputs()[1].disabled);
  view.inputs()[1].onChange();view.draw();
  assert.ok(view.button('对比 APK').disabled);
  view.button('删除所选').onClick();view.draw();
  const request=view.field('IdeCleanup').request;
  assert.equal(request.kind,'apks');
  assert.deepEqual([...request.ids],['item:2','item:0','item:1']);
  view.field('IdeCleanup').close();
  view.inputs()[1].onChange();view.draw();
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

test('the SVN button and context menu use the clicked APK, not the comparison selection',()=>{
  const items=['first','second','missing'].map(id=>({id,root:'C:/project',apk:id+'.apk',variant:'debug',date:1,size:100,
    issue:id==='missing'?'APK_MISSING':undefined}));
  const view=panel('IdeLibraryArtifacts','IdeLibraryArtifacts',{data:{items,count:3,offset:0,pageSize:30}});
  view.inputs()[0].onChange();view.draw();
  const articles=view.elements.filter(e=>e.name==='article');
  let consumed=false;
  articles[1].props.onContextMenu({clientX:50,clientY:20,preventDefault:()=>{consumed=true;}});
  view.draw();
  assert.ok(consumed);
  view.field('SvnMenu').upload();view.draw();
  assert.equal(view.field('IdeSvn').row,items[1]);
  view.field('IdeSvn').close();view.draw();
  assert.ok(view.button('上传到 SVN · missing.apk').disabled);
  view.button('上传到 SVN · first.apk').onClick();view.draw();
  assert.equal(view.field('IdeSvn').row,items[0]);
  assert.equal(view.calls.length,0);
});

test('bulk transfer opens with cross-page APK selection; single row upload stays independent',()=>{
  const row=id=>({id,root:'C:/project',apk:id+'.apk',variant:'mg520Release',size:100,date:1});
  const props={data:{items:[row('A')],count:2,pageSize:1,offset:0}};
  const view=panel('IdeLibraryArtifacts','IdeLibraryArtifacts',props);
  view.inputs()[0].onChange();view.draw();
  props.data={...props.data,items:[row('B')],offset:1};view.draw();
  view.inputs()[0].onChange();view.draw();
  view.button('批量上传 SVN').onClick();view.draw();
  const selected=view.field('IdeSvnBatch').selection;
  assert.deepEqual([...selected].map(row=>row.id),['A','B']);
  assert.equal(view.calls.length,0);
  view.field('IdeSvnBatch').close();view.draw();
  props.running=true;view.draw();
  assert.ok(view.button('批量上传 SVN').disabled);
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
