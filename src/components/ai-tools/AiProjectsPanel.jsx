import { tr, useLocale } from '../../shared/i18n.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, FolderOpen, MoreHorizontal, Pencil, Pin, Plus, RefreshCw, Trash2 } from 'lucide-react';
import './AiProjectsPanel.css';
import AiToolsDialog from './AiToolsDialog';
import AiProjectForm from './AiProjectForm';
import AiProjectLaunch from './AiProjectLaunch';
import { createProjectScope, projectDraft, projectInput, projectQuickStartAvailable } from './aiProjectsModel';

export default function AiProjectsPanel({ active = true, providers, tools, onRequest, onShowSessions, can, theme, isDark, showToast }) {
  const locale=useLocale();
  const [data, setData] = useState(null); const [environment, setEnvironment] = useState(null); const [error, setError] = useState('');
  const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false); const [search, setSearch] = useState('');
  const [form, setForm] = useState(null); const [remove, setRemove] = useState(null); const [launch, setLaunch] = useState(null);
  const pending = useRef(false); const alive = useRef(true); const ticket = useRef(0);
  const [scope] = useState(createProjectScope);
  useLayoutEffect(() => { scope.setActive(active); return () => scope.setActive(false); }, [active, scope]);
  const button = 'wb-btn wb-compact';
  const canDetect=can('projects_environment');
  const load = useCallback(async () => {
    const requestScope = scope.capture(); if (requestScope === null) return;
    const current = ++ticket.current; setLoading(true);
    try { const result = await onRequest('projects_snapshot', {}); if (!Array.isArray(result?.projects) || !Array.isArray(result?.tools)) throw new Error(tr("项目库状态格式无效")); if (alive.current && scope.current(requestScope) && current === ticket.current) setData(result);
      if (current !== ticket.current || !scope.current(requestScope) || !canDetect) return;
      const detection = await onRequest('projects_environment', {});
      if (alive.current && scope.current(requestScope) && current===ticket.current) setEnvironment(detection.tools);
    }
    finally { if (alive.current && current === ticket.current) setLoading(false); }
  }, [onRequest, scope, canDetect]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { const requestScope = scope.capture(); if (active) void load().catch(failure => { if (scope.current(requestScope)) setError(failure.message); }); }, [active, load, scope]);
  const refresh = () => { const requestScope = scope.capture(); setError(''); void load().catch(failure => { if (scope.current(requestScope)) setError(failure.message); }); };
  const refreshAfterWrite = async requestScope => { try { await load(); } catch (failure) { if (alive.current && scope.current(requestScope)) setError(tr("操作已完成，但项目列表刷新失败：{0}", { 0: failure.message })); } };
  const openForm = (project = null, defaultToolId, launchAfterSave = false) => {
    const requestScope = scope.capture(); if (requestScope === null || busy || !can('projects_save') || !project && !can('projects_pick')) return;
    setError(''); setForm({ project, defaultToolId:defaultToolId||available[0]?.id, launchAfterSave, scope: requestScope });
  };
  const save = async project => {
    const requestScope = scope.capture(); const context = form;
    if (pending.current || !context || !scope.current(context.scope) || requestScope === null) throw new Error(tr("项目页面状态已变化，请重新打开表单"));
    pending.current = true; setBusy(true); setError('');
    try {
      const result = await onRequest('projects_save', { project });
      if (alive.current && scope.current(requestScope)) {
        await refreshAfterWrite(requestScope);
        if (scope.current(requestScope)) {
          setForm(null);
          if (context.launchAfterSave && can('projects_launch_preview') && can('projects_launch')) setLaunch({ project: result, scope: requestScope });
          showToast?.(context.launchAfterSave ? tr("项目已保存，请核对启动预览；尚未执行 CLI") : tr("项目入口已保存，尚未启动工具"));
        }
      }
      return result;
    } finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const act = async (command, args, after) => {
    const requestScope = scope.capture(); if (requestScope === null || pending.current || !can(command)) return; pending.current = true; setBusy(true); setError('');
    try { const result = await onRequest(command, args); if (alive.current && scope.current(requestScope)) await after?.(result, requestScope); }
    catch (failure) { if (alive.current && scope.current(requestScope)) setError(failure.message); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const projectTools = (data?.tools || []).map(item => ({ ...item, label: tools.find(tool => tool.id === item.id)?.label || item.id }));
  const visible = (data?.projects || []).filter(item => `${item.name} ${item.path} ${item.oldPath || ''} ${item.toolId}`.toLowerCase().includes(search.toLowerCase()));
  const available = projectTools.filter(tool=>environment?.some(item=>item.id===tool.id && item.path));
  const ready = !!data && !busy && active && can('projects_save') && can('projects_pick');
  const openDropped = async event => {
    event.preventDefault(); event.stopPropagation();
    const file = event.dataTransfer.files[0];
    if (!ready || !file || pending.current || form || launch || remove) return;
    const requestScope = scope.capture();
    pending.current=true; setBusy(true); setError('');
    try {
      if (event.dataTransfer.files.length!==1) throw Error(tr('请拖入一个项目文件夹。'));
      const reply = await window.electronAPI.aiProjectDrop(file);
      if (!scope.current(requestScope)) return;
      const item = reply?.result;
      if (!reply?.success || !item?.token || !item?.path) throw Error(reply?.error?.message || (typeof reply?.error === 'string' && reply.error) || tr('请拖入一个项目文件夹。'));
      const duplicate = data.projects.find(row=>row.path.toLowerCase()===item.path.toLowerCase());
      setForm({project:duplicate||null, picked:duplicate?null:item, defaultToolId:available[0]?.id, scope:requestScope});
    } catch (failure) { if (scope.current(requestScope)) setError(failure.message); }
    finally { pending.current=false; if(alive.current)setBusy(false); }
  };
  return <section aria-label={tr("AI 项目入口")} data-ai-project-drop="" className="ai-projects"
    onDragOver={event=>{event.preventDefault();event.stopPropagation();}} onDrop={openDropped}>
    <div className="ai-project-toolbar">
      <h3><FolderOpen size={18}/>{tr("项目与 CLI 启动")}</h3>
      {data?.projects.length>0&&<input aria-label={tr("搜索 AI 项目")} placeholder={tr("搜索项目名称或路径")}
        value={search} onChange={e=>setSearch(e.target.value)} className="wb-field" />}
      <button type="button" aria-label={tr("刷新 AI 项目")} title={tr("检测已安装工具")} disabled={busy||loading||!active}
        onClick={refresh} className="wb-icon-btn"><RefreshCw className={loading?'animate-spin':''}/></button>
      {data?.projects.length>0&&<button type="button" disabled={!ready} onClick={()=>openForm()} className="wb-btn wb-primary"><Plus/>{tr("添加项目")}</button>}
    </div>
    {error&&<p role="alert" className="text-sm text-red-500">{tr(error)}</p>}
    {!loading && !data?.projects.length && <div className="ai-project-empty">
      <FolderOpen size={32}/><strong>{tr('拖入项目文件夹')}</strong>
      <span>{tr('自动识别名称、类型和可用工具，确认前不会启动。')}</span>
      <button type="button" className="wb-btn wb-primary" disabled={!ready} onClick={()=>openForm()}><Plus/>{tr("添加第一个项目")}</button>
    </div>}
    {data?.projects.length>0&&!visible.length&&<p className="text-sm text-center">{tr('没有匹配的项目')}</p>}
    <div className="ai-project-list">{visible.map(project=>{
      const needsRelocation=project.needsRelocation===true;
      const shownPath=needsRelocation?project.oldPath:project.path;
      const tool=projectTools.find(row=>row.id===project.toolId);
      const provider=providers.find(row=>row.id===project.providerId);
      const missing=!!environment&&!available.includes(tool);
      return <article key={project.id} aria-label={tr('AI 项目 {0}',{0:project.name})} className={theme.card}>
        <div className="ai-project-title">
          <span className="ai-project-icon"><FolderOpen size={20}/></span>
          <div><h4 title={project.name}>{project.name}</h4>
            <p title={shownPath}>{needsRelocation?tr('来源路径（仅供参考）：'):''}{shownPath||tr('未关联目录')}</p></div>
          <button type="button" className="wb-icon-btn wb-ghost" aria-pressed={project.pinned}
            aria-label={tr("{0}项目 {1}",{0:project.pinned?tr("取消置顶"):tr("置顶"),1:project.name})}
            title={project.pinned?tr('取消置顶'):tr('置顶')} disabled={busy||!active||!can('projects_save')}
            onClick={()=>act('projects_save',{project:projectInput({...projectDraft(project),pinned:!project.pinned},projectTools)},(_result,requestScope)=>refreshAfterWrite(requestScope))}>
            <Pin fill={project.pinned?'currentColor':'none'}/></button>
        </div>
        <div className="ai-project-chips">
          {project.projectType&&<span>{project.projectType}</span>}
          <span data-missing={missing}>{tool?.label || project.toolId}{missing?' · '+tr('未检测到'):''}</span>
          {project.model&&<span>{project.providerId ? (provider?.name||tr('供应商不可用'))+' · ' : ''}{project.model}</span>}
        </div>
        {needsRelocation&&<p role="status" className="text-xs text-amber-600">{tr('从备份导入，需重新选择本机目录后才能打开或启动。')}</p>}
        <div className="ai-project-actions">
          {needsRelocation?<button type="button" disabled={!ready} onClick={()=>openForm(project)} className={button}>{tr("重新选择目录")}</button>
          :<button type="button" disabled={busy||!active||!can('projects_launch_preview')||!can('projects_launch')}
            title={tr('先预览真实程序与目录，最终确认后才启动')} onClick={()=>setLaunch({project,scope:scope.capture()})}
            className="wb-btn wb-primary wb-compact"><ExternalLink/>{tr("启动")}</button>}
          {onShowSessions&&can('sessions_list')&&!needsRelocation&&<button type="button" className={button}
            onClick={()=>onShowSessions(project.path)}>{tr('相关会话')}</button>}
          <button type="button" className="wb-icon-btn wb-compact wb-ghost" title={tr('打开项目文件夹')} aria-label={tr("打开项目文件夹 {0}",{0:project.name})}
            disabled={needsRelocation||busy||!can('projects_open')} onClick={()=>act('projects_open',{projectId:project.id})}><FolderOpen/></button>
          <button type="button" className="wb-icon-btn wb-compact wb-ghost" title={tr("编辑项目 {0}",{0:project.name})}
            disabled={busy||!active||!can('projects_save')} onClick={()=>openForm(project)}><Pencil/></button>
          <details className="ai-project-menu" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}}>
            <summary className="wb-icon-btn wb-compact wb-ghost" aria-label={tr('更多操作')}><MoreHorizontal/></summary>
            <div>
              <button type="button" aria-label={tr('复制项目路径 {0}',{0:project.name})} disabled={!shownPath}
                onClick={e=>{e.currentTarget.closest('details').open=false;void navigator.clipboard.writeText(shownPath).then(()=>showToast?.(needsRelocation?tr("已复制来源路径，仅供参考"):tr("已复制项目路径")),failure=>setError(failure.message));}}><Copy/>{tr('复制路径')}</button>
              <button type="button" aria-label={tr("移除项目 {0}",{0:project.name})} disabled={busy||!active||!can('projects_remove')}
                onClick={e=>{e.currentTarget.closest('details').open=false;setRemove({...project,scope:scope.capture()});}}><Trash2/>{tr('移除项目')}</button>
            </div>
          </details>
          {project.lastUsedAt>0&&<time>{new Date(project.lastUsedAt).toLocaleString(locale,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}</time>}
        </div>
      </article>;
    })}</div>
    {environment && <section className="ai-project-environment">
      <h4>{tr('本机 PATH 检测结果（不执行 CLI）')}</h4>
      <div>{available.map(item=><button key={item.id} type="button" className={button}
        title={environment.find(tool=>tool.id===item.id)?.path} aria-label={tr('创建项目并启动 {0}',{0:item.label})}
        disabled={busy||!active||!projectQuickStartAvailable(environment.find(tool=>tool.id===item.id),projectTools,can)}
        onClick={()=>openForm(null,item.id,true)}><span/>{item.label}<Plus size={12}/></button>)}</div>
      {!available.length&&<p>{tr('PATH 中未发现，请自行安装或检查 PATH')}</p>}
      <details><summary>{tr('查看检测详情')}</summary>
        {environment.map(item=><p key={item.id} title={item.path||''}>{item.command} · {item.path||tr('未检测到')}</p>)}
      </details>
    </section>}
    {active && form && scope.current(form.scope) && <AiProjectForm providers={providers} picked={form.picked} project={form.project} defaultToolId={form.defaultToolId} launchAfterSave={form.launchAfterSave} tools={projectTools} onRequest={onRequest} onSave={save} onClose={() => setForm(previous => previous === form ? null : previous)} theme={theme} isDark={isDark} />}
    {active && launch && scope.current(launch.scope) && <AiProjectLaunch key={launch.project.id} project={launch.project} providers={providers} onRequest={onRequest} theme={theme} isDark={isDark} showToast={showToast} canPreview={can('projects_launch_preview')} canLaunch={can('projects_launch')} onClose={launched => { setLaunch(previous => previous === launch ? null : previous); if(launched===true) refresh(); }} />}
    {active && remove && scope.current(remove.scope) && <AiToolsDialog title={tr("移除 AI 项目入口？")} theme={theme} busy={busy} onClose={() => setRemove(null)}><p className="text-sm">{remove.name}</p><p className={`mt-2 text-xs ${theme.textMuted}`}>{tr("仅移除保存的快捷入口，不删除项目文件夹或文件。")}</p>{error && <p role="alert" className="mt-3 text-xs text-red-500">{tr(error)}</p>}<div className="mt-4 flex justify-end gap-2"><button type="button" disabled={busy} onClick={() => setRemove(null)} className={button}>{tr("取消")}</button><button type="button" disabled={busy} onClick={() => act('projects_remove', { projectId: remove.id }, async (_result, requestScope) => { setRemove(null); await refreshAfterWrite(requestScope); if (scope.current(requestScope)) showToast?.(tr("项目入口已移除，文件未删除")); })} className="rounded-lg bg-red-500 px-3 py-2 text-xs text-white disabled:opacity-40">{tr("确认移除项目")}</button></div></AiToolsDialog>}
  </section>;
}
