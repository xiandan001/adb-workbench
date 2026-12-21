import { tr, useLocale } from '../../shared/i18n.js';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Ellipsis, Loader2, Maximize2, Minimize2, Monitor, Moon, PanelLeft, PanelTop, Pencil, Plug, Plus, RotateCcw, Server, TerminalSquare, Trash2, Unplug, X } from 'lucide-react';
import SshHostPicker from './SshHostPicker';
import '../WorkbenchTabs.css';
import './SshWorkspace.css';
import SshConnectionDialog from './SshConnectionDialog';
import SshSessionWorkspace from './SshSessionWorkspace';
import SshTransferQueue from './SshTransferQueue';
import { DEFAULT_SSH_LAYOUT, dirtySshPaths, emptySshView, normalizeSshLayout, readSshLayout, saveSshLayout, sshResult, sshWorkspaceReducer } from '../../shared/sshWorkspace';
import { isDarkTheme } from '../../shared/theme';
import { createSshSnapshotFeed, createSshDisplayReceiver, workspacePanes } from '../../shared/sshWorkspaceView';
import { resolveSshReconnectProfile } from '../../shared/sshReconnect.js';
import { sshIdentity } from '../../shared/deskRecovery.js';
import { defaultSshConnectionMemory, filterSshProfiles, readSshConnectionMemory, saveSshConnectionMemory, selectSshProfile } from '../../shared/connectionPreferences.js';


const CLASSIC_THEME = Object.freeze({ isDark: true, card: 'bg-[#161b22] border-[#3E4145]', text: 'text-[#E8EAED]', textMuted: 'text-[#9AA0A6]', input: 'border-[#5F6368] bg-[#0D0E10] text-[#E8EAED]',
  button: { primary: 'bg-emerald-600 hover:bg-emerald-500 text-white', secondary: 'bg-[#2D2F33] hover:bg-[#3E4145] text-[#E8EAED]' } });

function SshHostMenu({ theme, appearance, onAppearance, profile, connecting, onEdit, onDelete, current, disconnecting, onDisconnect }) {
  const id = useId();
  const anchor = useRef(null), trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const close = () => { setOpen(false); trigger.current?.focus({preventScroll:true}); };
  useEffect(() => {
    if (!open) return;
    const outside = event => { if (!anchor.current?.contains(event.target)) setOpen(false); };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); close();
    };
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('keydown',escape,true);
    anchor.current?.querySelector('[role="menu"] button:enabled')?.focus({preventScroll:true});
    return () => {
      document.removeEventListener('pointerdown',outside,true);
      document.removeEventListener('keydown',escape,true);
    };
  }, [open]);
  const navigate = event => {
    if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const entries = [...event.currentTarget.querySelectorAll('button:enabled')];
    const relative = entries.indexOf(document.activeElement) + (event.key === 'ArrowUp' ? -1 : 1);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length-1 : (relative+entries.length)%entries.length;
    entries[index]?.focus();
  };
  const entry = 'flex w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs hover:bg-current/5 focus-visible:bg-current/5 disabled:opacity-40';
  return <div ref={anchor} className="relative shrink-0" onBlur={event=>{ if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} type="button" data-ssh-host-more="" title={tr('更多主机操作')} aria-label={tr('更多主机操作')}
      aria-controls={open?id:undefined} aria-expanded={open} aria-haspopup="menu" onClick={()=>setOpen(value=>!value)}
      className="wb-icon-btn"><Ellipsis size={18}/></button>
    {open && <div role="menu" id={id} aria-label={tr('更多主机操作')} onKeyDown={navigate}
      className={`absolute right-0 top-full z-40 mt-1.5 max-h-[60vh] w-60 max-w-[80vw] overflow-y-auto rounded-xl border p-1.5 shadow-xl ${theme.card}`}>
      <p className={`truncate px-2.5 py-1.5 text-[11px] ${theme.textMuted}`} title={profile?.name}>{profile?.name || tr('选择已保存的连接')}</p>
      <button role="menuitem" type="button" className={entry} disabled={!profile || connecting}
        onClick={()=>{close(); onEdit();}}><Pencil size={14}/>{tr('编辑已保存 SSH 连接')}</button>
      <button role="menuitem" type="button" className={entry+' enabled:hover:text-red-500'} disabled={!profile || connecting}
        onClick={()=>{close(); onDelete();}}><Trash2 size={14}/>{tr('删除已保存 SSH 连接')}</button>
      <div role="group" aria-label={tr('SSH 工作区样式')} className="mt-1 border-t border-slate-400/20 pt-1">
        <p className={`px-2.5 py-1.5 text-[11px] ${theme.textMuted}`}>{tr('SSH 工作区样式')}</p>
        {[[ 'current',tr('当前软件主题') ],[ 'classic',tr('经典深色') ]].map(([value,label])=>
          <button type="button" key={value} role="menuitemradio" aria-checked={value===appearance}
            className={entry} onClick={()=>{close();onAppearance(value);}}>{value==='current'?<Monitor size={14}/>:<Moon size={14}/>}{label}
            {value===appearance && <Check size={14} className="ml-auto text-emerald-500"/>}
          </button>)}
      </div>
      {current?.status==='connected' && <div className="mt-1 border-t border-slate-400/20 pt-1">
        <button type="button" role="menuitem" aria-label={tr('断开当前主机')} title={current.name} className={entry+' enabled:hover:text-red-500'}
          disabled={disconnecting} onClick={()=>{close();onDisconnect();}}>
          <Unplug size={14} className="shrink-0"/><span className="truncate">{tr('断开当前主机')} · {current.name}</span>
        </button>
      </div>}
    </div>}
  </div>;
}

export default memo(SshWorkspace);

function SshWorkspace({ active = true, theme: appTheme, showToast, worksetRequest, onWorksetContext }) {
  useLocale();
  const STATUS = { connecting: tr("连接中"), 'verifying-host': tr("等待主机验证"), connected: tr("已连接"), disconnecting: tr("断开中"), disconnected: tr("已断开"), error: tr("连接失败") };
  const [initialMemory] = useState(() => { try { return { value: readSshConnectionMemory(), error: '' }; } catch (failure) { return { value: defaultSshConnectionMemory(), error: failure.message }; } });
  const [memory, setMemory] = useState(initialMemory.value);
  const handledWorkset = useRef('');
  const reportedProfile = useRef(undefined);
  const [snapshot, setSnapshot] = useState({ revision: -1, profiles: [], sessions: [], transfers: [], fileRevisions: {}, historyRevisions: {} });
  const [receiveSnapshot] = useState(() => createSshDisplayReceiver(setSnapshot));
  const [view, setView] = useState(emptySshView); const viewRef = useRef(view);
  const [layout, setLayout] = useState(() => { try { return readSshLayout(); } catch { return { ...DEFAULT_SSH_LAYOUT }; } });
  const container = useRef(null);
  const [narrow, setNarrow] = useState(false);
  const [fileOverlay, setFileOverlay] = useState('');
  const [focusId, setFocusId] = useState('');
  const theme = layout.appearance === 'classic' ? CLASSIC_THEME : appTheme;
  const isDark = isDarkTheme(theme);
  const [selectedProfile, setSelectedProfile] = useState(initialMemory.value.profileId); const [dialog, setDialog] = useState(null);
  const [failedConnection, setFailedConnection] = useState(null);
  const targetRevision = useRef(0);
  const [error, setError] = useState(initialMemory.error); const [connecting, setConnecting] = useState(false); const [busy, setBusy] = useState({});
  const [worksetNotice, setWorksetNotice] = useState('');
  const [closed, setClosed] = useState([]); const alive = useRef(true); const activeRef = useRef(active); const refreshRef = useRef(null);
  const draftPending = useRef(new Map()); const draftSignatures = useRef(new Map());
  const sessions = useMemo(() => snapshot.sessions.filter(session => !closed.includes(session.id)), [snapshot.sessions, closed]);
  const current = sessions.find(session => session.id === view.selectedSessionId) || sessions[0];
  const visibleProfiles = useMemo(() => filterSshProfiles(snapshot.profiles, memory), [snapshot.profiles, memory]);
  const profile = visibleProfiles.find(item => item.id === selectedProfile);
  const button = 'wb-btn';
  const icon = 'wb-btn wb-compact wb-ghost';
  const focused = Boolean(current && current.id === focusId);
  const selectedView = view.sessions[current?.id];
  const panes = workspacePanes(selectedView, focused, narrow ? fileOverlay === current?.id : layout.filesOpen);
  const dismissFiles = useCallback(() => setFileOverlay(''), []);
  const commitLayout = useCallback(value => {
    try { setLayout(saveSshLayout(value)); }
    catch (failure) { setLayout(normalizeSshLayout(value)); setError(failure.message); }
  }, []);
  const toggleFiles = () => {
    if (!panes.terminal && !panes.editor) onAction({type:'toggle-terminal',sessionId:current.id});
    if (narrow) setFileOverlay(panes.files ? '' : current.id);
    else commitLayout({ ...layout, filesOpen:!panes.files });
  };

  useLayoutEffect(() => {
    if (!active) return;
    const element = container.current, main = element.closest('main');
    const measure = () => {
      const inset = main ? parseFloat(getComputedStyle(main).paddingBottom) || 0 : 0;
      const available = (main?.getBoundingClientRect().bottom ?? window.innerHeight) - element.getBoundingClientRect().top - (main?.scrollTop || 0) - inset;
      element.style.setProperty('--ssh-available', Math.floor(available) + 'px');
      setNarrow(element.clientWidth < 670);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (main) observer.observe(main);
    return () => observer.disconnect();
  }, [active]);

  const onAction = useCallback(action => {
    if (action.type === 'select-session' || action.type === 'reveal-directory') targetRevision.current++;
    const next = sshWorkspaceReducer(viewRef.current, action);
    if (next===viewRef.current && action.type==='restore-draft') return next;
    viewRef.current = next; setView(next);
    if (action.sessionId && action.type !== 'remove-session') {
      const paths = dirtySshPaths(next.sessions[action.sessionId]); const signature = JSON.stringify(paths);
      if (draftSignatures.current.get(action.sessionId) !== signature) {
        draftSignatures.current.set(action.sessionId, signature);
        const pending = Promise.resolve(window.electronAPI.sshSetDrafts({ sessionId: action.sessionId, paths })).then(result => sshResult(result));
        draftPending.current.set(action.sessionId, pending);
        pending.catch(failure => { if (alive.current) setError(tr("未保存编辑保护登记失败：{0}", { 0: failure.message })); });
      }
    }
    return next;
  }, []);
  useEffect(()=>{
    const restore=event=>{
      const data=event.detail;
      if(event.defaultPrevented||!data?.identity||typeof data.text!=='string')return;
      const state=viewRef.current;
      const matching=sessions.filter(s=>s.status==='connected'&&sshIdentity(s)===data.identity&&
        state.sessions[s.id]?.documents.some(d=>d.path===data.path));
      if(!data.sessionId&&matching.length>1){
        data.choices=matching.map(s=>({id:s.id,label:s.name||s.host}));
        return;
      }
      const session=data.sessionId?matching.find(s=>s.id===data.sessionId):matching[0];
      if(!session)return;
      const doc=state.sessions[session.id].documents.find(d=>d.path===data.path);
      const next=onAction({type:'restore-draft',sessionId:session.id,documentId:doc.documentId,path:data.path,text:data.text});
      if(next===state)return;
      targetRevision.current++;
      setFocusId('');dismissFiles();
      event.preventDefault();
    };
    window.addEventListener('desk:restore-ssh',restore);
    return ()=>window.removeEventListener('desk:restore-ssh',restore);
  },[sessions,onAction,dismissFiles]);
  const feedRef = useRef(null);
  useEffect(() => {
    alive.current = true;
    const api = window.electronAPI;
    const accept = data => {
      if (alive.current) receiveSnapshot(data);
    };
    const feed = createSshSnapshotFeed(api, accept, setError);
    feedRef.current = feed;
    const off = api.onSshChanged(accept);
    refreshRef.current = feed.refresh;
    const focus = () => { if (activeRef.current && !document.hidden) void feed.focus(); };
    window.addEventListener('focus', focus);
    return () => {
      alive.current = false;
      off?.(); window.removeEventListener('focus', focus);
      feed.dispose(); refreshRef.current = null; feedRef.current = null;
    };
  }, [receiveSnapshot]);
  useEffect(() => {
    activeRef.current = active;
    if (!active) targetRevision.current++;
    const sync = () => { void feedRef.current?.subscribe(active && !document.hidden); };
    sync(); document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [active]);

  const remember = value => {
    setMemory(value);
    try { saveSshConnectionMemory(value); }
    catch (failure) { setError(failure.message); }
  };
  const selectProfile = profileId => {
    if (profileId && !snapshot.profiles.some(item => item.id === profileId)) return;
    setSelectedProfile(profileId);
    setWorksetNotice('');
    remember(selectSshProfile(memory, profileId));
  };
  useEffect(() => {
    if (snapshot.revision < 0 || !worksetRequest?.requestId || handledWorkset.current === worksetRequest.requestId) return;
    const reference = worksetRequest.ssh;
    if (!reference) { handledWorkset.current = worksetRequest.requestId; setWorksetNotice(''); return; }
    if (connecting) { setWorksetNotice(tr('SSH 正在连接，完成后仅恢复配置选择，不会另建连接。')); return; }
    handledWorkset.current = worksetRequest.requestId;
    if (!snapshot.profiles.some(item => item.id === reference.profileId)) { setWorksetNotice(''); setError(tr('工作集中的 SSH 配置已不存在，请重新选择配置；未连接其他主机。')); return; }
    setSelectedProfile(reference.profileId);
    const next = selectSshProfile({ ...memory, search: '' }, reference.profileId);
    setMemory(next);
    try { saveSshConnectionMemory(next); } catch (failure) { setError(failure.message); }
    setWorksetNotice(tr('已选中工作集的 SSH 配置，未自动连接。'));
  }, [worksetRequest, snapshot.revision, snapshot.profiles, connecting, memory]);
  useEffect(() => {
    if (snapshot.revision >= 0 && selectedProfile && !snapshot.profiles.some(item => item.id === selectedProfile)) setSelectedProfile('');
  }, [snapshot.revision, snapshot.profiles, selectedProfile]);
  useEffect(() => {
    if (snapshot.revision < 0) return;
    const profileId = profile?.id || '';
    if (reportedProfile.current === profileId) return;
    reportedProfile.current = profileId;
    onWorksetContext?.({ part: 'ssh', value: profileId ? { profileId } : null });
  }, [snapshot.revision, profile?.id, onWorksetContext]);

  const awaitConnection = async (pending, retry = null, reconnect = Boolean(retry?.reconnectSessionId)) => {
    const target = targetRevision.current;
    setConnecting(true); setError(''); setFailedConnection(null);
    try {
      const result = sshResult(await pending);
      if (!alive.current || result.cancelled) return;
      if (result.sessionId && activeRef.current && targetRevision.current === target) {
        onAction({ type: 'select-session', sessionId:result.sessionId });
      }
      void refreshRef.current?.();
      if (reconnect) showToast?.(tr('已建立新连接；旧输出和未保存编辑保留在原会话，不会重放命令'));
    } catch (failure) {
      if (!alive.current) return;
      if (retry) setFailedConnection({retry, message:failure.message});
      else setError(failure.message);
    } finally { if (alive.current) setConnecting(false); }
  };
  const connectSaved = async (target = profile) => {
    if (!target || connecting || !snapshot.profiles.includes(target)) return;
    selectProfile(target.id);
    if (!target.hasSavedCredential) { setDialog({ profile:target }); return; }
    try { await awaitConnection(window.electronAPI.sshConnect({ profileId:target.id })); }
    catch (failure) { setError(failure.message); }
  };
  const actSession = async session => {
    if (busy[session.id]) return; setBusy(previous => ({ ...previous, [session.id]: true })); setError('');
    try {
      await draftPending.current.get(session.id);
      const result = sshResult(await window.electronAPI.sshCloseSession({ sessionId: session.id }));
      if (result.cancelled) return;
      setClosed(previous => [...previous, session.id]); onAction({ type: 'remove-session', sessionId: session.id, discard: true }); draftSignatures.current.delete(session.id); draftPending.current.delete(session.id);
      void refreshRef.current?.();
    } catch (failure) { setError(failure.message); }
    finally { if (alive.current) setBusy(previous => ({ ...previous, [session.id]: false })); }
  };
  const reconnectSession = async session => {
    if (busy[session.id]) return;
    setError('');
    try {
      const ownProfile = resolveSshReconnectProfile(session, snapshot.profiles);
      if (!ownProfile.hasSavedCredential) { setDialog({ profile: ownProfile, reconnectSessionId: session.id }); return; }
      setBusy(previous => ({ ...previous, [session.id]: true }));
      await awaitConnection(window.electronAPI.sshReconnect({ sessionId: session.id }), null, true);
    } catch (failure) { if (alive.current) setError(failure.message); }
    finally { if (alive.current) setBusy(previous => ({ ...previous, [session.id]: false })); }
  };
  const deleteProfile = async () => {
    if (!profile) return; setError('');
    try {
      const result = sshResult(await window.electronAPI.sshDeleteProfile({ profileId: profile.id }));
      if (result.cancelled) return;
      selectProfile('');
      void refreshRef.current?.();
    }
    catch (failure) { setError(failure.message); }
  };
  const revealTransferLocation = useCallback(async (location, isCurrent) => {
    if (location.kind !== 'remote' || !activeRef.current || !isCurrent()) return;
    const latest = sshResult(await window.electronAPI.sshSnapshot());
    if (!alive.current || !activeRef.current || !isCurrent()) return;
    if (!latest.sessions.some(session => session.id === location.sessionId && session.status === 'connected')) throw new Error(tr("此 SSH 会话已断开，无法定位远端目录"));
    receiveSnapshot(latest);
    setFocusId('');
    if (narrow) setFileOverlay(location.sessionId);
    else if (!layout.filesOpen) commitLayout({ ...layout, filesOpen:true });
    onAction({ type: 'reveal-directory', sessionId: location.sessionId, path: location.path });
  }, [commitLayout, layout, narrow, onAction, receiveSnapshot]);
  const expandTransfers = useCallback(transfersOpen=>commitLayout({...layout,transfersOpen}),[commitLayout,layout]);
  const refreshTransfers = useCallback(()=>refreshRef.current?.(),[]);

  return <section ref={container} aria-label={tr("SSH 工作区")} data-focused={focused} data-dark={isDark}
    className={`ssh-workspace ${layout.appearance === 'classic' ? 'rounded-xl bg-[#0d1117] p-3 [--ssh-editor-bg:#0D0E10]' : ''} ${theme.text}`}>
    {!focused && <div className="ssh-host-bar wb-actions shrink-0">
      <SshHostPicker key={active?'visible':'hidden'} profiles={visibleProfiles} profile={profile} memory={memory} connecting={connecting}
        onSelect={selectProfile} onSearch={search=>remember({...memory,search})} onConnect={connectSaved} theme={theme}/>
      <button type="button" disabled={!profile || connecting} onClick={()=>connectSaved()}
        className="wb-btn wb-primary">
        {connecting?<Loader2 size={15} className="animate-spin"/>:<Plug size={15}/>}{connecting?tr('正在连接…'):tr("连接")}
      </button>
      <button type="button" disabled={connecting} onClick={()=>setDialog({profile:null})} className={button}><Plus size={15}/>{tr("新建连接")}</button>
      <SshHostMenu key={active?'active':'inactive'} theme={theme} appearance={layout.appearance} profile={profile} connecting={connecting}
        onAppearance={appearance=>commitLayout({...layout,appearance})}
        onEdit={()=>setDialog({profile})} onDelete={deleteProfile} current={current}
        disconnecting={Boolean(busy[current?.id])} onDisconnect={()=>actSession(current)}/>
    </div>}
    {error && <div role="alert" className="flex max-h-20 shrink-0 items-center justify-between gap-2 overflow-y-auto rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-500">
      <span className="min-w-0 break-words">{tr(error)}</span>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" onClick={()=>setError('')} aria-label={tr('关闭')}><X size={14}/></button>
    </div>}
    {failedConnection && <div role="alert" className="flex shrink-0 items-center gap-2 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs">
      <span className="min-w-0 flex-1 break-words text-red-500">{failedConnection.retry.draft.form.host} · {tr(failedConnection.message)}</span>
      <button type="button" className={button} onClick={()=>{setDialog(failedConnection.retry);setFailedConnection(null);}}>{tr('重新填写')}</button>
      <button type="button" className="wb-icon-btn wb-compact wb-ghost" aria-label={tr('关闭')} onClick={()=>setFailedConnection(null)}><X size={14}/></button>
    </div>}
    {worksetNotice && <p role="status" className={`shrink-0 break-words text-xs ${theme.textMuted}`}>{worksetNotice}</p>}
    {current && <div className="flex min-w-0 shrink-0 items-center gap-3">
      <div role="tablist" aria-label={tr("SSH 会话标签")} className="workbench-tabs workbench-tabs-scroll ssh-session-tabs flex-1" data-dark={isDark}>
        {sessions.map(session=><div key={session.id} className="workbench-tab-item ssh-session-tab">
          <button type="button" role="tab" aria-selected={current.id===session.id}
            aria-label={session.name+' · '+(STATUS[session.status] || session.status)}
            onClick={()=>{ onAction({type:'select-session',sessionId:session.id}); dismissFiles(); if(focused)setFocusId(session.id); }}
            title={session.username+'@'+session.host+':'+session.port+' · '+(STATUS[session.status] || session.status)}>
            <span className={`size-2 shrink-0 rounded-full ${session.status==='connected'?'bg-emerald-500':session.status==='error'?'bg-red-400':'bg-amber-500'}`}/>
            <span className="max-w-40 truncate">{session.name}</span>
            {session.status !== 'connected' && <span className={`ssh-session-status text-[11px] ${theme.textMuted}`}>{STATUS[session.status] || session.status}</span>}
            {dirtySshPaths(view.sessions[session.id]).length>0 && <span className="text-amber-500" title={tr('有未保存修改')}>●</span>}
          </button>
          <button type="button" aria-label={tr("关闭 SSH 会话 {0}",{0:session.name})} onClick={()=>actSession(session)}
            disabled={Boolean(busy[session.id])} className="ssh-session-close rounded p-1 hover:bg-current/10 disabled:opacity-40"><X size={13}/></button>
        </div>)}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {!focused && <>
          <button type="button" data-ssh-toggle-files="" aria-pressed={panes.files} className={icon}
            aria-label={panes.files?tr('收起文件区'):tr('展开文件区')} title={panes.files?tr('收起文件区'):tr('展开文件区')}
            onClick={toggleFiles}><PanelLeft size={15}/><span className="ssh-action-label">{tr('文件')}</span></button>
          <button type="button" data-ssh-toggle-editor="" aria-pressed={panes.editor} disabled={!selectedView?.documents.length}
            className={icon} aria-label={panes.editor?tr('收起编辑区'):tr('展开编辑区')}
            title={panes.editor?tr('收起编辑区'):tr('展开编辑区')}
            onClick={()=>{dismissFiles();onAction({type:'toggle-editor',sessionId:current.id});}}>
            <PanelTop size={15}/><span className="ssh-action-label">{tr('编辑器')}</span>
            {selectedView?.documents.some(d=>d.dirty) && <span className="text-amber-500">●</span>}
          </button>
          <button type="button" data-ssh-toggle-terminal="" aria-pressed={panes.terminal} className={icon}
            aria-label={panes.terminal?tr('收起终端区'):tr('展开终端区')}
            title={panes.terminal?tr('收起终端区'):tr('展开终端区')}
            onClick={()=>{dismissFiles();onAction({type:'toggle-terminal',sessionId:current.id});}}>
            <TerminalSquare size={15}/><span className="ssh-action-label">{tr('终端')}</span>
          </button>
        </>}
        <button type="button" data-ssh-focus="" className={icon} aria-pressed={focused}
          onClick={()=>{dismissFiles();setFocusId(focused?'':current.id);}} title={focused?tr('退出专注'):tr('专注终端')}
          aria-label={focused?tr('退出专注'):tr('专注终端')}>
          {focused?<Minimize2 size={15}/>:<Maximize2 size={15}/>}<span className="ssh-action-label">{focused?tr('退出专注'):tr('专注终端')}</span>
        </button>
      </div>
    </div>}
    {current && ['disconnected','error'].includes(current.status) && <div className="flex max-h-28 shrink-0 flex-wrap items-center gap-2 overflow-y-auto rounded-lg border border-amber-500/25 bg-amber-500/5 p-2">
      <div className="min-w-0 flex-1 break-words text-xs leading-5">
        <p className="font-medium">{current.username}@{current.host}:{current.port}{current.error?' · '+tr(current.error):''}</p>
        <p className={theme.textMuted}>{tr('新建独立连接，原输出和草稿保留，不重放命令')}</p>
      </div>
      <button type="button" onClick={()=>reconnectSession(current)} disabled={connecting || Boolean(busy[current.id])} className={button}>
        {busy[current.id]?<Loader2 size={13} className="animate-spin"/>:<RotateCcw size={13}/>}{tr('重新连接此主机')}
      </button>
    </div>}
    <div className="ssh-session-content min-w-0 flex-1" data-editor-open={panes.editor && panes.terminal}>
      {sessions.map(session=><div key={session.id} hidden={current?.id!==session.id} className="h-full min-h-0 min-w-0">
        <SshSessionWorkspace session={session} view={view.sessions[session.id]} active={active && current?.id===session.id}
          layout={layout} onCommitLayout={commitLayout} onAction={onAction}
          filesOpen={narrow?fileOverlay===session.id:layout.filesOpen} overlay={narrow} onDismissFiles={dismissFiles} focused={focusId===session.id}
          fileRevision={snapshot.fileRevisions?.[session.id]||0} historyRevision={snapshot.historyRevisions?.[session.id]||0} theme={theme} isDark={isDark} showToast={showToast}/>
      </div>)}
      {!sessions.length && <div className={`flex h-full min-h-0 flex-col items-center justify-center overflow-auto rounded-xl border p-4 ${theme.card}`}>
        <div className="flex w-full max-w-lg flex-col items-center gap-3">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-500"><Server size={23}/></span>
          <h2 className="text-center text-lg font-semibold">{tr('连接 SSH，文件与终端同时操作')}</h2>
          {visibleProfiles.length>0 ? <div className="mt-1 max-h-[30vh] w-full overflow-auto rounded-xl border border-slate-400/20">
            {visibleProfiles.slice(0,5).map(item=><button type="button" key={item.id} className="flex w-full items-center gap-3 border-b border-slate-400/15 px-4 py-3 text-left last:border-0 hover:bg-emerald-500/5 disabled:opacity-40"
              onClick={()=>connectSaved(item)} disabled={connecting} title={tr('连接到 {0}',{0:item.name})}>
              <Server size={16} className="shrink-0 text-emerald-500"/>
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{item.name}</span>
                <span className={`block truncate font-mono text-xs ${theme.textMuted}`}>{item.username}@{item.host}:{item.port}</span></span>
              <span className="inline-flex items-center gap-1 text-xs text-emerald-600"><Plug size={14}/>{tr('连接')}</span>
            </button>)}
          </div> : <>
            <p className={`text-center text-sm ${theme.textMuted}`}>{memory.search?tr('没有匹配的 SSH 连接'):tr('每个主机和终端独立，切换页面不影响后台连接与传输。')}</p>
            <button type="button" disabled={connecting} onClick={()=>setDialog({profile:null})} className="wb-btn wb-primary">{tr('新建 SSH 连接')}</button>
          </>}
        </div>
      </div>}
    </div>
    <div hidden={focused} className="shrink-0">
      <SshTransferQueue transfers={snapshot.transfers} sessions={snapshot.sessions} expanded={layout.transfersOpen}
        onExpanded={expandTransfers} onRevealLocation={revealTransferLocation}
        onRefresh={refreshTransfers} theme={theme} showToast={showToast} />
    </div>
    {active && dialog && <SshConnectionDialog key={dialog.reconnectSessionId || dialog.profile?.id || 'new'}
      profile={dialog.profile} reconnectSessionId={dialog.reconnectSessionId} draft={dialog.draft}
      theme={theme} isDark={isDark} onClose={()=>setDialog(null)} onConnecting={awaitConnection}
      onSaved={profiles=>{if (profiles) setSnapshot(previous=>({...previous,profiles})); void refreshRef.current?.();}} />}
  </section>;
}
