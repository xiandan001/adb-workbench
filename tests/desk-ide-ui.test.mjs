import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
const source=['IdeRetest','DeskIde'].map(name=>readFileSync(new URL('../src/components/'+name+'.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export default function','function')).join('\n');
const {code}=transformSync('DeskIde.jsx',source,{jsx:{runtime:'classic'}});

function setup(context) {
  const slots=[],requests=[],runs=[],events=[];
  let index,controls,effects,generation=0;
  const slot=value=>{const n=index++;if(!(n in slots))slots[n]=value;return n;};
  const runtime={
    window:{electronAPI:{reproductionList:async()=>({ok:true,sessions:[]}),deskIde:async request=>{
      requests.push(request);
      const result={ok:true,configured:['code'],root:'C:/project'};
      if(request.action==='processes')result.processes=[];
      if(request.action==='check')result.check={api:34,version:'v'+(++generation),installed:true,debuggable:true,pid:'400'};
      if(request.action==='attach')result.debug={pid:400,port:41400,packageName:'com.demo',deviceId:'qa',editor:'code'};
      return result;
    }},dispatchEvent:e=>events.push(e)},
    queueMicrotask,useEffectEvent:fn=>fn,readIdeScene:()=>({}),saveIdeScene:()=>{},localStorage:{getItem:()=>null},isDarkTheme:()=>false,
    CustomEvent:class {constructor(name,data){this.name=name;this.detail=data.detail;}},
    setInterval(){},clearInterval(){},useLocale:()=> 'zh-CN',formatDateTime:String,formatNumber:String,tr:key=>key,
    useRef(current){return slots[slot({current})];},
    useState(initial){const n=slot(typeof initial==='function'?initial():initial);return [slots[n],v=>{slots[n]=typeof v==='function'?v(slots[n]):v;}];},
    useEffect(fn,deps){
      const n=slot(null);
      if(!slots[n]||deps.some((item,i)=>item!==slots[n][i])){slots[n]=deps;effects.push(fn);}
    },
    React:{createElement:(name,props,...children)=>{
      if(typeof name==='function')return name(props);
      if(name==='dialog')props.ref.current={showModal(){},close(){}};
      const row={name,props:props||{},children};
      controls.push(row);return row;
    }},
  };
  for (const key of ['Boxes','History','LayoutGrid','ShieldCheck','IdeLibrary','IdeOverview','IdeHistory','ArrowUpRight','Cpu','FileCode2','FolderOpen','Loader2','RefreshCw','Settings2','X','ChoiceMenu','CodeXml','Unplug','Smartphone','IdeSource','IdeBuild','RotateCcw'])runtime[key]=key;
  const Panel=runInNewContext(code+'\nDeskIdePanel',runtime);
  const snapshots={current:null};
  const draw=()=>{
    index=0;controls=[];effects=[];
    Panel({context,snapshots,close(){},devices:[{id:'qa',status:'device'}],deviceId:'qa',packageName:'com.demo',run:args=>runs.push(args)});
    effects.forEach(fn=>fn());
  };
  draw();
  const settle=async()=>{await new Promise(setImmediate);draw();};
  return {requests,runs,events,settle,has:label=>controls.some(row=>row.children.includes(label)),
    async click(label){
      const target=controls.find(row=>row.name==='button'&&row.children.includes(label));
      assert.ok(target,label);assert.ok(!target.props.disabled,label);
      await target.props.onClick();await settle();
    }};
}

test('IDE panel compares deployment snapshots, delegates attach/detach and returns to exactly the selected task',async()=>{
  const h=setup({destination:{kind:'task',id:'qa-task'}});
  await h.settle();
  await h.click('部署前检查');
  await h.click('再次检查并对比');
  assert.ok(h.has('v1')&&h.has('v2'));
  await h.click('连接调试器');
  assert.equal(h.requests.at(-1).packageName,'com.demo');
  assert.equal(h.requests.at(-1).deviceId,'qa');
  await h.click('停止调试转发');
  assert.deepEqual(h.requests.slice(-2).map(row=>row.action),['detach','processes']);
  await h.click('去测试中心复测');
  assert.equal(h.runs[0].destination.id,'qa-task');
  assert.equal(h.events.length,0);
});

test('an independent developer retest passes the selected device only and never starts a task',async()=>{
  const h=setup({});await h.settle();
  await h.click('部署与复测');
  await h.click('去测试中心复测');
  assert.equal(h.events[0].name,'workbench:studio-task');
  assert.equal(h.events[0].detail.packageName,'com.demo');
  assert.deepEqual(Array.from(h.events[0].detail.deviceIds),['qa']);
  assert.deepEqual(h.requests.map(row=>row.action),['workspace','processes']);
});
