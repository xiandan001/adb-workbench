import ChoiceMenu from './ChoiceMenu.jsx';
import { useEffectEvent, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Boxes, Cpu, History, LayoutGrid, ShieldCheck, FileCode2, FolderOpen, Loader2, RefreshCw, Settings2, Smartphone, Unplug } from 'lucide-react';
import { formatNumber, formatDateTime, tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { readIdeScene, saveIdeScene } from '../shared/ideWorkspace.js';
import { watchIdeVerification } from '../shared/ideVerification.js';
import IdeOverview from './IdeOverview.jsx';
import IdeLibrary from './IdeLibrary.jsx';
import IdeHistory from './IdeHistory.jsx';
import IdeSource from './IdeSource.jsx';
import { IdeBuild } from './IdeBuild.jsx';
import IdeRetest from './IdeRetest.jsx';
import './WorkbenchHome.css';
import './WorkbenchTabs.css';
import './DeskIde.css';

const maxLength = 256 * 1024;
const invoke = request => window.electronAPI.deskIde(request);

function planRequest({root,module,id,revision}){
  return {root,module,id,revision};
}

function errorMessage(code) {
  const errors = {
    JOB_MISSING:tr('这条构建记录已过期。'),
    INTERRUPTED:tr('上次构建已中断，请重新编译。'),
    APK_MISSING:tr('找不到 APK 文件。'),
    APK_CHANGED:tr('APK 文件已变化，请重新编译。'),
    PLAN:tr('编译方案格式无效。'),
    PLAN_NAME:tr('请输入 1 至 64 个字符的方案名称。'),
    PLAN_DUPLICATE:tr('当前模块已有同名方案，请更换名称。'),
    PLAN_STALE:tr('方案已变更，请重新打开批量编译。'),
    PLAN_STORAGE:tr('无法读写本地编译方案，请检查文件和可用空间。'),
    PLAN_ENCRYPTION_UNAVAILABLE:tr('本机加密不可用，请取消勾选后保存。'),
    PLAN_ENCRYPTION:tr('无法保存加密密码，请检查本机加密服务。'),
    PLAN_DECRYPT:tr('无法解密已保存的密码，请重新输入。'),
    PLAN_PASSWORD_SCOPE:tr('签名配置已更改，请重新输入密码并保存方案。'),
    PROJECT:tr('请先选择源码项目。'),
    WRAPPER:tr('未找到 Gradle Wrapper，请选择包含 gradlew.bat 的项目根目录。'),
    VARIANT:tr('构建变体已变化，请重新识别项目。'),
    SIGNING:tr('无法使用所选签名或验证签名证书，已停止。请检查项目签名配置。'),
    SIGNING_V1:tr('产物仅含旧版签名，无法核对所选证书。请启用 APK 签名 v2 或 v3。'),
    KEYSTORE:tr('请选择有效的 .jks 或 .keystore 文件。'),
    KEYSTORE_PASSWORD:tr('密钥库密码不正确，或文件已损坏。'),
    KEYSTORE_EMPTY:tr('没有找到可用于签名的私钥条目。'),
    KEYSTORE_TOOLS:tr('请检查本机 JDK 和 Android SDK Build Tools。'),
    EXTERNAL_TOOLS:tr('请检查本机 JDK 和 Android SDK Build Tools。'),
    EXTERNAL_CHANGED:tr('签名文件已变化，请重新选择。'),
    EXTERNAL_SIGN:tr('外部签名失败，请检查别名和密钥密码。'),
    EXTERNAL_OUTPUT:tr('无法保存已签名的 APK，请检查输出目录。'),
    JAVA:tr('请检查项目所需的 Java 版本与 JAVA_HOME。'),
    BUILD:tr('编译失败，请查看构建日志。'),
    APK:tr('未找到本次构建对应的有效 APK。'),
    SPLIT:tr('此变体需要多个 APK，请改用通用 APK 变体。'),
    PACKAGE_MISMATCH:tr('构建产物的包名与所选目标不一致，未安装。'),
    INSTALL:tr('安装失败，请检查签名、可用空间和设备授权。'),
    LAUNCH:tr('未能启动应用，请检查是否有可启动的入口。'),
    SOURCE:tr('无法读取该源码片段。'),
    LOGS:tr('未读取到相关日志。'),
    PROCESS_LIST:tr('未能读取可调试进程，请检查设备授权。'),
    TIMEOUT:tr('操作超时，请检查项目和设备状态。'),
    STACK:tr('没有识别到文件和行号。请粘贴包含文件名:行号的堆栈。'),
    STALE:tr('本地文件或连接已变化，请重新选择。'),
    OFFLINE:tr('请先连接并授权一台 Android 设备。'),
    DEVICE_CHANGED:tr('设备连接已变化，请重新核对目标后重试。'),
    EEXIST:tr('该文件已存在，请另存为新文件。'),
    BUSY:tr('上一个操作尚未结束，请稍后重试。'),
    INVALID:tr('请核对应用包名、项目目录或所选 IDE 程序。'),
    NOT_DEBUGGABLE:tr('请先运行可调试版本，并确认只有一个匹配的主进程。'),
    ATTACH:tr('未能建立临时调试连接，请检查 ADB 和目标进程。'),
    DETACH:tr('连接已变化，请通过 ADB 核对调试端口。'),
  };
  return errors[code] || tr('无法完成此操作，请核对本地文件和设备连接。');
}

function noteFor(report) {
  const { preview,result }=report;
  const rows=[preview.question,result.summary,...result.findings.flatMap(item=>[item.title,item.detail]),...result.nextSteps];
  let note=rows.join('\n\n').slice(0,maxLength);
  for (const entry of preview.entries) {
    if (note.length >= maxLength) break;
    note+=('\n\n'+entry.label+'\n'+entry.text.slice(0,maxLength-note.length)).slice(0,maxLength-note.length);
  }
  return note;
}

function Checks({ current, previous }) {
  const yesNo=value=>value==null?'—':value?tr('是'):tr('否');
  const fields=[
    [tr('系统版本'),value=>'API '+value.api],
    [tr('可用空间'),value=>value.freeMiB==null?'—':formatNumber(value.freeMiB)+' MiB'],
    ...(current.installed===undefined?[]:[
      [tr('已安装'),value=>yesNo(value.installed)],
      [tr('应用版本'),value=>value.version||'—'],
      [tr('允许调试'),value=>yesNo(value.debuggable)],
      [tr('进程'),value=>value.pid||'—'],
    ]),
  ];
  return <div className="rounded-xl bg-[var(--soft)] px-4 py-3">
    <table className="w-full table-fixed text-xs leading-7">
      <thead><tr><th className="text-left font-medium">{tr('检查项')}</th>{previous&&<th>{tr('上次')}</th>}<th>{tr('本次')}</th></tr></thead>
      <tbody>{fields.map(([key,get])=><tr key={key}><td>{key}</td>
        {previous&&<td className="break-all text-center text-[var(--muted)]">{get(previous)}</td>}
        <td className={'break-all text-center '+(previous&&get(previous)!==get(current)?'font-medium text-[var(--accent)]':'')}>{get(current)}</td>
      </tr>)}</tbody>
    </table>
    {current.installed!==undefined&&<small className="mt-2 block leading-5">{current.debuggable&&current.pid
      ? tr('打开项目后，在 IDE 的附加调试器中选择上方进程。')
      : current.debuggable===false?tr('当前安装包未开启调试，请先部署调试版本。')
      : tr('调试前请确认目标应用已安装并正在运行。')}</small>}
  </div>;
}

function DeskIdePanel({ context, active=true, theme, run, showToast, devices=[], deviceId:initialDevice, packageName, close, snapshots }) {
  const node=useRef(null),ticket=useRef(null);
  const [config,setConfig]=useState({root:'',configured:[]});
  const [editor,setEditor]=useState(()=>localStorage.getItem('desk.ide')==='studio'?'studio':'code');
  const [scene]=useState(()=>readIdeScene());
  const [tab,setTab]=useState(context.buildId?'history':context.destination?.kind==='task'||context.plan||context.traceId?'device':
    context.text||context.report||context.destination?'source':'overview');
  const [selected,setSelected]=useState(context.buildId||'');
  const [initialPlan,setInitialPlan]=useState(null);
  const [plan,setPlan]=useState(null);
  const activeRef=useRef(active);
  useEffect(()=>{activeRef.current=active;},[active]);
  const [text,setText]=useState(()=>context.report?noteFor(context.report):context.text?.slice(0,maxLength)||'');
  const [locations,setLocations]=useState(null),[snippet,setSnippet]=useState(null);
  const [chosen,pick]=useState({}),[job,setJob]=useState(null);
  const [batch,setBatch]=useState(false);
  const [signing,selectSigning]=useState('');
  const [external,setExternal]=useState(null);
  const fileToken=external?.token;
  useEffect(()=>()=>{if(fileToken)void invoke({action:'releaseKey',token:fileToken}).catch(()=>{});},[fileToken]);
  const storeInput=useRef(null),keyInput=useRef(null);
  const setSigning=value=>{setExternal(null);selectSigning(value);setError('');};
  const [deviceId,setDevice]=useState(context.deviceId||initialDevice||devices.find(row=>row.status==='device'&&!row.id.startsWith('hdc:'))?.id||'');
  const [manual,setManual]=useState(null),[processes,setProcesses]=useState([]);
  const [results,setResults]=useState(null);
  const [busy,setBusy]=useState('status'),[error,setError]=useState('');
  const module=config.project?.modules.find(item=>item.path===chosen.path)||config.project?.modules[0];
  const variant=module?.variants.find(item=>item.name===chosen.name)||module?.variants.find(item=>/debug$/i.test(item.name))||module?.variants[0];
  const device=devices.find(row=>row.id===deviceId&&row.status==='device');
  const automatic=variant?.packageName||(context.deviceId===deviceId&&context.packageName)||(initialDevice===deviceId&&packageName)
    ||(processes.length===1&&processes[0].packageName)||'';
  const application=(manual??automatic).trim();
  const process=processes.find(row=>row.packageName===application);
  const target=[deviceId,application].join('\n');
  const locked=!!busy;
  const running=job&&!job.ended;
  const edit=value=>{setText(value);setLocations(null);setSnippet(null);setError('');};
  const changeVariant=value=>{pick(value);setSigning('');setManual(null);setInitialPlan(null);setPlan(null);};
  const switchBatch=enabled=>{setBatch(enabled);setSigning('');setInitialPlan(null);setPlan(null);};
  const jobId=running?job.id:'';
  const configured=config.configured.includes(editor);
  useEffect(()=>{
    if(!active||deviceId||busy||running||config.debug)return;
    const first=devices.find(row=>row.status==='device'&&!row.id.startsWith('hdc:'));
    if(first)setDevice(first.id);
  },[active,deviceId,devices,busy,running,config.debug]);
  const restoreDevice=useEffectEvent(savedId=>{
    if(devices.some(d=>d.id===savedId&&d.status==='device'))setDevice(savedId);
  });
  const launchRequested=useEffectEvent((...args)=>executePlan(...args));

  useEffect(()=>{
    const id=ticket.current=Symbol();
    const history=context.destination?.kind==='history'?context.destination.id:'';
    let started=false;
    queueMicrotask(async()=>{
      if(ticket.current!==id)return;
      started=true;
      try{
        const [status,record]=await Promise.all([invoke({action:'workspace',buildId:context.buildId}),
          history?window.electronAPI.aiWorkspaceHistoryLoad({id:history}):null]);
        if(ticket.current!==id)return;
        if(!status.ok)setError(errorMessage(status.code));
        else {
          setConfig(status);
          if(status.debug){setDevice(status.debug.deviceId);setManual(status.debug.packageName);}
          setEditor(current=>status.projects?.[0]?.editor||(status.configured.length===1?status.configured[0]:current));
          const resume=!context.buildId&&!context.traceId&&!context.plan&&!context.text&&!context.report&&!context.destination&&!status.debug;
          if(resume&&scene.root===status.root&&scene.tab){
            setTab(scene.tab);
            restoreDevice(scene.deviceId);
            const saved=status.project?.modules.find(m=>m.path===scene.module);
            if(saved){
              pick({path:saved.path,name:scene.variant});
              if(scene.batch&&(!status.job||status.job.ended)){
                if(scene.plan?.id){
                  const found=await invoke({action:'loadPlan',root:status.root,module:saved.path,id:scene.plan.id,revision:scene.plan.revision});
                  if(ticket.current!==id)return;
                  if(found.ok){setConfig({...status,project:found.project});setInitialPlan(found.plan);setPlan(scene.plan);}
                  else setError(errorMessage(found.code));
                }
                setBatch(true);
              }
            }
          }
          if(status.job&&(!status.job.ended||context.buildId)){
            const j=status.job;
            setJob(j);
            if(j.items&&(context.buildId||!j.ended))setBatch(true);
            if(j.root===status.root&&(context.buildId||!j.ended)){
              pick({path:j.module,name:j.variant});
              if(j.deviceId)setDevice(j.deviceId);
            }
          }
          if(!context.buildId&&(status.debug||status.job&&!status.job.ended)&&!history&&!context.text&&!context.report)setTab('device');
          if(context.plan||context.retry&&status.job){
            const request=context.plan?{action:'runPlan',...planRequest(context.plan)}:{action:'retry',id:status.job.id};
            await launchRequested(request,context.plan||status.job,id,status.root);
          }
        }
        if(record?.report)setText(noteFor(record.report));
        else if(history)setError(tr('无法读取此分析记录。'));
      }catch{if(ticket.current===id)setError(errorMessage());}
      finally{if(ticket.current===id)setBusy('');}
    });
    return ()=>{
      ticket.current=null;
      if(started)void invoke({action:'cancel'}).catch(()=>{});
    };
  },[context,scene]);

  useEffect(()=>{
    if(active&&busy!=='status'&&config.ok)saveIdeScene({
      root:config.root,tab,deviceId,module:module?.path,variant:variant?.name,batch,plan,
    });
  },[active,busy,config.ok,config.root,tab,deviceId,module?.path,variant?.name,batch,plan]);

  useEffect(()=>{
    if(!jobId||!activeRef.current||tab==='history'&&jobId===selected)return;
    let active=true,reading=false,revision;
    const timer=setInterval(async()=>{
      if(reading)return;
      reading=true;
      try{
        const response=await invoke({action:'job',id:jobId,revision});
        if(!active||!response.ok||response.unchanged)return;
        revision=response.job?.revision;
        setJob(response.job);
        if(response.job?.ended&&response.job.deploy&&response.job.result?.packageName)
          setManual(response.job.result.packageName);
      }catch{if(active)setError(errorMessage());}
      finally{reading=false;}
    },450);
    return ()=>{active=false;clearInterval(timer);};
  },[jobId,active,tab,selected]);

  useEffect(()=>{
    if(!config.debug||busy||!activeRef.current)return;
    let active=true;
    const timer=setInterval(()=>{
      void invoke({action:'status'}).then(status=>{
        if(active&&status.ok)setConfig(status);
      }).catch(()=>{});
    },3000);
    return ()=>{active=false;clearInterval(timer);};
  },[config.debug,busy,active]);

  function go(next,id=''){
    setSelected(id);setTab(next);setError('');
    node.current?.closest?.('main')?.scrollTo(0,0);
  }

  async function executePlan(request,row,id,currentRoot){
    if(row.root!==currentRoot){
      const next=await invoke({action:'selectProject',root:row.root});
      if(id!==ticket.current)return;
      if(!next.ok)throw Error(errorMessage(next.code));
      setEditor(current=>next.projects?.[0]?.editor||current);
      setConfig(next);setJob(null);changeVariant({});setLocations(null);setSnippet(null);
    }
    const result=await invoke(request);
    if(id!==ticket.current||result.cancelled)return;
    if(!result.ok)throw Error(errorMessage(result.code));
    setConfig(result);setResults(null);
    setJob(result.job||null);changeVariant({path:row.module});switchBatch(true);
    if(result.prepare){
      setInitialPlan(result.prepare);
      if(result.prepare.id)setPlan({id:result.prepare.id,revision:result.prepare.revision});
      go('device');
    }else if(result.job){
      if(request.action==='runPlan')setPlan({id:request.id,revision:request.revision});
      go('history',result.job.id);
    }
  }

  async function diagnose(row,wantAI,owner){
    if(owner.root!==config.root){
      setBusy('selectProject');
      try{
        const next=await invoke({action:'selectProject',root:owner.root});
        if(!next.ok){setError(errorMessage(next.code));return;}
        setConfig(next);setJob(null);switchBatch(false);changeVariant({path:owner.module,name:row.variant});
      }catch{setError(errorMessage('PROJECT'));return;}
      finally{setBusy('');}
    }
    const log=[row.variant,...row.lines].filter(Boolean).join('\n').slice(-maxLength);
    edit(log);
    if(!wantAI){go('source');return apply('find',log);}
    setBusy('ai');
    let related;
    try{
      const found=await invoke({action:'find',text:log});
      if(found.ok&&!found.partial&&found.matches?.length===1){
        const result=await invoke({action:'snippet',token:found.matches[0].token});
        if(result.ok)related=result.snippet;
      }
    }catch{/* The log remains usable without a matching source file. */}
    if(ticket.current)await analyze(log,related,row.packageName,owner.deviceId);
  }

  async function analyze(input,related,targetApp=application,targetDevice=deviceId){
    const content=typeof input==='string'?input:text;
    const chosenSource=typeof input==='string'?related:snippet;
    setBusy('ai');setError('');
    try{
      const source=chosenSource?[chosenSource.file+':'+chosenSource.line,chosenSource.text].join('\n'):'';
      const result=await window.electronAPI.aiHandoffCreate({view:{
        origin:'selected-text',title:tr('开发调试工作区'),deviceId:targetDevice,
        text:[targetApp,source,content].filter(Boolean).join('\n\n'),
        truncated:!!chosenSource||content.length>=maxLength,
        question:tr('结合所选源码和日志，指出异常位置、可能原因、修复建议及复测步骤。区分证据与推测。'),
      }});
      if(!result?.ok)throw Error(result?.error||tr('证据读取失败。'));
    }catch(e){setError(e.message);}
    finally{setBusy('');}
  }

  async function readAliases(id,storePassword){
    if(!storePassword){setError(tr('请填写密钥库密码。'));return;}
    const response=await invoke({action:'keyAliases',token:external.token,storePassword});
    if(id!==ticket.current)return;
    if(!response.ok){setError(errorMessage(response.code));return;}
    const aliases=response.aliases;
    const alias=aliases.length===1?aliases[0]:'';
    setExternal({...external,aliases,alias});
    return alias;
  }

  async function submitBatch(items,planRef){
    const id=ticket.current=Symbol();
    const result=await invoke({action:'buildBatch',root:config.root,module:module.path,items,...planRef});
    if(id!==ticket.current||result.cancelled)return;
    if(!result.ok||!result.job)throw Error(errorMessage(result.code));
    setInitialPlan(null);setJob(result.job);setResults(null);setError('');
  }

  async function apply(action, token, verification) {
    if(action==='history')return go('history',token);
    if(locked)return;
    setBusy(action);setError('');
    const id=ticket.current=Symbol();
    try {
      if(action==='runPlan'||action==='retry'){
        const request=action==='runPlan'?planRequest(token):{id:token.id,variant:token.variant};
        return await executePlan({...request,action},token,id,config.root);
      }
      const request={action,editor,token,inspect:true};
      if(action==='selectProject')request.root=token;
      if(action==='find'||action==='note')request.text=action==='find'&&typeof token==='string'?token:text;
      if(['check','attach','logs','processes'].includes(action))Object.assign(request,{deviceId,packageName:application});
      if(action==='attach')request.pid=process?.pid;
      if(action==='workspace')request.refresh=true;
      if(action==='keyAliases')return await readAliases(id,storeInput.current?.value);
      if(action==='build'){
        Object.assign(request,{root:config.root,module:module.path,variant:variant.name,
          packageName:variant.packageName||'',deviceId,deploy:token,signingConfig:signing});
        if(external){
          const storePassword=storeInput.current?.value;
          if(!storePassword){setError(tr('请填写密钥库密码。'));return;}
          const keyPassword=keyInput.current?.value;
          if(keyPassword===''){setError(tr('请填写密钥密码。'));return;}
          const alias=external.aliases.length?external.alias:await readAliases(id,storePassword);
          if(alias==='')setError(tr('选择密钥别名'));
          if(!alias||ticket.current!==id)return;
          request.externalSigning={token:external.token,alias,storePassword,keyPassword};
        }
      }
      if(action==='stopBuild'||action==='reveal')request.id=token?.id||job.id;
      if(action==='reveal'&&token)request.variant=token.variant||token;
      const value=await invoke(request);
      if(id!==ticket.current||value.cancelled)return;
      if(!value.ok){setError(errorMessage(value.code));return;}
      if(action==='keyFile'){
        selectSigning('');
        setExternal({...value.keystore,aliases:[],alias:''});
      }
      if(value.root!==undefined)setConfig(value);
      if(value.job){setJob(value.job);setResults(null);}
      if(action==='build'&&value.job)setSigning('');
      if(verification&&value.job)void watchIdeVerification(value.job,verification,{showToast,onStart:(session,issueId)=>{
        if(ticket.current!==id||!activeRef.current)return;
        run({destination:{kind:'reproduction',id:session.id,deviceId:session.deviceId,packageName:application,projectName:config.project?.name,issueId}});
      }});
      if(['project','workspace','selectProject'].includes(action)){
        changeVariant({});setLocations(null);setSnippet(null);
        if(action!=='workspace'){setJob(null);setBatch(false);go('device');}
        setEditor(value.projects?.[0]?.editor||(value.configured.length===1?value.configured[0]:editor));
      }
      if(action==='logs')edit(value.text);
      if(action==='processes'){
        setProcesses(value.processes);
        if(value.processes.length===1&&!application)setManual(value.processes[0].packageName);
      }
      if(action==='find'){setLocations(value);setSnippet(null);}
      const unique=action==='find'&&value.matches?.length===1&&!value.partial;
      if(unique||action==='open'){
        const ref=unique?value.matches[0].token:token;
        const preview=await invoke({action:'snippet',token:ref});
        if(id!==ticket.current)return;
        setSnippet(preview.ok?{...preview.snippet,token:ref}:null);
        if(!preview.ok)setError(errorMessage(preview.code));
        if(unique){
          const opened=await invoke({action:'open',editor,token:ref});
          if(id!==ticket.current||opened.cancelled)return;
          if(!opened.ok){setError(errorMessage(opened.code));return;}
          setConfig(opened);
        }
      }
      if(value.check){
        const previous=snapshots.current?.target===target?snapshots.current.current:null;
        const updated={target,current:value.check,previous};
        snapshots.current=updated;setResults(updated);
      } else if(value.started||unique)showToast?.(tr('已请求 IDE 打开。'));
    } catch(e) { if(id===ticket.current)setError(e.message||errorMessage()); }
    finally { if(id===ticket.current)setBusy(''); }
  }

  function retest() {
    close();
    if(context.destination?.kind==='task') return run({destination:context.destination});
    if(!deviceId)return run({action:'tab:tasks'});
    window.dispatchEvent(new CustomEvent('workbench:studio-task',{detail:{deviceIds:[deviceId],packageName:application}}));
  }

  const candidates=devices.filter(row=>row.status==='device'&&!row.id.startsWith('hdc:'));
  const online=candidates.some(row=>row.id===deviceId);
  const debug=config.debug;
  const ready=busy!=='status';
  useEffect(()=>{
    if(!active||!ready||tab!=='device'||!online||running||debug)return;
    let current=true;
    invoke({action:'processes',deviceId}).then(response=>{
      if(current&&response.ok)setProcesses(response.processes);
    }).catch(()=>{});
    return ()=>{current=false;};
  },[active,ready,tab,online,deviceId,running,debug]);
  const connection=debug&&({
    waiting:tr('等待 IDE 连接'),connected:tr('调试端口已连接'),disconnected:tr('调试器已断开'),
  })[debug.connection];
  const dark=isDarkTheme(theme);
  return <section ref={node} className="wb-desk ide-workspace" data-dark={dark} aria-label={tr('开发调试工作区')}>
    <div className="ide-frame">
      <nav className="dev-tabs workbench-tabs" data-dark={dark}>
        {[
          ['overview',tr('概览'),LayoutGrid],['device',tr('部署与复测'),Cpu],['source',tr('定位源码'),FileCode2],
          ['history',tr('构建历史'),History],['artifacts',tr('产物中心'),Boxes],['signatures',tr('签名管理'),ShieldCheck],
        ].map(([key,label,Icon])=><button key={key} aria-pressed={tab===key} onClick={()=>go(key)}>
          {Icon&&<Icon/>}{label}{key==='device'&&running&&<span>{job.progress}%</span>}
        </button>)}
        {locked&&<Loader2 role="status" aria-label={tr('处理中…')} className="animate-spin"/>}
      </nav>
      <div className="ide-body">
        <aside>
          <label>{tr('开发工具')}
            <ChoiceMenu compact={false} disabled={locked||!!debug} aria-label={tr('开发工具')} value={editor}
              onChange={event=>{setEditor(event.target.value);localStorage.setItem('desk.ide',event.target.value);if(config.root)void invoke({action:'preferEditor',root:config.root,editor:event.target.value}).catch(()=>{});}}>
              <option value="code">{tr('VS Code')}</option><option value="studio">{tr('Android Studio')}</option>
            </ChoiceMenu>
          </label>
          <div className="ide-section-head">
            <small className={configured?'ide-ok':''}>{busy==='status'?tr('正在识别…'):configured?tr('已识别'):tr('未配置')}</small>
            <button className="ide-link" disabled={locked||!!debug} onClick={()=>apply('editor')}>
              <Settings2/>{configured?tr('重新选择'):tr('选择程序')}</button>
          </div>
          <hr/>
          <div className="ide-section-head">
            <strong>{tr('源码项目')}</strong>
            <button disabled={locked||!!running} className="ide-link" title={tr('重新识别')} aria-label={tr('重新识别')} onClick={()=>apply('workspace')}><RefreshCw/></button>
          </div>
          <button className="ide-root" disabled={locked||!!running||!!debug} onClick={()=>apply('project')} title={config.root}>
            <FolderOpen/><span className="ide-truncate">{config.root?tr('添加项目'):tr('选择源码项目')}</span>
          </button>
          {config.projects?.length>0&&<ChoiceMenu compact={false} aria-label={tr('切换项目')} value={config.root} disabled={locked||!!running||!!debug}
            onChange={e=>apply('selectProject',e.target.value)}>
            {config.projects.map(row=><option value={row.root} key={row.root}>{row.name}</option>)}
          </ChoiceMenu>}
          {config.root&&<small className="ide-path" dir="auto">{config.root}</small>}
          <button className="ide-external" disabled={locked||!config.root} onClick={()=>apply('debug')}>
            {tr('在 IDE 打开项目')}<ArrowUpRight/>
          </button>
          <hr/>
          <label><span className="ide-label"><Smartphone/>{tr('目标设备')}</span>
            <ChoiceMenu compact={false} aria-label={tr('目标设备')} value={deviceId} disabled={locked||!!running||!!debug||!candidates.length}
              onChange={e=>{setDevice(e.target.value);setSigning('');setManual(null);setProcesses([]);setResults(null);}}>
              {!online&&<option value={deviceId}>{deviceId?deviceId+' · '+tr('离线'):tr('请选择在线设备')}</option>}
              {candidates.map(row=><option key={row.id} value={row.id}>{row.model||row.id} · {row.id}</option>)}
            </ChoiceMenu>
          </label>
          {!online&&<small>{tr('请先连接并授权一台 Android 设备。')}</small>}
        </aside>
        <div className="ide-view">
          {tab==='overview'&&ready&&<IdeOverview {...{active,device,apply,locked,go}} root={config.root} currentPackage={packageName}/>}
          {tab==='history'&&ready&&<IdeHistory onJob={setJob} {...{active,selected,setSelected,locked,errorMessage,diagnose}}
            handle={(action,row,name)=>apply(action,{id:row.id,root:row.root,module:row.module,variant:name})}/>}
          {['artifacts','signatures'].includes(tab)&&active&&ready&&<IdeLibrary key={tab+config.root} mode={tab} root={config.root}
            {...{locked,running,errorMessage}} onPending={yes=>setBusy(yes?'library':'')}
            onSelect={({signingConfig,external,modulePath})=>{
              switchBatch(false);if(modulePath&&modulePath!==module?.path)changeVariant({path:modulePath});setSigning(signingConfig||'');setExternal(external||null);go('device');
            }}/>}
          {error&&<p role="alert" className="ide-error">{error}</p>}
          {tab==='source'&&<IdeSource {...{text,edit,locations,snippet,locked,apply,analyze}} deviceId={online?deviceId:''} title={context.title}/>}
          {(tab==='device'||batch)&&
            <IdeBuild isDark={dark} {...{module,variant,job,apply,locked,errorMessage,signing,setSigning,external,setExternal,storeInput,keyInput,batch,switchBatch,submitBatch,initialPlan,setPlan}}
              root={config.root} refreshProject={project=>setConfig(previous=>({...previous,project}))}
              hidden={tab!=='device'} onPending={pending=>setBusy(pending?'batch':'')} onReset={()=>setJob(null)} pick={changeVariant} project={config.project}
              deviceId={online?deviceId:''} inspectError={value=>{edit(value);setTab('source');}}/>
          }
          {tab==='device'&&!batch&&<>
            <section className="ide-device">
              <div className="ide-section-head">
                <h3>{tr('应用调试')}</h3>
                <button className="ide-link" disabled={!online||locked} onClick={()=>apply('processes')}><RefreshCw/>{tr('刷新进程')}</button>
              </div>
              {processes.length>0&&<ChoiceMenu compact={false} aria-label={tr('可调试进程')} value={process?.packageName||''}
                disabled={locked||!!debug} onChange={e=>setManual(e.target.value)}>
                <option value="">{process?tr('应用包名（可选）'):tr('选择可调试进程')}</option>
                {processes.map(p=><option key={p.pid} value={p.packageName}>{p.packageName+' · PID '+p.pid}</option>)}
              </ChoiceMenu>}
              {!process&&<input className="wb-field" aria-label={tr('应用包名')} value={manual??automatic} disabled={locked||!!debug} onChange={event=>setManual(event.target.value)}
                placeholder={tr('应用包名（可选）')}/>}
              <div className="ide-buttons">
                <button type="button" disabled={!online||locked} onClick={()=>apply('check')}>
                  <RefreshCw/>{results?.target===target?tr('再次检查并对比'):tr('部署前检查')}</button>
                {!debug&&<button disabled={locked||!!running||!online||!application||!config.root} onClick={()=>apply('attach')}>
                  <Cpu/>{tr('连接调试器')}</button>}
              </div>
              {results?.target===target?<Checks current={results.current} previous={results.previous}/>:
                job?.deviceId===deviceId&&job?.result?.current&&job.result.packageName===application&&
                  <Checks current={job.result.current} previous={job.result.previous}/>}
              {debug&&<div className="ide-box">
                <strong>{connection||tr('连接状态未知')}</strong>
                <code>{debug.packageName+' · PID '+debug.pid+' · 127.0.0.1:'+debug.port}</code>
                <small>{debug.editor==='studio'?tr('在运行配置中选择 Veylo 并启动调试。'):tr('在临时工作区选择 Veylo，按 F5 连接 Java 调试器。')}</small>
                <small>{tr('调试连接有效至 {0}',{0:formatDateTime(debug.expiresAt)})}</small>
                <button type="button" disabled={locked} onClick={()=>apply('detach')}><Unplug/>{tr('停止调试转发')}</button>
              </div>}
            </section>
            <IdeRetest key={deviceId} projectName={config.project?.name}
              verify={!batch&&config.project?.wrapper&&application&&variant?.packageName===application?plan=>apply('build',true,plan):undefined} {...{context,device,application,run,close,retest,showToast}} locked={locked||!!running}/>
          </>}
        </div>
      </div>
    </div>
  </section>;
}

const initialContext={};
export default function DeskIde({context=initialContext,...props}) {
  useLocale();
  const snapshots=useRef(null);
  return <DeskIdePanel {...props} context={context} snapshots={snapshots}/>;
}
