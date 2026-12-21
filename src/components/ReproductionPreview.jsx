import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, FileText, Play } from 'lucide-react';
import { tr, useLocale, formatDateTime } from '../shared/i18n';
import ReproductionNeighborhood from './ReproductionNeighborhood';
import ReproductionTracks from './ReproductionTracks.jsx';

export default function ReproductionPreview({ session, videoUrl, theme, traceFocus, onTrace }) {
  useLocale();
  const video = useRef(null);
  const [content, setContent] = useState({ name: '', text: '', truncated: false });
  const [page, setPage] = useState(0), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const [duration, setDuration] = useState(0);
  const [neighborhood, setNeighborhood] = useState(null), [nearbyLoading, setNearbyLoading] = useState(false);
  const playback = useRef({busy:false,queued:null,timer:null,seek:null,epoch:0,nearby:0});
  const lines = useMemo(() => {
    const input = content.text.split('\n');
    if (content.name !== 'device-timeline.jsonl') return input;
    return input.map(line => {
      try {
        const record = JSON.parse(line);
        if (record.sourceTime === 'host-receipt' && Number.isFinite(record.offsetMs) && typeof record.text === 'string') return `[${(record.offsetMs / 1000).toFixed(3)} s] ${record.text}`;
      } catch { /* Keep the boundary of a truncated preview visible. */ }
      return line;
    });
  }, [content.name, content.text]);
  useEffect(() => {
    const state=playback.current;
    return () => { state.epoch++; state.nearby++; clearTimeout(state.timer); state.queued=null; };
  }, []);
  const align = event => {
    const position=Math.round(event.currentTarget.currentTime*1000);
    const state=playback.current;
    if (state.seek!==null && Math.abs(position-state.seek)<50) {state.seek=null;return;}
    state.seek=null;
    const token=++playback.current.nearby;
    clearTimeout(state.timer);
    state.queued=null;
    setNearbyLoading(true);
    state.timer=setTimeout(async()=>{
      state.queued={position,token};
      if(state.busy)return;
      state.busy=true;
      while(state.queued){
        const latest=state.queued;state.queued=null;
        try{
          const result=await window.electronAPI.reproductionRead({id:session.id,videoMs:latest.position});
          if(latest.token!==playback.current.nearby)continue;
          if(!result?.ok)throw Error();
          setNeighborhood(result.neighborhood);setError('');
        }catch{
          if(latest.token===playback.current.nearby){setNeighborhood(null);setError(tr('附近证据读取失败。'));}
        }finally{if(latest.token===playback.current.nearby)setNearbyLoading(false);}
      }
      state.busy=false;
    },160);
  };
  const readNearby = async marker => {
    const token = ++playback.current.nearby; setNearbyLoading(true); setError('');
    clearTimeout(playback.current.timer);playback.current.queued=null;
    playback.current.seek=marker.videoOffsetMs;
    seek(marker);
    try {
      const result = await window.electronAPI.reproductionRead({ id: session.id, markerId: marker.id });
      if (token !== playback.current.nearby) return;
      if (!result?.ok) throw new Error(result?.error || tr('附近证据读取失败。'));
      setNeighborhood(result.neighborhood);
    } catch (failure) { if (token === playback.current.nearby) setError(failure.message); }
    finally { if (token === playback.current.nearby) setNearbyLoading(false); }
  };
  const read = async name => {
    const token = ++playback.current.epoch; setLoading(true); setError('');
    try {
      const result = await window.electronAPI.reproductionRead({ id: session.id, name });
      if (token !== playback.current.epoch) return;
      if (!result?.ok) throw new Error(result?.error || tr('证据读取失败。'));
      setContent({ name, text: result.text, truncated: result.truncated }); setPage(0);
    } catch (failure) { if (token === playback.current.epoch) setError(failure.message); }
    finally { if (token === playback.current.epoch) setLoading(false); }
  };
  const seek = marker => {
    if (!video.current || !Number.isFinite(marker.videoOffsetMs)) return;
    video.current.currentTime = Math.min(Math.max(0, duration - 0.01), marker.videoOffsetMs / 1000);
    video.current.focus();
  };
  return <section className="space-y-4" aria-label={tr('复现证据预览')}>
    {session.unsaved && <p role="alert" className="text-xs text-amber-500">{tr('采集已结束，但状态尚未写入磁盘。请重试保存后再退出。')}</p>}
    <div className={`rounded-xl border p-3 ${theme.card}`}><h4 className="font-semibold">{session.title}</h4><p className={`mt-1 break-all text-xs ${theme.textMuted}`}>{session.deviceId} · {formatDateTime(session.startedAt)}</p></div>
    <p className={`text-xs leading-5 ${theme.textMuted}`}>{session.automatic ? tr('自动留证按本机接收和采样时间对齐；偏移量不表示设备时钟已经同步。') : tr('标记使用本机时间，视频定位为近似偏移；不同来源的设备时钟未经同步。')}</p>
    {videoUrl && <video ref={video} onSeeked={align} onPause={align} src={videoUrl} controls preload="metadata" onLoadedMetadata={() => setDuration(Number.isFinite(video.current?.duration) ? video.current.duration : 0)} onError={() => setError(tr('视频暂时无法播放，其他证据仍可查看或导出。'))} className="max-h-64 w-full rounded-xl bg-black" />}
    <ReproductionTracks session={session} video={video} duration={duration} theme={theme} traceFocus={traceFocus} onTrace={onTrace}
      onSeek={seconds=>{if(video.current)video.current.currentTime=seconds;}}/>
    <div className="space-y-2"><h4 className="flex items-center gap-2 text-sm font-medium"><Clock size={15} />{tr('问题标记')}</h4>
      {!session.markers.length && <p className={`text-xs ${theme.textMuted}`}>{tr('尚未添加问题标记。')}</p>}
      <div className="max-h-48 space-y-2 overflow-auto">{session.markers.map(marker => <div key={marker.id} className={`flex flex-wrap items-start gap-2 rounded-lg border p-2 ${theme.card}`}><span className={`shrink-0 text-xs ${theme.textMuted}`}>{(marker.offsetMs / 1000).toFixed(1)} s</span><span className="min-w-0 flex-1 break-words text-xs">{marker.note}</span><button type="button" onClick={() => readNearby(marker)} disabled={nearbyLoading} className={`rounded px-2 py-1 text-xs disabled:opacity-40 ${theme.button.secondary}`}>{tr('查看附近证据')}</button>{videoUrl && marker.videoOffsetMs !== null && <button type="button" onClick={() => seek(marker)} disabled={!duration || marker.videoOffsetMs / 1000 > duration} className={`rounded px-2 py-1 text-xs disabled:opacity-40 ${theme.button.secondary}`}><Play size={12} className="mr-1 inline" />{tr('定位视频')}</button>}</div>)}</div>
    </div>
    <ReproductionNeighborhood value={neighborhood} loading={nearbyLoading} theme={theme} onReadFile={read} />
    <div className="space-y-2"><h4 className="flex items-center gap-2 text-sm font-medium"><FileText size={15} />{tr('本次采集的文件')}</h4>
      {!session.files.length && <p className={`text-xs ${theme.textMuted}`}>{tr('尚无已保存的证据文件。')}</p>}
      <div className="flex flex-wrap gap-2">{session.files.filter(file => !/^video\.(?:mp4|webm)$/.test(file.name)).map(file => <button key={file.name} type="button" disabled={loading} onClick={() => read(file.name)} className={`rounded-lg border px-3 py-2 text-xs ${theme.button.secondary}`}>{file.label} · {(file.bytes / 1024).toFixed(1)} KiB{file.truncated ? ` · ${tr('内容不完整')}` : ''}</button>)}</div>
      {content.name && <div className={`rounded-lg border p-3 ${theme.input}`}><p className={`mb-2 text-xs ${theme.textMuted}`}>{content.name}{content.truncated ? ` · ${tr('预览仅显示最近 64 KiB，导出包含已保存文件。')}` : ''}</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs leading-5">{lines.slice(page * 100, (page + 1) * 100).join('\n')}</pre><div className="mt-2 flex items-center justify-end gap-2 text-xs"><button type="button" disabled={!page} onClick={() => setPage(value => value - 1)} className="disabled:opacity-30">{tr('上一页')}</button><span>{page + 1} / {Math.max(1, Math.ceil(lines.length / 100))}</span><button type="button" disabled={(page + 1) * 100 >= lines.length} onClick={() => setPage(value => value + 1)} className="disabled:opacity-30">{tr('下一页')}</button></div></div>}
    </div>
    {session.warnings.map((warning, index) => <p key={index} className="whitespace-pre-wrap break-words text-xs text-amber-600 dark:text-amber-400">{warning}</p>)}
    {error && <p role="alert" className="text-xs text-red-500">{tr(error)}</p>}
  </section>;
}
