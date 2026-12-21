import { tr, useLocale } from '../shared/i18n.js';
import { recordingModeSelection } from '../shared/recordingWorkspace.js';

export default function RecordingModeControl({ recording, preferredWithLogs, onChange, compact, theme }) {
  useLocale();
  const mode = recordingModeSelection(recording, preferredWithLogs);
  const label = tr('录屏模式');
  const note = mode.withLogs && <span className="device-record-options-note">{tr('日志上限 100 MB · 不调用 AI')}</span>;
  return <div className={`device-record-options mt-2 text-xs ${theme.textMuted}`} data-recording-mode={mode.withLogs ? 'logs' : 'screen'}>
    {compact ? <>
      <div className="device-record-caption"><span>{label}</span>{note}</div>
      <div role="group" aria-label={label} className="device-record-modes">
        {[[false,tr('仅录屏')],[true,tr('录屏＋日志')]].map(([logs,text])=>
          <button key={text} type="button" aria-pressed={mode.withLogs === logs} disabled={mode.locked}
            onClick={() => { if (!mode.locked && mode.withLogs !== logs) onChange(logs); }}>{text}</button>)}
      </div>
    </> : <>
      <label className="device-record-options-label inline-flex items-center gap-2" title={tr('默认关闭。随录屏开始和停止抓取日志，最多保存 100 MB，不会请求 AI 分析。')}>
        <input type="checkbox" checked={mode.withLogs} disabled={mode.locked} onChange={event => { if (!mode.locked) onChange(event.target.checked); }} className="accent-emerald-500" />{tr('录屏同时抓取日志')}
      </label>{note}
    </>}
  </div>;
}
