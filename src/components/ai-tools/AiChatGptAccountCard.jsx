import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Bot, CheckCircle2, ChevronDown, Cpu, Info, Loader2, RefreshCw, Users } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import SelectMenu from '../SelectMenu';
import AiChatGptAccountDialog from './AiChatGptAccountDialog';
import AiChatGptUsage from './AiChatGptUsage';
import './AiChatGptAccountCard.css';

function preferredProfile(records, chosenId, appliedId) {
  return records.find(item => item.id === chosenId) ?? records.find(item => item.id === appliedId)
    ?? records.find(item => item.connected && item.sharing) ?? records.find(item => item.connected) ?? records[0];
}

function groupProfiles(profiles) {
  const groups = new Map();
  for (const profile of profiles) {
    const email = profile.email?.trim().toLowerCase();
    const key = email ? 'email:' + email : 'profile:' + profile.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(profile);
  }
  return Array.from(groups.values());
}

function maskEmail(email) {
  const parts = /^(.)([^@]*)(@[^@]+)$/u.exec(email || '');
  return parts ? parts[1] + '***' + (parts[2].length > 1 ? parts[2].slice(-1) : '') + parts[3] : '';
}

export default function AiChatGptAccountCard({ active, can, onRequest, onApply, onSessionChanged, appModel, appModelBusy, theme, isDark, needle = '', onMatch }) {
  useLocale();
  const heading = useId();
  const cardRef = useRef(null);
  const [managing, setManaging] = useState(false);
  const modelField = useId();
  const modelPanel = useId();
  const [status, setStatus] = useState(null);
  const [profileChoice, setProfileChoice] = useState('');
  const [catalog, setCatalog] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [revocationPending, setRevocationPending] = useState(false);
  const current = useRef({ read: 0, action: null });
  const awaitingAuthorization = useRef(false);

  const accept = useCallback(result => {
    if (result?.ok !== true || !Array.isArray(result.profiles)) throw new Error(tr('无法读取 ChatGPT 账户状态，请重试。'));
    setStatus(result);
    setCatalog(previous => previous && result.profiles.some(profile => profile.id === previous.profileId && profile.connected && profile.sharing) ? previous : null);
  }, []);

  const readStatus = useCallback(async () => {
    const session = current.current;
    if (session.action) return;
    const ticket = ++session.read;
    try {
      const result = await onRequest('chatgpt_status', {});
      if (ticket !== session.read) return;
      accept(result);
      if (awaitingAuthorization.current && !result.pending) void onSessionChanged();
      awaitingAuthorization.current = Boolean(result.pending);
      setError('');
    } catch (failure) {
      if (ticket === session.read) setError(failure.message || tr('无法读取 ChatGPT 账户状态，请重试。'));
    }
  }, [accept, onRequest, onSessionChanged]);

  useEffect(() => {
    const session = current.current;
    let mounted = true;
    queueMicrotask(() => { if (mounted) void readStatus(); });
    window.addEventListener('focus', readStatus);
    return () => {
      mounted = false; session.read++; session.action = null;
      window.removeEventListener('focus', readStatus);
    };
  }, [readStatus]);

  const profiles = status?.profiles ?? [];
  const appliedProfileId = appModel?.source === 'chatgpt' ? appModel.providerId : '';
  const groups = groupProfiles(profiles);
  const profile = preferredProfile(profiles, profileChoice, appliedProfileId);
  const records = groups.find(group => group.includes(profile)) ?? [];
  const eligible = profile?.connected === true && profile.sharing === true;
  const hasCatalog = eligible && catalog?.profileId === profile.id;
  const models = hasCatalog ? catalog.models : [];
  const model = hasCatalog ? catalog.model : '';
  const choice = models.find(item => item.id === model);
  const expanded = hasCatalog && catalog.expanded;
  const applied = eligible && profile.id === appliedProfileId && !appModel?.unavailable;
  const selected = applied && (!model || appModel.model === model);
  const applying = appModelBusy?.command === 'chatgpt_apply' && appModelBusy.profileId === profile?.id;

  const act = async (command, args = {}) => {
    const session = current.current;
    if (!can(command) || appModelBusy || session.action && command !== 'chatgpt_cancel') return;
    const ticket = Symbol(command);
    session.action = ticket; session.read++; setBusy(command); setError(''); setRevocationPending(false);
    try {
      const result = await onRequest(command, args);
      if (session.action !== ticket) return;
      if (command === 'chatgpt_models') {
        if (result?.ok !== true || !Array.isArray(result.models)) throw new Error(tr('无法读取 ChatGPT 模型，请重试。'));
        const previousModel = model || (appModel?.source === 'chatgpt' && appModel.providerId === args.profileId ? appModel.model : '');
        setCatalog({
          profileId: args.profileId,
          expanded: true,
          models: result.models,
          model: result.models.some(item => item.id === previousModel) ? previousModel : '',
        });
      } else {
        accept(result);
        awaitingAuthorization.current = Boolean(result.pending);
        if (command !== 'chatgpt_remove') setCatalog(null);
        if (command === 'chatgpt_sign_in' && !result.pending) {
          if (result.authorizedProfileId && result.profiles.some(item => item.id === result.authorizedProfileId)) setProfileChoice(result.authorizedProfileId);
          void onSessionChanged();
        }
        if (command === 'chatgpt_disconnect' || command === 'chatgpt_remove') {
          if (command === 'chatgpt_remove') setManaging(false);
          setRevocationPending(result.revoked === false ? command : '');
          await onSessionChanged();
        }
      }
    } catch (failure) {
      if (session.action === ticket && failure.code !== 'AI_TOOLS_CANCELLED') {
        const message = failure.message || tr('ChatGPT 账户操作未完成，请重试。');
        setError(command === 'chatgpt_models' ? { message, code: failure.code, profileId: args.profileId } : message);
        if (failure.code === 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED') void onSessionChanged();
        if (command === 'chatgpt_remove') void onSessionChanged();
      }
    } finally {
      if (session.action === ticket) { session.action = null; setBusy(''); }
    }
  };

  const chooseProfile = profileId => {
    if (profile?.id === profileId) return;
    setProfileChoice(profileId); setCatalog(null); setError('');
  };
  const opening = busy === 'chatgpt_sign_in';
  const pending = opening || Boolean(status?.pending);
  const blocked = Boolean(busy || appModelBusy);
  const toggleModels = () => {
    if (blocked || !eligible) return;
    if (hasCatalog) setCatalog({ ...catalog, expanded: !expanded });
    else void act('chatgpt_models', { profileId: profile.id });
  };
  const applyModel = async () => {
    if (blocked || !eligible || selected) return;
    if (!choice) { if (!expanded) toggleModels(); return; }
    setError('');
    const failure = await onApply(profile.id, choice.id);
    if (failure?.code) {
      setError({ code: failure.code, message: failure.message, profileId: profile.id });
      if (failure.code === 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED') void onSessionChanged();
    }
  };
  const signInReady = status?.storageAvailable === true && !pending && !blocked;
  const draft = choice && !selected;
  const modelFailure = profile && error?.profileId === profile.id ? error.code : '';
  const reconnect = modelFailure === 'AI_TOOLS_CHATGPT_REAUTH_REQUIRED';
  const showUsage = active && eligible && !reconnect && !pending && busy !== 'chatgpt_cancel' && busy !== 'chatgpt_disconnect' && can('chatgpt_usage');
  const retryModels = ['AI_TOOLS_CHATGPT_NETWORK', 'AI_TOOLS_CHATGPT_RATE_LIMIT', 'AI_TOOLS_CHATGPT_RESPONSE'].includes(modelFailure);
  const modelLabel = choice ? choice.displayName || choice.id : applied ? appModel.model : tr('尚未选择模型');
  const matches = text => text?.toLowerCase().includes(needle);
  const matchingProfiles = needle ? profiles.filter(item => matches(item.email) || matches(maskEmail(item.email))) : [];
  const visible = !needle || matchingProfiles.length > 0 || matches(`chatgpt openai ${tr('ChatGPT 套餐授权')}`)
    || Boolean(appliedProfileId && (matches(appModel.model) || matches(appModel.name)))
    || models.some(item => matches(item.id) || matches(item.displayName));
  useEffect(() => { onMatch?.(visible); }, [onMatch, visible]);
  // Keep the selection and account-bound model list mounted while filtering.
  if (!visible) return null;
  const applyStyle = isDark ? theme.button.primary : 'bg-emerald-700 hover:bg-emerald-800 text-white';
  const privacy = tr('账户身份保存在本机。AI 请求文本会在发送前展示，经你确认后发送给 OpenAI。');
  const button = `inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  return <article ref={cardRef} aria-labelledby={heading} data-dark={isDark}
    className={`chatgpt-authorization-card ai-source-card min-w-0 rounded-xl border p-4 ${theme.card} ${applied ? 'ring-1 ring-emerald-500/50' : ''}`}>
    <div className="flex items-center gap-3">
      <span className="ai-source-symbol"><Bot size={20} aria-hidden="true" /></span>
      <div className="min-w-0 flex-1">
        <h3 id={heading} className="flex items-center gap-1.5 text-sm font-semibold">
          {tr('ChatGPT 套餐授权')}
          <span title={privacy} aria-label={privacy} role="img" className={theme.textMuted}><Info size={13} /></span>
        </h3>
        {profile && <div className={`mt-0.5 flex items-center gap-2 text-xs ${theme.textMuted}`}>
          <span className="shrink-0">{applied ? tr('已应用账户') : tr('正在查看')}</span>
          <bdi className="truncate">{maskEmail(profile.email) || tr('ChatGPT 账户 {0}', { 0: groups.indexOf(records) + 1 })}</bdi>
          {records.length > 1 && <span className="shrink-0">· {tr('授权记录 {0}', { 0: records.indexOf(profile) + 1 })}</span>}
        </div>}
      </div>
      {profile && !pending && <span role="status" data-active={eligible && !reconnect} className="ai-source-status">
        {reconnect ? tr('需要重新授权') : eligible ? tr('已授权') : profile.connected ? tr('已连接') : tr('已断开')}
      </span>}
    </div>
    {appliedProfileId && !appModel.unavailable && !selected && <p className="break-words text-xs leading-5 text-emerald-600 dark:text-emerald-400">
      {tr('当前生效：{0} · {1}', { 0: appModel.name, 1: appModel.model })}
    </p>}
    {matchingProfiles.some(item => item !== profile) && <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className={theme.textMuted}>{tr('匹配账户')}</span>
      {matchingProfiles.filter(item => item !== profile).map(item => <button key={item.id} type="button" className={button}
        disabled={blocked || pending} onClick={() => chooseProfile(item.id)}>{maskEmail(item.email)}</button>)}
    </div>}
    {!status && !error && <p role="status" className="chatgpt-authorization-copy text-xs">{tr('正在读取 ChatGPT 账户状态…')}</p>}
    {status?.storageAvailable === false && <p role="status" data-kind="warning" className="chatgpt-authorization-feedback text-xs leading-5">{tr('系统安全存储不可用，暂时无法连接 ChatGPT。')}</p>}
    {pending && <p role="status" className="chatgpt-authorization-feedback text-xs leading-5">{tr('请在浏览器完成 ChatGPT 授权，返回后会更新状态。')}</p>}
    {status && !profile && !pending && <p className="chatgpt-authorization-copy text-xs leading-5">{privacy}</p>}
    {profile && !pending && (eligible ? <div className="flex min-w-0 items-center gap-2 text-xs leading-5">
      <Cpu size={14} aria-hidden="true" className={`shrink-0 ${theme.textMuted}`} />
      <span className={`shrink-0 ${theme.textMuted}`}>{draft ? tr('待应用模型') : applied ? tr('当前模型') : tr('未应用')}</span>
      <span className="truncate font-medium" title={modelLabel}>{modelLabel}</span>
    </div> : <p role="status" className="chatgpt-authorization-copy text-xs leading-5">
      {profile.connected ? tr('ChatGPT 已登录，套餐用量尚未授权。') : tr('ChatGPT 账户需要重新授权。')}
    </p>)}
    <div className="flex flex-wrap items-center gap-2">
      {!pending && status && !profile && can('chatgpt_sign_in') && <button type="button" data-oai-siwc-button="" data-theme-preserve disabled={!signInReady} onClick={() => act('chatgpt_sign_in')} className="chatgpt-authorization-button">
        {tr('使用 ChatGPT 继续')}
      </button>}
      {pending && can('chatgpt_cancel') && <button type="button" className={button} disabled={Boolean(appModelBusy || busy && !opening)} onClick={() => act('chatgpt_cancel')}>{tr('取消授权')}</button>}
      {(pending || status?.storageAvailable === false || !status && error) && <button type="button" className={button} disabled={blocked} onClick={readStatus}>{tr('刷新 ChatGPT 账户状态')}</button>}
      {!pending && profile && (!eligible || reconnect) && can('chatgpt_sign_in') && <button type="button" data-oai-siwc-button="" data-theme-preserve className="chatgpt-authorization-button" disabled={!signInReady} onClick={() => act('chatgpt_sign_in', { profileId: profile.id })}>{tr('重新授权')}</button>}
      {eligible && !pending && !reconnect && can('chatgpt_apply') && <button type="button"
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium ${selected ? 'bg-emerald-500/10 ai-source-ok' : 'disabled:opacity-50 ' + applyStyle}`}
        disabled={blocked || selected || !choice && (expanded || !can('chatgpt_models'))}
        title={!selected && !choice ? tr('选择要应用的模型') : undefined} onClick={applyModel}>
        {applying ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}
        {selected ? tr('已用于本应用') : tr('应用于本应用')}
      </button>}
      {eligible && !pending && !reconnect && can('chatgpt_models') && <button type="button" className={button} disabled={blocked}
        aria-expanded={expanded} aria-controls={modelPanel} onClick={retryModels ? () => act('chatgpt_models', { profileId: profile.id }) : toggleModels}>
        {busy === 'chatgpt_models' ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> :
          <ChevronDown size={14} className={expanded ? 'rotate-180' : ''} aria-hidden="true" />}
        {retryModels ? tr('重试读取模型列表') : expanded ? tr('收起模型列表') : hasCatalog ? tr('展开模型列表') : tr('读取模型列表')}
      </button>}
      {profile && !pending && <button type="button" className={button} disabled={blocked} aria-haspopup="dialog" onClick={() => { setError(''); setManaging(true); }}>
        <Users size={14} aria-hidden="true" />{tr('账户管理')}
        {profiles.length > 1 && <span className="rounded bg-slate-400/15 px-1.5 text-[11px] tabular-nums">{profiles.length}</span>}
      </button>}
    </div>
    {managing && profile && !pending && <AiChatGptAccountDialog groups={groups} profileId={profile.id} appliedProfileId={appliedProfileId}
      can={can} busy={blocked} error={error.message || error} theme={theme} onClose={() => setManaging(false)}
      onChoose={id => { chooseProfile(id); setManaging(false); }}
      onAction={(command, args) => { if (command !== 'chatgpt_remove') setManaging(false); void act(command, args); }} />}
    {revocationPending && <p role="status" data-kind="warning" className="chatgpt-authorization-feedback text-xs leading-5">
      {revocationPending === 'chatgpt_remove' ? tr('已删除本机记录，但未能确认远端撤销。请在 ChatGPT 设置中检查授权。') : tr('账户已在本机断开。可在 ChatGPT 设置中检查并撤销授权。')}
    </p>}
    <div id={modelPanel} hidden={!expanded || pending} className="space-y-1 border-t border-slate-400/15 pt-2">
      {expanded && !pending && <>
        <div className="flex items-center justify-between gap-2 text-xs">
          <label htmlFor={models.length ? modelField : undefined} className="font-medium">{tr('ChatGPT 套餐可用模型')}</label>
          <button type="button" className={`rounded-md p-1.5 disabled:opacity-40 ${theme.button.secondary}`}
            aria-label={tr('刷新模型列表')} title={tr('刷新模型列表')} disabled={blocked}
            onClick={() => act('chatgpt_models', { profileId: profile.id })}>
            <RefreshCw size={13} className={busy === 'chatgpt_models' ? 'animate-spin' : ''} aria-hidden="true" />
          </button>
        </div>
        {models.length > 0 ? <SelectMenu id={modelField} value={model} placeholder={tr('选择要应用的模型')}
          options={models.map(item => ({ value: item.id, label: item.displayName || item.id }))}
          onChange={next => setCatalog({ ...catalog, model: next })} isDark={isDark} disabled={blocked} /> :
          <p role="status" className="chatgpt-authorization-copy text-xs">{tr('当前 ChatGPT 账户未返回可选模型。')}</p>}
      </>}
    </div>
    {showUsage && <AiChatGptUsage key={profile.id} elementRef={cardRef} active={active} profile={profile} onRequest={onRequest} theme={theme} />}
    {!managing && error && <p role="alert" data-kind="error" className="chatgpt-authorization-feedback text-xs leading-5">{tr(error.message || error)}</p>}
  </article>;
}
