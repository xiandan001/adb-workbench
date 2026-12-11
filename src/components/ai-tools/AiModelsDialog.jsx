import { tr, useLocale } from '../../shared/i18n.js';
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import AiToolsDialog from './AiToolsDialog';
import AiClaudeModelsEditor from './AiClaudeModelsEditor';
import { cloneClaudeModels, modelConfigurationInput } from './aiClaudeModelsModel';

export default function AiModelsDialog({ provider, models = [], theme, isDark, canSave, onSave, onClose, onReadModels, appModel, appModelBusy, appModelError, canApplyToApp, onAppModelApply }) {
  useLocale();
  const [value, setValue] = useState(() => ({ model: provider.model || '', ...(provider.claudeModels === undefined ? {} : { claudeModels: cloneClaudeModels(provider.claudeModels) }) }));
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const save = async () => {
    if (busy || !canSave) return;
    setBusy(true); setError('');
    try { await onSave(modelConfigurationInput(value, { requireModel: true })); onClose(); }
    catch (failure) { setError(failure.message); } finally { setBusy(false); }
  };
  const model = value.model.trim();
  const appliedToApp = !appModel?.unavailable && appModel?.providerId === provider.id && appModel.model === model;
  const applyingToApp = appModelBusy?.providerId === provider.id;
  return <AiToolsDialog title={tr("{0} 的模型配置", { 0: provider.name })} theme={theme} busy={busy || applyingToApp} onClose={onClose} wide>
    <p className={`mb-3 text-xs leading-5 ${theme.textMuted}`}>{tr("直接填写默认模型即可开始使用。Claude 角色映射可选；服务不提供模型列表时仍可手动保存。")}</p>
    <AiClaudeModelsEditor value={value} onChange={next => { setError(''); setValue(next); }} protocol={provider.protocol} models={models} onReadModels={onReadModels} readBlockedReason={provider.hasCredential ? '' : tr("请先保存 API 密钥，再读取模型列表；手动配置不受影响。")} catalogKey={`${provider.id}:${provider.protocol}:${provider.baseUrl}`} focusModels theme={theme} isDark={isDark} disabled={busy || applyingToApp || !canSave} />
    {canApplyToApp && <p className={`mt-3 text-xs leading-5 ${theme.textMuted}`}>{tr("可将当前填写或选中的模型用于本应用。保存模型配置会更新供应商的默认模型。")}</p>}
    {(error || appModelError) && <p role="alert" className="mt-3 text-xs text-red-500">{tr(error || appModelError)}</p>}
    <div className="mt-4 flex flex-wrap justify-end gap-2"><button type="button" disabled={busy || applyingToApp} onClick={onClose} className={`rounded-lg px-4 py-2 text-sm ${theme.button.secondary}`}>{tr("关闭")}</button>{canApplyToApp && <button type="button" disabled={busy || Boolean(appModelBusy) || !provider.hasCredential || !model || appliedToApp} title={!provider.hasCredential ? tr("请先编辑并保存 API 密钥。") : undefined} onClick={() => { setError(''); void onAppModelApply(provider.id, model); }} className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm disabled:opacity-50 ${theme.button.secondary}`}>{applyingToApp && <Loader2 size={14} className="animate-spin" />}{appliedToApp ? tr("已用于本应用") : tr("应用于本应用")}</button>}<button type="button" disabled={busy || applyingToApp || !canSave || !model} onClick={save} className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm disabled:opacity-50 ${theme.button.primary}`}>{busy && <Loader2 size={14} className="animate-spin" />}{tr("保存模型配置")}</button></div>
  </AiToolsDialog>;
}
