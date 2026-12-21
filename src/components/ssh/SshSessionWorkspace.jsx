import { tr, useLocale } from '../../shared/i18n.js';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import SshTerminalTabs from './SshTerminalTabs';
import SshFileTree from './SshFileTree';
import SshEditorTabs from './SshEditorTabs';
import SshTerminal from './SshTerminal';
import SshSplitPanels from './SshSplitPanels';
import { workspacePanes } from '../../shared/sshWorkspaceView';
import { MAX_SSH_DOCUMENTS, sshResult } from '../../shared/sshWorkspace';
import { confirmAppMessage } from '../../shared/appMessageDialog';
import { backupDocument,optIn } from '../../shared/deskRecovery.js';

const EMPTY_VIEW = { documents: [], activeDocumentId: '', activeTerminalId: '', directory: '' };
function VisitedTerminal({ active, ...props }) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  return active || visited ? <SshTerminal {...props} active={active} /> : null;
}
const Terminal = memo(VisitedTerminal, (a,b) => a.terminal === b.terminal && a.active === b.active &&
  a.session.id === b.session.id && a.session.status === b.session.status && a.session.username === b.session.username &&
  a.session.host === b.session.host && a.historyRevision === b.historyRevision && a.onNewTerminal === b.onNewTerminal &&
  a.theme === b.theme && a.isDark === b.isDark && a.showToast === b.showToast);
const Files = memo(SshFileTree);

function SshSessionWorkspace({ session, view = EMPTY_VIEW, active, layout, onCommitLayout, onAction, fileRevision, historyRevision, theme, isDark, showToast, focused, filesOpen, overlay, onDismissFiles }) {
  useLocale();
  const alive = useRef(true); const stateRef = useRef(view); const opening = useRef(new Set()); const saving = useRef(new Set());
  const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [terminalBusy, setTerminalBusy] = useState('');
  const selectedTerminal = session.terminals?.find(item => item.id === view.activeTerminalId) || session.terminals?.[0];
  useEffect(() => { stateRef.current = view; }, [view]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const directoryChanged = useCallback((path, revision) => onAction({ type: 'directory', sessionId: session.id, path, revision }), [onAction, session.id]);
  const pendingDraft=useRef(new Map());
  useEffect(()=>{
    const jobs=pendingDraft.current;
    return ()=>{for(const job of jobs.values()){clearTimeout(job.timer);job.flush();}jobs.clear();};
  },[]);
  const editFile=(documentId,text)=>{
    onAction({type:'edit-document',sessionId:session.id,documentId,text});
    if(!optIn())return;
    const jobs=pendingDraft.current;
    clearTimeout(jobs.get(documentId)?.timer);
    const flush=()=>{
      jobs.delete(documentId);
      const doc=stateRef.current.documents.find(item=>item.documentId===documentId);
      if(doc)backupDocument(session,{...doc,draft:text});
    };
    jobs.set(documentId,{flush,timer:setTimeout(flush,550)});
  };
  const panes = workspacePanes(view, focused, filesOpen);
  const closeToken = useCallback(async documentId => { try { await window.electronAPI.sshCloseDocument({ sessionId: session.id, documentId }); } catch { /* Session disposal already releases its tokens. */ } }, [session.id]);
  const openFile = useCallback(async (path, replace = false) => {
    if (overlay && !replace) onDismissFiles();
    const existing = stateRef.current.documents.find(item => item.path === path);
    if (existing && !replace) { onAction({ type: 'select-document', sessionId: session.id, documentId: existing.documentId }); return; }
    if (opening.current.has(path)) return;
    if (!existing && stateRef.current.documents.length >= MAX_SSH_DOCUMENTS) { setError(tr("请先关闭部分文件，每个会话最多打开 {0} 个文件", { 0: MAX_SSH_DOCUMENTS })); return; }
    opening.current.add(path); setLoading(true); setError(''); let opened;
    try {
      opened = sshResult(await window.electronAPI.sshOpenDocument({ sessionId: session.id, path }));
      if (opened.sessionId !== session.id) throw new Error(tr("文件所属 SSH 会话不匹配"));
      if (!alive.current) { await closeToken(opened.documentId); return; }
      const current = stateRef.current.documents.find(item => item.path === path);
      if (replace && current?.draft !== existing?.draft) throw new Error(tr("读取期间又有新修改，已保留当前草稿；请复制后重新读取"));
      onAction({ type: replace ? 'replace-document' : 'open-document', sessionId: session.id, document: opened });
      if (replace && existing && existing.documentId !== opened.documentId) void closeToken(existing.documentId);
    } catch (failure) { if (opened?.documentId) void closeToken(opened.documentId); if (alive.current) setError(failure.message); }
    finally { opening.current.delete(path); if (alive.current) setLoading(opening.current.size > 0); }
  }, [session.id, onAction, closeToken, onDismissFiles, overlay]);
  const moved = useCallback(({source,path})=>onAction({type:'move-path',sessionId:session.id,source,path}),[onAction,session.id]);
  const deleted = useCallback(path=>onAction({type:'delete-path',sessionId:session.id,path}),[onAction,session.id]);
  const saveFile = async document => {
    if (session.status !== 'connected' || !document.dirty || document.readOnly || document.remoteMissing || saving.current.has(document.documentId)) return;
    saving.current.add(document.documentId); const text = document.draft;
    onAction({ type: 'save-started', sessionId: session.id, documentId: document.documentId, text });
    try {
      const result = sshResult(await window.electronAPI.sshSaveDocument({ sessionId: session.id, documentId: document.documentId, revision: document.revision, text }));
      backupDocument(session,document,'saved');
      if (alive.current) { onAction({ type: 'save-succeeded', sessionId: session.id, documentId: document.documentId, revision: result.revision, text }); showToast?.(tr("已保存到 {0}：{1}", { 0: session.name, 1: document.path })); }
    } catch (failure) { if (alive.current) onAction({ type: 'save-failed', sessionId: session.id, documentId: document.documentId, error: failure.message, code: failure.code }); }
    finally { saving.current.delete(document.documentId); }
  };
  const closeFile = async document => {
    if (document.saving) return;
    if (document.dirty && !await confirmAppMessage({ type: 'warning', title: tr("放弃未保存修改？"), message: document.path, detail: tr("关闭文件会放弃本地未保存内容，不会写回远端。"), confirmLabel: tr("放弃修改并关闭") })) return;
    const current = stateRef.current.documents.find(item => item.documentId === document.documentId);
    if (!alive.current || !current || current.saving || current.draft !== document.draft) { if (alive.current) setError(tr("文件状态已变化，已保留当前草稿，请重新确认。")); return; }
    onAction({ type: 'close-document', sessionId: session.id, documentId: document.documentId, discard: true }); void closeToken(document.documentId);
  };
  const reload = async document => {
    if (document.dirty && !await confirmAppMessage({ type: 'warning', title: tr("重新读取远端文件？"), message: document.path, detail: tr("重新读取会放弃本地未保存修改。"), confirmLabel: tr("放弃修改并重新读取") })) return;
    const current = stateRef.current.documents.find(item => item.documentId === document.documentId);
    if (!alive.current || !current || current.saving || current.draft !== document.draft) { if (alive.current) setError(tr("文件状态已变化，已保留当前草稿，请重新确认。")); return; }
    void openFile(document.path, true);
  };
  const terminalAction = useCallback(async terminalId => {
    if (terminalBusy) return; setTerminalBusy(terminalId || 'new'); setError('');
    try {
      const result = sshResult(await window.electronAPI[terminalId ? 'sshCloseTerminal' : 'sshOpenTerminal']({ sessionId: session.id, ...(terminalId ? { terminalId } : { cols: 80, rows: 24 }) }));
      if (!terminalId && result.terminalId && alive.current) onAction({ type: 'select-terminal', sessionId: session.id, terminalId: result.terminalId });
    } catch (failure) { if (alive.current) setError(failure.message); }
    finally { if (alive.current) setTerminalBusy(''); }
  }, [session.id, onAction, terminalBusy]);
  const newTerminal = useCallback(()=>terminalAction(),[terminalAction]);
  const terminalPane = <SshTerminalTabs terminals={session.terminals || []} selectedId={selectedTerminal?.id}
    busy={terminalBusy} connected={session.status === 'connected'} theme={theme} titleFor={item => tr(item.title) || tr("终端")}
    onSelect={terminalId => onAction({ type:'select-terminal',sessionId:session.id,terminalId })} onAction={terminalAction}>
    <div className="min-h-0 flex-1 p-2">
      {(session.terminals || []).map(item => <div key={item.id} data-ssh-pty={item.id} hidden={selectedTerminal?.id !== item.id} className="h-full min-h-0">
        <Terminal key={JSON.stringify([session.profileId, session.host, session.port, session.username])}
          session={session} terminal={item} historyRevision={historyRevision} onNewTerminal={newTerminal}
          active={active && panes.terminal && selectedTerminal?.id === item.id} theme={theme} isDark={isDark} showToast={showToast} />
      </div>)}
      {!session.terminals?.length && <p className={`p-5 text-center text-xs ${theme.textMuted}`}>{tr("暂无终端，点击 + 新建。文件区仍可使用。")}</p>}
    </div>
  </SshTerminalTabs>;
  return <div className="flex h-full min-h-0 min-w-0 flex-col gap-2">
    {error && <p role="alert" className="max-h-16 shrink-0 overflow-auto break-words text-xs text-red-500">{tr(error)}</p>}
    <div className="min-h-0 flex-1">
      <SshSplitPanels layout={layout} active={active} onCommit={onCommitLayout} filesOpen={panes.files} terminalOpen={panes.terminal}
        editorOpen={panes.editor || (loading && !focused)} overlay={overlay} onDismissFiles={onDismissFiles}
        left={<Files session={session} active={active && panes.files} path={view.directory} directoryRevision={view.directoryRevision || 0}
          onPath={directoryChanged} onOpen={openFile} onMoved={moved} onDeleted={deleted} refreshKey={fileRevision} theme={theme} showToast={showToast} />}
        top={<SshEditorTabs active={active && panes.editor} session={session} documents={view.documents} activeDocumentId={view.activeDocumentId}
          onSelect={documentId => onAction({ type:'select-document',sessionId:session.id,documentId })}
          onEdit={editFile}
          onSave={saveFile} onClose={closeFile} onReload={reload} loading={loading} theme={theme} showToast={showToast} />}
        bottom={terminalPane} />
    </div>
  </div>;
}

export default memo(SshSessionWorkspace);
