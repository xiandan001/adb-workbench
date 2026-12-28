import ChoiceMenu from './ChoiceMenu.jsx';
import { useEffectEvent, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, GitBranch, ChevronDown, ArrowUpRight, Boxes, Cpu, History, LayoutGrid, ShieldCheck, FileCode2, FolderOpen, Loader2, RefreshCw, Settings2, Smartphone, Unplug } from 'lucide-react';
import { formatNumber, formatDateTime, tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { Appearance } from '../shared/appearance.js';
import { readIdeScene, saveIdeScene } from '../shared/ideWorkspace.js';
import { watchIdeVerification } from '../shared/ideVerification.js';
import IdeOverview from './IdeOverview.jsx';
import IdeLibrary from './IdeLibrary.jsx';
import IdeHistory from './IdeHistory.jsx';
import IdeSource from './IdeSource.jsx';
import { IdeBuild } from './IdeBuild.jsx';
import IdeRetest from './IdeRetest.jsx';
import IdeBranchDialog from './IdeBranchDialog.jsx';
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
    GIT_BRANCH_INVALID:tr('分支名称无效，请重新选择。'),
    GIT_BRANCH_STALE:tr('分支已变化，请刷新后重新选择。'),
    GIT_BRANCH_EXISTS:tr('同名本地分支已存在，但未跟踪此远端分支。请在本地列表选择分支。'),
    GIT_BRANCH_IN_USE:tr('其他工作区正在使用该分支，请先在那里切换分支。'),
    GIT_BRANCH_DIRTY:tr('切换会覆盖本地修改。请先提交或储藏改动，再重试。'),
    GIT_BRANCH_REFRESH:tr('分支已切换，项目识别失败。请重新识别项目。'),
    GIT_SWITCH:tr('切换失败，请在 IDE 中检查仓库状态。'),
    GIT_BRANCH_REMOTE:tr('远端刷新失败，请检查网络和仓库权限。'),
    GIT_BRANCH_LIMIT:tr('分支数量过多，请在 IDE 中切换。'),
    GIT_SOURCE_EOL:tr('检测到仅有 CRLF 与 LF 行尾差异，未清理。请在 IDE 中将行尾与仓库保持一致后重试。'),
    GIT_SOURCE_BINARY:tr('Git 读到的源码与索引存在二进制差异，未清理本地文件。'),
    GIT_SOURCE_STATUS:tr('Git 报告的修改与实际文件差异不一致，未清理本地文件。'),
    GIT_SOURCE_BULK:tr('同一类型的全部源码均显示修改，复核未通过。未清理，请在 Git Bash 核对这些文件。'),
    GIT_SOURCE_CHECK:tr('Git 无法完成文件差异检查。未清理，请检查项目读取权限后重试。'),
    GIT_SOURCE_VIEW:tr('Git 检测到异常的源码差异，可能与文件读取权限或编码有关。未清理，请先用 Git Bash 核对。'),
    GIT_AUTO_DIRTY:tr('存在本地修改或未跟踪文件，未开始编译。请先提交或储藏这些改动，或取消勾选「编译前自动拉取最新代码」后重试。'),
    GIT_KEEP_FAILED:tr('保留修改并拉取未完成。请在 IDE 中检查分支是否已分叉、本地修改是否与更新冲突，并确认网络连接正常。'),
    GIT_AUTO_AUTH:tr('Git 拉取认证失败，请检查仓库访问权限。未开始编译。'),
    GIT_AUTO_NETWORK:tr('无法连接 Git 上游，请检查网络和远端地址。未开始编译。'),
    GIT_AUTO_TIMEOUT:tr('Git 操作超时，请检查仓库状态后重试。未开始编译。'),
    GIT_AUTO_PULL:tr('自动拉取失败，未开始编译。请在 Git 中检查当前分支与上游。'),
    GIT_UNAVAILABLE:tr('未找到 Git 命令行，请安装 Git 并检查 PATH。'),
    GIT_NOT_ROOT:tr('请选择 Git 工作区的根目录，未执行清理。'),
    GIT_UPSTREAM:tr('当前分支没有可用的上游，请先切换到已关联远程的分支。'),
    GIT_STAGED:tr('存在已暂存的修改，请先提交或暂存到储藏区。未执行清理。'),
    GIT_BUSY:tr('仓库正在合并、变基或被占用，请先在 IDE 中处理。'),
    GIT_REMOTE:tr('上游分支不可访问，请检查网络、权限和分支配置。未执行清理。'),
    GIT_CHECK:tr('无法核对工作区状态，未执行清理。'),
    GIT_LIMIT:tr('变更过多，无法完整预览。请先在 IDE 中处理。'),
    GIT_CHANGED:tr('分支或文件已发生变化，未清理。请重新检查。'),
    GIT_CHECKOUT:tr('还原修改失败，已停止，未执行清理和拉取。'),
    GIT_AFTER_CHECKOUT:tr('还原后清理范围发生变化，已停止。请核对工作区后重试。'),
    GIT_CLEAN:tr('清理未完成，已停止拉取。请检查文件占用和权限。'),
    GIT_CONFLICT:tr('变基遇到冲突，请在 IDE 中解决冲突或中止变基。'),
    GIT_PULL:tr('工作区已清理，但拉取未完成。请检查网络、仓库权限和 Git 状态。'),
    GIT_REFRESH:tr('已完成拉取，但项目识别失败，请重新识别。'),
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
    SOURCE_ENCODING:tr('源码读取异常'),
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

const needsRemoteCheck=code=>code==='GIT_SOURCE_BINARY'||code==='GIT_SOURCE_STATUS'||code==='GIT_SOURCE_VIEW';

function GitNotice({issue,checking,disabled,onCheck}){
  const remote=issue.remoteCheck;
  const matched=remote&&remote.head===remote.remoteHead;
  return <div className="ide-box mt-4">
    <div className="ide-section-head">
      {matched?<strong role="status" className="ide-ok">{tr('当前分支已是最新')}</strong>
        :<strong role="alert" className="text-amber-700 dark:text-amber-300">{errorMessage(issue.code)}</strong>}
      <button className="ide-link" type="button" disabled={disabled} aria-busy={checking} onClick={onCheck}>
        {checking?<Loader2 className="animate-spin"/>:<GitBranch/>}{checking?tr('正在核对…'):tr('核对远端')}
      </button>
    </div>
    {issue.failure&&<p role="alert">{errorMessage(issue.failure)}</p>}
    {remote&&<div role="status" className="grid gap-2">
      <div className="ide-buttons text-[var(--muted)]">
        <span>{tr('本地提交')} · {remote.branch} <code title={remote.head}>{remote.head.slice(0,9)}</code></span>
        <span>{tr('远端提交')} · {remote.upstream} <code title={remote.remoteHead}>{remote.remoteHead.slice(0,9)}</code></span>
      </div>
      {matched
        ?tr('本次核对未改动本地文件。')
        :tr('本地与远端提交不同。请点击「在 IDE 打开项目」，核对本地修改后在 IDE 中更新。')}
    </div>}
    {issue.buildBlocked&&<strong>{tr('未开始编译。请先核对本地文件差异再重试。')}</strong>}
  </div>;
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
  const [projectEpoch,refreshViews]=useState(0);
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
  const [branches,setBranches]=useState(null);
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
  const requestedFrame=useRef(context.logFrame&&context.text);
  const locateRequested=useEffectEvent(value=>apply('find',value));
  useEffect(()=>{
    if(!active||locked||!requestedFrame.current)return;
    const frame=requestedFrame.current;
    requestedFrame.current=null;
    if(frame===text&&config.root&&configured&&!running)void locateRequested(frame);
  },[active,locked,text,config.root,configured,running]);

  useEffect(()=>{
    const id=ticket.current=Symbol();
    const history=context.destination?.kind==='history'?context.destination.id:'';
    let started=false;
    queueMicrotask(async()=>{
      if(ticket.current!==id)return;
      started=true;
      setError('');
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
    if(row.autoPull)setBusy('gitPull');
    const result=await invoke(request);
    if(id!==ticket.current||result.cancelled)return;
    if(result.pulled){setLocations(null);setSnippet(null);snapshots.current=null;}
    if(!result.ok){
      setError(needsRemoteCheck(result.code)?{code:result.code,root:row.root,buildBlocked:true}:errorMessage(result.code));
      return;
    }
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
    const at=row.problem?.file&&row.problem.line ? row.problem.file+':'+row.problem.line : '';
    const log=!wantAI && at ? at : [row.variant,at,row.problem?.message,...(row.lines||[])].filter(Boolean).join('\n').slice(0,maxLength);
    edit(log);
    if(!wantAI){go('source');return apply('find',log,{root:owner.root});}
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
    setError('');
    if(planRef?.autoPull)setBusy('gitPull');
    const result=await invoke({action:'buildBatch',root:config.root,module:module.path,items,...planRef});
    if(id!==ticket.current||result.cancelled)return;
    if(!result.ok&&needsRemoteCheck(result.code)){setError({code:result.code,root:config.root,buildBlocked:true});return;}
    if(!result.ok||!result.job)throw Error(errorMessage(result.code));
    if(result.pulled){
      setConfig(result);
      setLocations(null);setSnippet(null);snapshots.current=null;
    }
    setInitialPlan(null);setJob(result.job);setResults(null);setError('');
  }

  async function apply(action, token, verification) {
    if(action==='history')return go('history',token);
    if(locked)return;
    setBusy(action);
    const id=ticket.current=Symbol();
    try {
      if(action==='gitBranches'||action==='gitSwitch'){
        const root=config.root,listing=action==='gitBranches';
        if(!root||!config.git||running||config.debug)return;
        setBranches(previous=>({root,data:previous?.root===root?previous.data:null}));
        const value=await invoke(listing?{action,root,refresh:!!token}:{action,root,...token})
          .catch(()=>({code:listing?'GIT_CHECK':'GIT_SWITCH'}));
        if(ticket.current!==id)return;
        if(listing||(!value.ok&&value.code!=='GIT_BRANCH_REFRESH')){
          setBranches(previous=>previous?.root===root?{root,data:value.branches||previous.data,code:value.code}:previous);
          return;
        }
        setBranches(null);
        setJob(null);setLocations(null);setSnippet(null);setResults(null);
        setSelected('');changeVariant({});setBatch(false);snapshots.current=null;
        refreshViews(n=>n+1);
        if(value.ok){
          setConfig(value);
          setError('');
          showToast?.(tr('已切换分支')+' · '+value.switched.branch);
        }else{
          const refreshed=await invoke({action:'workspace',refresh:true}).catch(()=>null);
          if(ticket.current!==id)return;
          setConfig(refreshed?.ok?refreshed:{...config,git:null,project:null});
          setError(errorMessage(value.code));
        }
        return;
      }
      if(action==='gitCheckRemote'){
        const checking={code:error.code,root:config.root,buildBlocked:error.buildBlocked};
        setError(checking);
        const value=await invoke({action,root:config.root}).catch(()=>({code:'GIT_REMOTE'}));
        if(id===ticket.current)setError(current=>current!==checking?current:{...checking,
          remoteCheck:value.ok?value.remoteCheck:null,failure:value.ok?null:value.code||'GIT_REMOTE'});
        return;
      }
      setError('');
      if(action==='runPlan'||action==='retry'){
        const request=action==='runPlan'?planRequest(token):{id:token.id,variant:token.variant};
        return await executePlan({...request,action},token,id,config.root);
      }
      const request={action,editor,token,inspect:true};
      if(action==='selectProject')request.root=token;
      if(action==='gitPull')request.root=config.root;
      if(action==='find'&&config.root)request.root=verification?.root||config.root;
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
      if(action==='gitPull'&&value.ok&&value.pull.upToDate===true&&value.pull.from===value.pull.to){
        showToast?.(tr('当前分支已是最新')+' · '+value.pull.to.slice(0,9));
        return;
      }
      if(action==='gitPull'&&(value.ok||['GIT_CHECKOUT','GIT_AFTER_CHECKOUT','GIT_CLEAN','GIT_PULL','GIT_KEEP_FAILED','GIT_CONFLICT','GIT_REFRESH'].includes(value.code))){
        setJob(null);setLocations(null);setSnippet(null);setResults(null);
        snapshots.current=null;changeVariant(chosen);refreshViews(n=>n+1);
        if(!value.ok){
          const refreshed=await invoke({action:'workspace',refresh:true}).catch(()=>null);
          if(ticket.current!==id)return;
          setConfig(refreshed?.ok?refreshed:{...config,project:null});
        }
      }
      if(!value.ok){
        setError(action==='gitPull'&&needsRemoteCheck(value.code)?{code:value.code,root:config.root}:errorMessage(value.code));
        return;
      }
      if(action==='gitPull')showToast?.(tr('已拉取最新代码')+' · '+value.pull.to.slice(0,9));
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
        const match=unique?value.matches[0]:locations?.matches?.find(item=>item.token===ref);
        // Configuration and resource errors may be opened in the IDE, never sent as snippets.
        const openOnly=/\.(?:gradle(?:\.kts)?|xml|aidl)$/i.test(match?.file||'');
        const preview=openOnly?null:await invoke({action:'snippet',token:ref});
        if(id!==ticket.current)return;
        setSnippet(preview?.ok?{...preview.snippet,token:ref}:null);
        if(preview&&!preview.ok)setError(errorMessage(preview.code));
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
          {config.root&&config.git&&<div className="ide-git-actions">
            <button type="button" aria-label={tr('切换分支')} aria-haspopup="dialog"
              disabled={locked||!!running||!!debug} onClick={()=>apply('gitBranches')}
              title={tr('切换分支')+' · '+(config.git.branch||'HEAD')}>
              <GitBranch/><span className="ide-truncate">{config.git.branch||'HEAD'}</span><ChevronDown/>
            </button>
            <button type="button" className="ide-git-pull" aria-label={tr('拉取最新代码')} title={tr('拉取最新代码')}
              aria-busy={busy==='gitPull'} disabled={locked||!!running||!!debug} onClick={()=>apply('gitPull')}>
              {busy==='gitPull'?<Loader2 className="animate-spin"/>:<ArrowDownToLine/>}
              <span>{busy==='gitPull'?tr('正在拉取…'):tr('拉取最新代码')}</span>
              <span className="ide-pull-small">{tr('拉取')}</span>
            </button>
          </div>}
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
        <div className="ide-view" key={projectEpoch}>
          {error?.root===config.root&&needsRemoteCheck(error.code)&&<GitNotice issue={error}
            checking={busy==='gitCheckRemote'} disabled={locked||!!running||!!debug} onCheck={()=>apply('gitCheckRemote')}/>}
          {tab==='overview'&&ready&&<IdeOverview {...{active,device,apply,locked,go}} root={config.root} currentPackage={packageName}/>}
          {tab==='history'&&ready&&<IdeHistory onJob={setJob} {...{active,selected,setSelected,locked,running,errorMessage,diagnose}}
            handle={(action,row,name)=>apply(action,{id:row.id,root:row.root,module:row.module,variant:name})}/>}
          {['artifacts','signatures'].includes(tab)&&active&&ready&&<IdeLibrary key={tab+config.root} mode={tab} root={config.root}
            {...{locked,running,errorMessage}} onJob={setJob} onPending={yes=>setBusy(yes?'library':'')}
            onSelect={({signingConfig,external,modulePath})=>{
              switchBatch(false);if(modulePath&&modulePath!==module?.path)changeVariant({path:modulePath});setSigning(signingConfig||'');setExternal(external||null);go('device');
            }}/>}
          {typeof error==='string'&&error&&<p role="alert" className="ide-error">{error}</p>}
          {tab==='source'&&<IdeSource {...{text,edit,locations,snippet,locked,apply,analyze}} deviceId={online?deviceId:''} title={context.title}/>}
          {(tab==='device'||batch)&&
            <IdeBuild isDark={dark} git={!!config.git} {...{module,variant,job,apply,locked,errorMessage,signing,setSigning,external,setExternal,storeInput,keyInput,batch,switchBatch,submitBatch,initialPlan,setPlan}}
              root={config.root} refreshProject={project=>setConfig(previous=>({...previous,project}))}
              hidden={!active||tab!=='device'} onPending={pending=>setBusy(pending?'batch':'')} onReset={()=>setJob(null)} pick={changeVariant} project={config.project}
              deviceId={online?deviceId:''} diagnose={diagnose}/>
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
        {active&&config.git&&branches?.root===config.root&&<IdeBranchDialog key={config.root}
          data={branches.data} error={branches.code} current={config.git.branch} busy={busy}
          disabled={locked||!!running||!!debug} errorMessage={errorMessage}
          onRefresh={remote=>apply('gitBranches',remote)} onSwitch={target=>apply('gitSwitch',target)}
          onClose={()=>{
            if(busy==='gitBranches')void invoke({action:'gitBranchesCancel',root:config.root}).catch(()=>{});
            setBranches(null);
          }}/>}
      </div>
    </div>
  </section>;
}

const initialContext={};
export default function DeskIde({context=initialContext,...props}) {
  useLocale();
  const snapshots=useRef(null);
  return <Appearance.Provider value={isDarkTheme(props.theme)}>
    <DeskIdePanel {...props} context={context} snapshots={snapshots}/>
  </Appearance.Provider>;
}
