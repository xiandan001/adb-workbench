import { FileDown, FileUp, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

export default function LabRoomFile({ status, call, busy, btn, theme }) {
  useLocale();
  const { role, offer, id } = status.room;
  const { phase, bytes } = status.roomTransfer || {};
  const manager = role==='manager';
  if (!manager && (role!=='host' || !offer)) return null;
  const act = kind => call('roomFile',{ kind, id, fileId:offer?.id });
  return <div className="flex flex-wrap items-center gap-2">
    {manager && !offer && <>
      <button type="button" disabled={!!busy} className={btn} onClick={()=>act('offer')}>
        <FileUp size={14}/>{tr('发送测试文件')}
      </button>
      <span className={theme.textMuted}>{tr('仅执行端可接收，单个文件不超过 128 MiB。')}</span>
    </>}
    {offer && <>
      <strong className="break-all">{offer.name}</strong>
      <span className={theme.textMuted}>{(offer.size/1048576).toFixed(2)} MiB</span>
      <code className={'select-text '+theme.textMuted} title={offer.sha}>{offer.sha.slice(0,12)}…</code>
      {manager?<button className={btn} type="button" disabled={!!busy} onClick={()=>act('withdraw')}>{tr('撤回文件')}</button>:
        phase==='running'?<>
          <progress max={offer.size} value={bytes} aria-label={offer.name} className="wb-meter max-w-44"/>
          <button type="button" className={btn} onClick={()=>act('cancel')} disabled={!!busy}><X size={15}/>{tr('取消接收')}</button>
        </>:phase==='saved'?<span role="status">{tr('已校验并保存，未安装或打开。')}</span>:<>
          <button className={btn} type="button" disabled={!!busy} onClick={()=>act('receive')}>
            <FileDown size={14}/>{tr('选择目录接收')}
          </button>
          {phase==='failed' && <span role="alert">{tr('接收失败，请核对连接、文件校验及同名文件。')}</span>}
        </>}
    </>}
  </div>;
}
