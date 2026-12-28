import { useMemo } from 'react';
import { Activity, Hand, Monitor, Power, TriangleAlert, Wifi } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

const queries = [
  'FATAL EXCEPTION OR Fatal signal OR tombstone OR crash',
  'ANR OR jank OR Skipped frames OR blocked',
  'InputDispatcher OR InputReader OR MotionEvent OR touch',
  'SurfaceFlinger OR HWC OR BufferQueue OR HDMI',
  'ConnectivityService OR wlan OR DNS OR timeout',
  'BootAnimation OR SystemServer OR boot_progress OR init:',
];
const icons = [TriangleAlert, Activity, Hand, Monitor, Wifi, Power];
const terms = queries.map(query => query.toLowerCase().split(' or '));

export default function LogSceneFilters({ value, onScene, groups }) {
  useLocale();
  const names = [tr('崩溃'), tr('卡顿'), tr('触摸'), tr('显示'), tr('网络'), tr('系统启动')];
  const recommended = useMemo(() => {
    const samples = (groups || []).slice(0, 20).map(group => group.representative?.raw?.slice(0, 1024)).join(' ').toLowerCase();
    return terms.findIndex(words => words.some(word => samples.includes(word)));
  }, [groups]);
  return <section className="log-scenes" aria-label={tr('快速场景')}>
    <h3>{tr('快速场景')}</h3>
    <div className="log-scene-grid">
      {queries.map((query, index) => {
        const Icon = icons[index], name = names[index];
        return <button key={query} type="button" className="wb-btn" aria-pressed={value === query}
          title={query} onClick={() => onScene(query, name)}>
          <Icon size={15} /><span>{name}</span>
          {index === recommended && <i aria-label={tr('推荐')} title={tr('推荐')} />}
        </button>;
      })}
    </div>
  </section>;
}
