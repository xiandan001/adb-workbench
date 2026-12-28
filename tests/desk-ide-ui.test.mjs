import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
const source=['IdeRetest','IdeBranchDialog','DeskIde'].map(name=>readFileSync(new URL('../src/components/'+name+'.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export default function','function')).join('\n');
const {code}=transformSync('DeskIde.jsx',source,{jsx:{runtime:'classic'}});

function setup(context,git,reply) {
  const slots=[],requests=[],runs=[],events=[],toasts=[];
  let index,controls,effects,generation=0;
  const slot=value=>{const n=index++;if(!(n in slots))slots[n]=value;return n;};
  const runtime={
    window:{electronAPI:{reproductionList:async()=>({ok:true,sessions:[]}),deskIde:async request=>{
      requests.push(request);
      const result={ok:true,configured:['code'],root:'C:/project',git};
      if(request.action==='gitPull')result.pull={from:'a123456',to:'b123456'};
      if(request.action==='processes')result.processes=[];
      if(request.action==='check')result.check={api:34,version:'v'+(++generation),installed:true,debuggable:true,pid:'400'};
      if(request.action==='attach')result.debug={pid:400,port:41400,packageName:'com.demo',deviceId:'qa',editor:'code'};
      return reply?.(request)??result;
    }},dispatchEvent:e=>events.push(e)},
    queueMicrotask,useEffectEvent:fn=>fn,readIdeScene:()=>({}),saveIdeScene:()=>{},localStorage:{getItem:()=>null},isDarkTheme:()=>false,
    CustomEvent:class {constructor(name,data){this.name=name;this.detail=data.detail;}},
    setInterval(){},clearInterval(){},useLocale:()=> 'zh-CN',formatDateTime:String,formatNumber:String,tr:key=>key,
    useMemo(fn){return fn();},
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
  for (const key of ['Check','Globe','Search','ChevronDown','ArrowDownToLine','GitBranch','Boxes','History','LayoutGrid','ShieldCheck','IdeLibrary','IdeOverview','IdeHistory','ArrowUpRight','Cpu','FileCode2','FolderOpen','Loader2','RefreshCw','Settings2','X','ChoiceMenu','CodeXml','Unplug','Smartphone','IdeSource','IdeBuild','RotateCcw'])runtime[key]=key;
  const Panel=runInNewContext(code+'\nDeskIdePanel',runtime);
  const snapshots={current:null};
  const draw=()=>{
    index=0;controls=[];effects=[];
    Panel({context,snapshots,close(){},devices:[{id:'qa',status:'device'}],deviceId:'qa',packageName:'com.demo',run:args=>runs.push(args),
      showToast:message=>toasts.push(message)});
    effects.forEach(fn=>fn());
  };
  draw();
  const settle=async()=>{await new Promise(setImmediate);draw();};
  return {requests,runs,events,settle,toasts,build:()=>controls.find(row=>row.name==='IdeBuild')?.props,
    has:label=>controls.some(row=>row.children.includes(label)),
    button:label=>controls.findLast(row=>row.name==='button'&&(row.children.includes(label)||row.props['aria-label']===label)),
    search:async value=>{
      controls.find(row=>row.name==='input'&&row.props.type==='search').props.onChange({target:{value}});
      await settle();
    },
    async click(label){
      const target=controls.findLast(row=>row.name==='button'&&(row.children.includes(label)||row.props['aria-label']===label||
        row.children.some(child=>child?.children?.includes(label))));
      assert.ok(target,label);assert.ok(!target.props.disabled,label);
      await target.props.onClick();await settle();
    }};
}

test('Git pull is explicit, scoped to the selected repository and hidden for non-Git projects',async()=>{
  const plain=setup({});
  await plain.settle();
  assert.equal(plain.has('拉取最新代码'),false);
  const h=setup({},{branch:'develop_5.3'});
  await h.settle();
  assert.ok(h.has('拉取最新代码')&&h.has('develop_5.3'));
  assert.equal(h.requests.some(r=>r.action==='gitPull'),false);
  await h.click('拉取最新代码');
  assert.equal(h.requests.at(-1).action,'gitPull');
  assert.equal(h.requests.at(-1).root,'C:/project');
});

const branch='develop_5.3',head='1'.repeat(40);
const localOid='2'.repeat(40),remoteOid='3'.repeat(40);
const branchRows={
  current:branch,head,remotes:['origin'],
  local:[{name:branch,oid:head,upstream:'origin/'+branch},{name:'work',oid:localOid,upstream:'origin/dev'}],
  remote:['dev','work','topic/new'].map(name=>({remote:'origin',name,oid:remoteOid})),
};
function branchPanel(reply,rows=branchRows){
  const project={modules:[{path:':app',variants:[{name:'oldDebug'}]}]};
  return setup({destination:{kind:'task',id:'qa'}},{branch},request=>{
    const response=reply?.(request);
    if(response)return response;
    if(request.action==='workspace')return {ok:true,configured:['code'],root:'C:/project',git:{branch},project};
    if(request.action==='gitBranches')return {ok:true,branches:rows};
    if(request.action==='gitSwitch')return {ok:true,configured:['code'],root:'C:/project',git:{branch:request.branch},
      switched:{from:branch,branch:request.branch},project:{modules:[{path:':new',variants:[{name:'newDebug'}]}]}};
  });
}

test('branch switch is lazy, requires confirmation, reuses tracking branch and resets old build context',async()=>{
  const h=branchPanel();
  await h.settle();
  h.build().setSigning('old-key');
  assert.ok(!h.requests.some(r=>r.action==='gitBranches'));
  await h.click('切换分支');
  assert.deepEqual({...h.requests.at(-1)},{action:'gitBranches',root:'C:/project',refresh:false});
  assert.ok(h.button(branch).props.disabled);
  await h.click('远端分支');
  await h.click('origin/dev');
  assert.ok(!h.requests.some(r=>r.action==='gitSwitch'));
  await h.click('切换分支');
  assert.deepEqual({...h.requests.at(-1)},{action:'gitSwitch',root:'C:/project',current:branch,head,branch:'work',remote:'',oid:localOid});
  assert.equal(h.build().variant.name,'newDebug');
  assert.equal(h.build().signing,'');
  assert.deepEqual(h.toasts,['已切换分支 · work']);
  assert.ok(!h.requests.some(r=>['gitPull','build','buildBatch'].includes(r.action)));
});

test('remote refresh is explicit; same-name conflict blocks creation and remote-only target tracks its OID',async()=>{
  const h=branchPanel();await h.settle();
  await h.click('切换分支');await h.click('远端分支');
  await h.click('origin/work');
  assert.ok(h.button('切换分支').props.disabled);
  await h.click('刷新远端');
  assert.deepEqual({...h.requests.at(-1)},{action:'gitBranches',root:'C:/project',refresh:true});
  await h.search('NEW');
  assert.ok(!h.has('origin/dev'));
  await h.click('origin/topic/new');await h.click('创建并切换');
  assert.deepEqual({...h.requests.at(-1)},{action:'gitSwitch',root:'C:/project',current:branch,head,branch:'topic/new',remote:'origin',oid:remoteOid});
  assert.ok(!h.requests.some(r=>r.action==='gitPull'));
});

test('failed remote refresh leaves local choices intact; failed switch or cancel keeps current build settings',async()=>{
  const h=branchPanel(({action,refresh})=>action==='gitSwitch'?{ok:false,code:'GIT_BRANCH_DIRTY'}:
    refresh?{ok:false,code:'GIT_BRANCH_REMOTE'}:null);
  await h.settle();h.build().setSigning('my-key');
  await h.click('切换分支');await h.click('刷新远端');
  assert.ok(h.has('远端刷新失败，请检查网络和仓库权限。'));
  await h.click('work');await h.click('切换分支');
  assert.ok(h.has('切换会覆盖本地修改。请先提交或储藏改动，再重试。'));
  await h.click('取消');
  assert.equal(h.build().signing,'my-key');
  assert.equal(h.build().variant.name,'oldDebug');
  assert.ok(h.has(branch));
  assert.equal(h.requests.filter(r=>r.action==='gitSwitch').length,1);
});

test('large branch lists are paginated and stale choices cannot be reused',async()=>{
  const local=Array.from({length:1000},(_,i)=>({name:'test/'+i,oid:localOid}));
  const h=branchPanel(({action})=>action==='gitSwitch'?{ok:false,code:'GIT_BRANCH_STALE'}:null,
    {...branchRows,local:[...local,branchRows.local[0]]});
  await h.settle();await h.click('切换分支');
  assert.ok(h.has('test/0')&&!h.has('test/40')&&h.button(branch).props.disabled);
  await h.click('下一页');assert.ok(h.has('test/40'));
  await h.search('test/999');await h.click('test/999');await h.click('切换分支');
  assert.ok(h.button('切换分支').props.disabled&&h.has('分支已变化，请刷新后重新选择。'));
});

test('closing branch refresh cancels only that read and ignores late branch results',async()=>{
  const pending=Promise.withResolvers();
  const h=branchPanel(({action,refresh})=>action==='gitBranches'&&refresh?pending.promise:null);
  await h.settle();await h.click('切换分支');
  const reading=h.click('刷新远端');
  await h.settle();await h.click('关闭');
  assert.deepEqual({...h.requests.at(-1)},{action:'gitBranchesCancel',root:'C:/project'});
  pending.resolve({ok:true,branches:branchRows});
  await reading;
  assert.ok(!h.has('远端分支')&&!h.requests.some(r=>['cancel','gitSwitch','gitPull'].includes(r.action)));
});

test('when switching succeeds but discovery fails, re-read the workspace and clear old settings',async()=>{
  let changed=false;
  const h=branchPanel(({action,refresh})=>{
    if(action==='gitSwitch'){changed=true;return {ok:false,code:'GIT_BRANCH_REFRESH'};}
    if(action==='workspace'&&refresh&&changed)return {ok:true,root:'C:/project',git:{branch:'work'},configured:['code']};
  });
  await h.settle();h.build().setSigning('my-key');
  await h.click('切换分支');await h.click('work');await h.click('切换分支');
  assert.deepEqual({...h.requests.at(-1)},{action:'workspace',refresh:true});
  assert.equal(h.build().signing,'');
  assert.equal(h.build().variant,undefined);
  assert.ok(h.has('work')&&h.has('分支已切换，项目识别失败。请重新识别项目。'));
});

const matchText='本次核对未改动本地文件。';
const blockedText='未开始编译。请先核对本地文件差异再重试。';
const differText='本地与远端提交不同。请点击「在 IDE 打开项目」，核对本地修改后在 IDE 中更新。';
const remote=remoteHead=>({ok:true,remoteCheck:{branch,upstream:'origin/'+branch,head,remoteHead}});

test('an explicit up-to-date pull preserves the build, selected project and signing form',async()=>{
  const job={id:'done',ended:1,root:'C:/project',module:':app',variant:'mg520Release'};
  const project={modules:[{path:job.module,variants:[{name:job.variant}]}]};
  const h=setup({buildId:job.id},{branch},({action})=>{
    if(action==='workspace')return {ok:true,root:job.root,git:{branch},configured:['code'],project,job};
    if(action==='gitPull')return {ok:true,pull:{upToDate:true,branch,from:head,to:head,restored:0,cleaned:0}};
  });
  await h.settle();
  await h.click('部署与复测');
  h.build().setSigning('release');
  await h.settle();
  await h.click('拉取最新代码');
  assert.deepEqual(h.toasts,['当前分支已是最新 · '+head.slice(0,9)]);
  assert.ok(!h.has('核对远端')&&!h.has(blockedText));
  assert.equal(h.build().job,job);
  assert.equal(h.build().project,project);
  assert.equal(h.build().signing,'release');
});

test('only a matching commit and an explicit up-to-date flag skip normal pull handling',async()=>{
  for(const pull of [{from:head,to:head},{from:head,to:head.slice(0,-1)+'2',upToDate:true}]){
    const h=setup({},{branch},({action})=>action==='gitPull'?{ok:true,pull}:null);
    await h.settle();
    await h.click('拉取最新代码');
    assert.deepEqual(h.toasts,['已拉取最新代码 · '+pull.to.slice(0,9)]);
  }
});

test('binary difference offers an explicit read-only remote comparison, never a second pull',async()=>{
  const h=setup({},{branch},({action})=>{
    if(action==='gitPull')return {ok:false,code:'GIT_SOURCE_BINARY'};
    if(action==='gitCheckRemote')return remote(head);
    if(action==='project')return {ok:true,configured:['code'],root:'C:/other'};
  });
  await h.settle();
  assert.ok(!h.has('核对远端'));
  await h.click('拉取最新代码');
  assert.ok(h.has('Git 读到的源码与索引存在二进制差异，未清理本地文件。'));
  assert.deepEqual(h.requests.map(r=>r.action),['workspace','gitPull']);
  await h.click('核对远端');
  assert.deepEqual({...h.requests.at(-1)},{action:'gitCheckRemote',root:'C:/project'});
  assert.ok(h.has(matchText)&&h.has(head.slice(0,9))&&h.has('origin/'+branch));
  assert.ok(h.has('当前分支已是最新')&&!h.has(blockedText));
  assert.ok(!h.has('Git 读到的源码与索引存在二进制差异，未清理本地文件。'));
  assert.ok(!h.has(differText)&&h.has('拉取最新代码'));
  await h.click('添加项目');
  assert.ok(!h.has(matchText)&&!h.has('核对远端'));
});

test('matching commits do not resume or disguise a blocked build',async()=>{
  const plan={id:'plan',revision:1,root:'C:/project',module:':app',autoPull:true};
  const h=setup({plan},{branch},({action})=>{
    if(action==='runPlan')return {ok:false,code:'GIT_SOURCE_STATUS'};
    if(action==='gitCheckRemote')return remote(head);
  });
  await h.settle();
  assert.ok(h.has(blockedText));
  await h.click('核对远端');
  assert.ok(h.has(blockedText)&&h.has('当前分支已是最新')&&h.has(matchText));
  assert.ok(!h.has('Git 报告的修改与实际文件差异不一致，未清理本地文件。'));
  assert.deepEqual(h.requests.map(r=>r.action).filter(action=>action!=='processes'),['workspace','runPlan','gitCheckRemote']);
});

test('blocked plan compares full commits, clears a stale result on failure and never resumes the build',async()=>{
  const plan={id:'plan',revision:1,root:'C:/project',module:':app',autoPull:true};
  let checks=0;
  const h=setup({plan},{branch},({action})=>{
    if(action==='runPlan')return {ok:false,code:'GIT_SOURCE_STATUS'};
    if(action==='gitCheckRemote')return ++checks===1?remote(head.slice(0,-1)+'2'):{ok:false,code:'GIT_REMOTE'};
  });
  await h.settle();
  assert.ok(h.has('Git 报告的修改与实际文件差异不一致，未清理本地文件。'));
  assert.equal(checks,0);
  await h.click('核对远端');
  assert.ok(h.has(differText)&&!h.has(matchText));
  await h.click('核对远端');
  assert.ok(!h.has(differText)&&!h.has(head.slice(0,9)));
  assert.ok(h.has('核对远端')&&h.has('上游分支不可访问，请检查网络、权限和分支配置。未执行清理。'));
  assert.deepEqual(h.requests.map(r=>r.action).filter(action=>action!=='processes'),
    ['workspace','runPlan','gitCheckRemote','gitCheckRemote']);
});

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
