import { tr, useLocale } from '../../shared/i18n.js';
import { useEffect, useId, useRef, useState } from 'react';
import { FolderOpen, Loader2 } from 'lucide-react';
import SelectMenu from '../SelectMenu';
import AiToolsDialog from './AiToolsDialog';
import { projectDraft, projectInput, projectLaunchProvider } from './aiProjectsModel';

export default function AiProjectForm({ project, picked, defaultToolId, launchAfterSave = false, tools, providers = [], theme, isDark, onRequest, onSave, onClose }) {
  useLocale();
  const id = useId(); const [draft, setDraft] = useState(() => projectDraft(project || (picked && {...picked,directoryToken:picked.token}), defaultToolId || tools[0]?.id));
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const alive = useRef(true); const pending = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const input = 'wb-field mt-1 w-full';
  const matches = providers.filter(provider=>projectLaunchProvider(provider,draft.toolId));
  const provider = matches.find(item=>item.id===draft.providerId);
  const unavailable = Boolean(draft.providerId && !provider);
  const choose = async () => {
    if (pending.current) return; pending.current = true; setBusy(true); setError('');
    try {
      const result = await onRequest('projects_pick', {});
      if (!alive.current) return;
      if (!result?.cancelled) {
        if (!result?.token || !result.path) throw new Error(tr("文件夹选择结果无效，请重新选择"));
        setDraft(previous => ({ ...previous, path: result.path, directoryToken: result.token,
          projectType: result.projectType, name: previous.name || result.name }));
      }
    } catch (failure) { if (alive.current) setError(failure.message); } finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const submit = async event => {
    event.preventDefault(); if (pending.current) return; pending.current = true; setBusy(true); setError('');
    try { await onSave(projectInput(draft, tools)); if (alive.current) onClose(); } catch (failure) { if (alive.current) setError(failure.message); } finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  return <AiToolsDialog title={project ? tr("编辑 AI 项目") : launchAfterSave ? tr("创建项目并启动") : tr("添加 AI 项目")} theme={theme} busy={busy} onClose={onClose}><form onSubmit={submit} className="space-y-3">
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{launchAfterSave ? tr("选择项目目录并保存后进入启动预览；最终确认前不会执行 CLI，也不改写项目内容。") : tr("保存项目快捷入口，不启动 CLI，也不改写项目内容。")}</p>
    {draft.needsRelocation && <div className="rounded-lg border border-amber-500/30 p-3 text-xs leading-5"><p className={isDark ? 'text-amber-300' : 'text-amber-700'}>{tr("迁移项目尚未关联本机目录。请重新选择；在此之前不能打开或启动。")}</p><p className={`mt-1 break-all font-mono ${theme.textMuted}`}>{tr("来源路径（仅供参考）：{0}", { 0: draft.oldPath || tr("未记录") })}</p></div>}
    <div className="ai-project-picker">
      <FolderOpen size={19}/>
      <div><strong>{tr("项目文件夹")}{draft.projectType && ' · '+draft.projectType}</strong>
        <p aria-label={tr("AI 项目文件夹")} className={theme.textMuted}>{draft.path || tr("尚未选择")}</p>
      </div>
      <button type="button" disabled={busy} onClick={choose} className="wb-btn wb-compact">{tr("选择项目文件夹")}</button>
    </div>
    <div className="ai-project-fields">
      <label>{tr("项目名称")}<input aria-label={tr("AI 项目名称")} required maxLength={100} value={draft.name}
        onChange={event => setDraft({ ...draft, name: event.target.value })} disabled={busy} className={input} /></label>
      <div><label htmlFor={`${id}-tool`}>{tr("启动工具")}</label>
        <SelectMenu id={`${id}-tool`} value={draft.toolId} options={tools.map(tool => ({ value: tool.id, label: tool.label || tool.command }))}
          onChange={toolId => setDraft(previous => ({ ...previous, toolId, providerId:'', model:'' }))}
          isDark={isDark} disabled={busy} className="mt-1" /></div>
      <div><label htmlFor={`${id}-provider`}>{tr("供应商")}</label>
        <SelectMenu id={`${id}-provider`} value={draft.providerId}
          options={[{value:'',label:draft.toolId==='agy'?tr('启动时选择'):tr('使用 CLI 当前原生配置')},
            ...(unavailable?[{value:draft.providerId,label:tr('供应商不可用'),disabled:true}]:[]),
            ...matches.map(item=>({value:item.id,label:item.name}))]}
          onChange={providerId=>setDraft(previous=>({...previous,providerId,model:matches.find(item=>item.id===providerId)?.model || ''}))}
          isDark={isDark} disabled={busy||(!matches.length&&!unavailable)} className="mt-1"/></div>
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`${id}-model`}>{tr("模型")}</label>
          {provider?.model && draft.model !== provider.model && <button type="button" disabled={busy}
            className="text-xs text-[var(--control-accent)]" title={provider.model}
            onClick={()=>setDraft({...draft,model:provider.model})}>{tr("恢复默认")}</button>}
        </div>
        <input id={`${id}-model`} aria-label={tr("项目模型")} disabled={unavailable || busy || (!provider && !['claude','codex','gemini','opencode'].includes(draft.toolId))}
          className={input} value={draft.model} maxLength={256} placeholder={provider?.model || tr('使用 CLI 当前原生配置')}
          onChange={event=>setDraft({...draft,model:event.target.value})}/>
      </div>
    </div>
    {unavailable&&<p className="text-xs text-amber-600">{tr('请核对项目供应商、密钥和模型，再重新预览。')}</p>}
    <button type="button" className="ai-project-pin" role="switch" aria-checked={draft.pinned} onClick={()=>setDraft(previous=>({...previous,pinned:!previous.pinned}))} disabled={busy}>{tr("常用项目置顶")}</button>
    {error && <p role="alert" className="text-xs text-red-500">{tr(error)}</p>}<div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={onClose} className={`rounded-lg px-4 py-2 text-xs ${theme.button.secondary}`}>{tr("取消")}</button><button type="submit" disabled={busy || unavailable || !draft.path} className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs disabled:opacity-40 ${theme.button.primary}`}>{busy && <Loader2 size={14} className="animate-spin" />}{launchAfterSave ? tr("保存并继续") : tr("保存项目")}</button></div>
  </form></AiToolsDialog>;
}
