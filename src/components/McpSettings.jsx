import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import LogMcpGuidance from './LogMcpGuidance.jsx';

export default function McpSettings({ theme, isDark, canUse, onMembership }) {
  const locale = useLocale();
  const [configTab,setConfigTab] = useState('trae'), [info,setInfo] = useState(null);
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const revision = useRef(0), changing = useRef(false);
  const refresh = useCallback(async () => {
    const id = ++revision.current;
    try {
      const state = await window.electronAPI.mcpGetInfo();
      if (revision.current === id) { setInfo(state); setError(''); }
    } catch { if (revision.current === id) setError(tr('无法读取 MCP 服务状态，请重试。')); }
  },[]);
  useEffect(() => {
    const check = () => { if (!changing.current) void refresh(); };
    const invalidate = () => { revision.current++; };
    check();
    window.addEventListener('focus',check);
    return () => { invalidate(); window.removeEventListener('focus',check); };
  }, [refresh,locale,canUse]);
  async function toggle() {
    if (changing.current || !info) return;
    if (!info.running && !canUse) { onMembership(); return; }
    changing.current = true;
    setBusy(true); setError('');
    try {
      const result = info.running ? await window.electronAPI.mcpStop() : await window.electronAPI.mcpStart();
      await refresh();
      if (!result.ok) setError(result.error || tr('无法切换 MCP 服务，请检查端口是否被占用。'));
    } catch { setError(tr('无法切换 MCP 服务，请检查端口是否被占用。')); }
    finally { changing.current=false; setBusy(false); }
  }
  return <div className="min-w-0 space-y-4">
    <div className="wb-actions">
      <h2 className="mr-auto text-base font-semibold">{tr('AI 与 Agent')}</h2>
      <button type="button" aria-label={tr('刷新')} disabled={busy} className="wb-icon-btn" onClick={refresh}><RefreshCw size={16}/></button>
      <button type="button" aria-pressed={Boolean(info?.running)} disabled={busy || !info} onClick={toggle}
        className={info?.running ? theme.button.secondary : theme.button.primary}>
        {busy && <Loader2 size={16} className="animate-spin"/>}{info?.running ? tr('停止 MCP 服务') : tr('开启 MCP 服务')}
      </button>
    </div>
    {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
    {info && <LogMcpGuidance {...info} isDark={isDark} configTab={configTab} onConfigTab={setConfigTab}/>}
  </div>;
}
