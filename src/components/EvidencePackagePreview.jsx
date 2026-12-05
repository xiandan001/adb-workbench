import { Archive, Clock3, FileText, Image as ImageIcon, Loader2, Play, Video, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { formatBytes } from '../shared/artifactWorkspace';
import { tr, useLocale } from '../shared/i18n';
import EvidenceTimeline from './EvidenceTimeline';

const mediaTypes = new Set(['image/png', 'image/jpeg', 'video/mp4', 'video/webm']);
const previewable = file => ['text', 'image', 'video'].includes(file.kind);
const fileName = name => name.slice('evidence/'.length);

function preferredFile(files) {
  return (files.find(file => file.kind === 'text' && /\.(?:md|txt)$/i.test(file.name)) || files.find(previewable))?.name || '';
}

function fileStatus(kind) {
  switch (kind) {
    case 'large-image': return tr('图片超过 8 MiB，仅列出');
    case 'large-video': return tr('视频超过 32 MiB，仅列出');
    case 'unsupported': return tr('此文件类型不支持预览');
    default: return '';
  }
}

function TextPreview({ visible, onWholeFile }) {
  if (!visible.highlightedLine) return <>
    {visible.truncated && <p className="mb-2 text-xs text-amber-500">{tr('文件较大，仅预览前 512 KB；原文件未修改。')}</p>}
    <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-500/10 p-3 text-xs leading-6">{visible.text}</pre>
  </>;
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span>{tr('当前只显示第 {0} 行附近的内容。', { 0: visible.highlightedLine })}</span>
      <button type="button" onClick={onWholeFile} className="rounded bg-slate-500/10 px-2 py-1 hover:bg-slate-500/15">{tr('查看文件预览')}</button>
    </div>
    <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-500/10 p-2 text-xs leading-6">
      {visible.text.split('\n').map((value, index) => {
        const number = visible.startLine + index;
        return <span key={number} data-evidence-line={number} className={`block rounded px-2 ${number === visible.highlightedLine ? 'bg-emerald-500/20' : ''}`}>
          <span className="mr-3 select-none opacity-60">{number}</span>{value}
        </span>;
      })}
    </pre>
  </div>;
}

export default function EvidencePackagePreview({ review, isDark, onClose }) {
  const locale = useLocale();
  const initial = review.timeline?.events.find(event => event.id === review.timeline.firstAnomalyId) || review.timeline?.events[0];
  const initialReference = initial?.references[0];
  const titleId = useId(), dialog = useRef(null), video = useRef(null), targetTime = useRef(initialReference?.seekMs / 1000);
  const [selectedId, setSelectedId] = useState(initial?.id);
  const [name, setName] = useState(() => initialReference?.name || preferredFile(review.files));
  const [line, setLine] = useState(initialReference?.line);
  const [preview, setPreview] = useState(null), [error, setError] = useState('');
  const [loading, setLoading] = useState(Boolean(name));
  const visible = preview?.name === name && preview.line === line ? preview : null;
  const panel = isDark ? 'bg-[#202124] text-[#E8EAED] border-[#5F6368]' : 'bg-white text-slate-800 border-slate-200';
  const subtle = isDark ? 'text-slate-300' : 'text-slate-600';

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!name) return undefined;
    let active = true, url = '';
    window.electronAPI.artifactReadEvidencePackage({ id: review.id, name, ...(line !== undefined ? { line } : {}) }).then(result => {
      if (!active) return;
      if (!result?.ok) { setError(result?.error || tr('读取失败')); return; }
      if (result.kind !== 'text') {
        if (!mediaTypes.has(result.mime) || !(result.bytes instanceof Uint8Array)) { setError(tr('读取失败')); return; }
        url = URL.createObjectURL(new Blob([result.bytes], { type: result.mime }));
      }
      setPreview({ name, line, kind: result.kind, text: result.text, truncated: result.truncated, url,
        startLine: result.startLine, highlightedLine: result.highlightedLine });
    }).catch(() => { if (active) setError(tr('读取失败')); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [review.id, name, line]);

  function choose(next, { line: nextLine, seekMs } = {}) {
    targetTime.current = Number.isFinite(seekMs) ? seekMs / 1000 : null;
    if (next === name && nextLine === line) { seek(); return; }
    setLoading(true); setError(''); setPreview(null); setName(next); setLine(nextLine);
  }

  function chooseReference(reference) {
    if (review.files.some(file => file.name === reference.name && previewable(file))) choose(reference.name, reference);
  }

  function chooseEvent(event) {
    setSelectedId(event.id);
    if (event.references[0]) chooseReference(event.references[0]);
  }
  function seek() {
    if (!Number.isFinite(targetTime.current) || !video.current || !Number.isFinite(video.current.duration)) return;
    video.current.currentTime = Math.min(video.current.duration, Math.max(0, targetTime.current));
    targetTime.current = null;
  }

  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}
    className={`m-auto w-[min(1120px,94vw)] max-h-[90vh] overflow-y-auto rounded-xl border p-0 backdrop:bg-black/50 ${panel}`}>
    <header className="flex items-start justify-between gap-4 border-b border-slate-500/25 p-4">
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-xs text-emerald-500"><Archive size={14} />{tr('离线证据包 · 只读')}</p>
        <h3 id={titleId} className="mt-1 break-words text-lg font-semibold">{review.title}</h3>
        <p className={`mt-1 break-words text-xs ${subtle}`}>{new Date(review.exportedAt).toLocaleString(locale)} · {review.deviceId || tr('未记录设备')}</p>
      </div>
      <button type="button" aria-label={tr('关闭预览')} onClick={onClose} className="shrink-0 rounded p-1 hover:bg-slate-500/15"><X size={20} /></button>
    </header>
    <div className={`grid min-h-[320px] min-w-0 gap-0 md:grid-cols-[minmax(190px,1fr)_minmax(0,2fr)] ${review.timeline ? 'lg:grid-cols-[minmax(235px,1.1fr)_minmax(145px,.68fr)_minmax(0,2fr)]' : ''}`}>
      {review.timeline && <div className="min-w-0 md:col-span-2 lg:col-span-1"><EvidenceTimeline timeline={review.timeline}
        selectedId={selectedId} onSelect={chooseEvent} onOpen={chooseReference} isDark={isDark} subtle={subtle} /></div>}
      <aside aria-label={tr('证据文件')} className="min-w-0 border-b border-slate-500/25 p-3 md:border-b-0 md:border-r">
        <p className="mb-2 text-sm font-medium">{tr('证据文件')} <span className={`text-xs ${subtle}`}>· {review.files.length}</span></p>
        <ul className="max-h-40 space-y-1 overflow-auto md:max-h-[56vh]">
          {review.files.map(file => {
            const Icon = file.kind === 'image' ? ImageIcon : file.kind === 'video' ? Video : FileText;
            const state = fileStatus(file.kind);
            return <li key={file.name}><button type="button" onClick={() => choose(file.name)} aria-current={file.name === name ? 'true' : undefined}
              disabled={!previewable(file)} className={`flex w-full min-w-0 items-start gap-2 rounded-lg p-2 text-left text-xs disabled:opacity-60 ${name === file.name ? 'bg-emerald-500/15' : 'enabled:hover:bg-slate-500/10'}`}>
              <Icon size={15} className="mt-0.5 shrink-0" />
              <span className="min-w-0"><span className="block break-all font-medium">{fileName(file.name)}</span>
                <span className={subtle}>{formatBytes(file.bytes)}{state ? ` · ${state}` : ''}</span></span>
            </button></li>;
          })}
        </ul>
      </aside>
      <section className="min-w-0 p-3 sm:p-4">
        <p className={`mb-3 text-xs ${subtle}`}>{tr('本地只读预览，不执行附件，也不会上传。')}</p>
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        {loading && <div role="status" className="flex justify-center gap-2 py-12 text-sm"><Loader2 className="motion-safe:animate-spin" size={17} />{tr('正在读取预览…')}</div>}
        {!name && <p className={`py-12 text-center text-sm ${subtle}`}>{tr('这个证据包没有可在应用内预览的文件。')}</p>}
        {visible?.kind === 'text' && <TextPreview visible={visible} onWholeFile={() => choose(name)} />}
        {visible?.kind === 'image' && <img alt={fileName(name)} src={visible.url} className="mx-auto max-h-[50vh] max-w-full object-contain" onError={() => setError(tr('预览失败'))} />}
        {visible?.kind === 'video' && <video ref={video} controls preload="metadata" src={visible.url} onLoadedMetadata={seek}
          onError={() => setError(tr('视频暂时无法播放，其他证据仍可查看或导出。'))} className="max-h-[44vh] w-full rounded-lg bg-black" />}
        {!review.timeline && review.reproduction?.markers.length > 0 && <div className="mt-4 space-y-1 border-t border-slate-500/25 pt-3">
          <h4 className="flex items-center gap-2 text-sm font-medium"><Clock3 size={15} />{tr('问题标记')}</h4>
          <ul className="max-h-36 space-y-1 overflow-auto">
            {review.reproduction.markers.map(marker => <li key={marker.id} className="flex items-start gap-2 rounded-md bg-slate-500/10 p-2 text-xs">
              <span className={`shrink-0 tabular-nums ${subtle}`}>{(marker.offsetMs / 1000).toFixed(1)} s</span>
              <span className="min-w-0 flex-1 break-words">{marker.note}</span>
              {review.reproduction.videoName && Number.isFinite(marker.videoOffsetMs) &&
                <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 hover:bg-slate-500/15"
                  onClick={() => choose(review.reproduction.videoName, { seekMs: marker.videoOffsetMs })}><Play size={12} />{tr('定位视频')}</button>}
            </li>)}
          </ul>
        </div>}
      </section>
    </div>
  </dialog>;
}
