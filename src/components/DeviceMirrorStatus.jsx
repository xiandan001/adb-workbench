import { useRef, useState } from 'react';
import { RotateCcw, FileText, X, ScanLine, MonitorX, Loader2, CircleCheck, CircleAlert, CircleMinus } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import './DeviceMirrorStatus.css';

export default function DeviceMirrorStatus({ session, device, ...actions }) {
  if (!session || session.deviceId !== device.id || session.reason === 'USER_STOP' ||
      Number.isSafeInteger(device.generation) && session.generation !== device.generation) return null;
  const abnormalExit = session.phase === 'exited' && (
    (session.exitCode != null && session.exitCode !== 0) ||
    (session.reason && !['NONE', 'CLEAN_EXIT', 'WINDOW_CLOSED', 'USER_STOP'].includes(session.reason))
  );
  if (session.phase !== 'failed' && !abnormalExit) return null;
  // A late reply from a previous connection must never describe the new session.
  return <MirrorRecovery key={JSON.stringify([device.id, device.generation, device.status, session.id])}
    device={device} session={session} {...actions} />;
}

function guidance(reason) {
  switch (reason) {
    case 'ADB_SYNC_CLOSED': return tr('ADB 文件传输通道已关闭。请重新连接设备，并检查设备是否允许文件传输。');
    case 'ADB_PUSH_FAILED': return tr('投屏服务文件未能传到设备。请检查连接和设备写入权限。');
    case 'ADB_STORAGE_FULL': return tr('设备存储空间不足。请释放空间后重试。');
    case 'ADB_WRITE_DENIED': return tr('无法写入设备临时目录。请核对设备的调试权限。');
    case 'ADB_TIMEOUT': return tr('ADB 响应超时。请检查连接是否稳定。');
    case 'AUTHORIZATION': return tr('设备拒绝了请求。请在设备上检查调试授权。');
    case 'DEVICE_DISCONNECTED': return tr('设备连接已中断。请重新连接后重试。');
    case 'TRANSPORT': return tr('投屏连接中断。请检查数据线或网络连接。');
    case 'VIDEO_ENCODER': return tr('设备视频编码失败。请降低投屏分辨率后重试。');
    case 'VIDEO_DECODER': return tr('电脑视频解码失败。请检查显卡驱动或降低投屏分辨率。');
    case 'AUDIO_CAPTURE': return tr('设备音频采集失败。请关闭投屏音频后重试。');
    case 'SPAWN_FAILED': return tr('投屏工具未能启动。请运行环境自检。');
    case 'FIRST_FRAME_TIMEOUT': return tr('等待首帧超时。请检查设备画面和连接。');
    default: return '';
  }
}

function CheckResult({ result, previous }) {
  if (!result.ok) return <p>{tr('诊断未完成，请确认设备仍在线后重试。')}</p>;
  const checks = [[tr('设备连接'), result.connection], [tr('文件传输'), result.transfer], [tr('临时目录'), result.directory]];
  const passed = checks.every(([, value]) => value === 'ok') && result.reason === 'NONE';
  const hint = result.reason !== previous && guidance(result.reason);
  return <div className="mirror-check">
    <strong>{tr('本次诊断')}</strong>
    <dl>
      {checks.map(([label, value]) => {
        const Icon = value === 'ok' ? CircleCheck : value === 'failed' ? CircleAlert : CircleMinus;
        return <div key={label}>
          <dt>{label}</dt>
          <dd data-state={value}><Icon size={14} aria-hidden="true"/>
            {value === 'ok' ? tr('正常') : value === 'failed' ? tr('异常') : tr('未确认')}
          </dd>
        </div>;
      })}
    </dl>
    {passed ? <p>{tr('当前连接和传输检查正常，可重试投屏。')}</p> : hint && <p>{hint}</p>}
  </div>;
}

function MirrorRecovery({ session, device, onRetry, onDiagnostics, onDismiss }) {
  useLocale();
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState('');
  const pending = useRef(false);
  const retryFailed = session.globalFallback && session.readiness === 'none';
  const online = device.status === 'device';
  const hint = guidance(session.reason);
  async function act(mode) {
    if (!online || pending.current) return;
    pending.current = true;
    setBusy(mode);
    try {
      if (mode === 'check') {
        setResult(null);
        const next = await window.electronAPI.mirrorDiagnose({ deviceId: device.id, sessionId: session.id });
        setResult(next || { ok: false });
      } else {
        const retry = onRetry(mode);
        if (retry?.then) await retry;
      }
    } catch {
      if (mode === 'check') setResult({ ok: false });
    } finally {
      pending.current = false;
      setBusy('');
    }
  }
  const checking = busy === 'check';
  const disabled = !online || Boolean(busy);
  return <section aria-label={tr('投屏会话')} className="mirror-recovery wb-compact">
    <div className="mirror-issue" role="status">
      <span><MonitorX aria-hidden="true" size={17}/></span>
      <div>
        <strong title={session.exitCode != null ? tr(' · 退出码 {0}', { 0: session.exitCode }).replace(/^ · /, '') : undefined}>
          {hint && session.readiness === 'none' ? tr('投屏启动失败') : tr('投屏已异常结束')}
        </strong>
        {session.transferRetry && <small>{tr('已自动重试 1 次')}</small>}
        {!hint && session.exitCode != null && <small>{tr(' · 退出码 {0}', { 0: session.exitCode })}</small>}
        {hint && <p>{hint}</p>}
        {retryFailed && !session.transferRetry && <p>{tr('已使用全局设置重试，投屏仍未能启动。')}</p>}
      </div>
      {onDismiss && <button type="button" onClick={() => onDismiss(session.id)} aria-label={tr('收起')} title={tr('收起')}
        className="wb-icon-btn wb-ghost"><X aria-hidden="true"/></button>}
    </div>
    <div className="wb-actions">
      {onRetry && <button type="button" disabled={disabled} onClick={() => act(retryFailed ? 'global' : 'remembered')}
        className="wb-btn wb-primary"><RotateCcw aria-hidden="true"/>{tr('重试投屏')}</button>}
      {session.transport === 'adb' && <button type="button" disabled={disabled} onClick={() => act('check')}
        className="wb-btn">{checking ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin"/> : <ScanLine aria-hidden="true"/>}
        {checking ? tr('正在诊断…') : result ? tr('重新诊断') : tr('一键诊断')}</button>}
      {onRetry && !retryFailed && ['saved', 'available', 'error'].includes(session.profileStatus) &&
        <button type="button" disabled={disabled} onClick={() => act('global')} className="wb-btn wb-ghost">{tr('使用全局设置重试')}</button>}
      {onDiagnostics && <button type="button" onClick={onDiagnostics} title={tr('查看全局诊断')}
        className="wb-icon-btn wb-ghost mirror-report"><FileText aria-hidden="true"/><span className="sr-only">{tr('查看全局诊断')}</span></button>}
    </div>
    <div aria-live="polite" aria-busy={checking}>{result && <CheckResult result={result} previous={session.reason}/>}</div>
  </section>;
}
