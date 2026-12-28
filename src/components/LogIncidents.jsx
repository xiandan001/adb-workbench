import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BookmarkPlus, Timer } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { createIncidentShelf, incidentAnchor } from '../shared/logIncidentEvents.js';
import { captureLogMarker } from '../shared/logMarkers.js';
import { metricSamples } from '../shared/logIncidentTimeline.js';
import { IncidentWindow, Reproduction } from './LogIncidentEvents.jsx';
import LogIncidentTimeline from './LogIncidentTimeline.jsx';
import LogIncidentSpecialties from './LogIncidentSpecialties.jsx';
import './LogIncidents.css';

export function useLogIncidents(options) {
  useLocale();
  const {entries,running,deviceId,device,documentId,source,sourceIdentity,truncated,onMessage,onOpenIssues,isDark}=options;
  const [span,setSpan]=useState({before:30,after:10});
  const [view, setView] = useState(null);
  const shelf=useMemo(()=>createIncidentShelf({documentId,sourceIdentity,deviceId}),[documentId,sourceIdentity,deviceId]);
  const events=useSyncExternalStore(shelf.subscribe,shelf.snapshot);
  const anchored=useRef(new WeakSet());
  const {onMarker}=options;
  useEffect(()=>{
    for(const event of events){
      if (!event.complete || !event.rows.length || anchored.current.has(event.rows)) continue;
      anchored.current.add(event.rows);
      const row=incidentAnchor(event.rows,event.at);
      onMarker?.(captureLogMarker(row,event.rows,event.deviceId,tr('复现事件'),event.id,event.at));
    }
  },[events,onMarker]);
  const active=running && source==='realtime' && Boolean(deviceId);
  useLayoutEffect(()=>{
    shelf.ingest(entries);
    if (!active) shelf.finish(Date.now(),true);
  },[shelf,active,entries]);
  useEffect(()=>{
    if (!active) return;
    const pending=events.filter(event=>!event.complete);
    if (!pending.length) return;
    // Include the final paced display batch without admitting later timestamps.
    const timer=setTimeout(()=>shelf.finish(Date.now()),Math.max(0,Math.min(...pending.map(event=>event.to))-Date.now()+300));
    return ()=>clearTimeout(timer);
  },[shelf,active,events]);
  const mark=useCallback(()=>{
    if (!active) return;
    const id=crypto.randomUUID(),at=Date.now();
    if (!shelf.mark({id,at,deviceId,model:device?.model,...span,truncated})) {
      onMessage(tr('事件保留空间已满，请先保存并移除旧事件。'));
      return;
    }
    setView({documentId, tab:'events'});
    onOpenIssues();
    void window.electronAPI?.logIncidentForeground?.({deviceId,sourceIdentity})
      .then(app=>{if (app?.ok) shelf.annotate(id,{app});}).catch(()=>{});
    void window.electronAPI?.perfHistory?.({deviceId}).then(result=>{
      const samples=metricSamples(result?.history||[],deviceId);
      const sample=samples.filter(point=>point.at<=at && at-point.at<15000).at(-1);
      if(sample) shelf.annotate(id,{sample});
    }).catch(()=>{});
  },[active,documentId,deviceId,device?.model,shelf,span,truncated,onOpenIssues,onMessage,sourceIdentity]);
  useEffect(()=>{
    if (!active) return;
    const handle=e=>{
      if (e.key!=='F8' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || e.defaultPrevented ||
          document.querySelector('dialog[open], [aria-modal="true"]')) return;
      e.preventDefault(); mark();
    };
    window.addEventListener('keydown',handle);
    return ()=>window.removeEventListener('keydown',handle);
  },[mark,active]);
  const capture=active && <button type="button" className="wb-btn li-mark" aria-keyshortcuts="F8" onClick={mark}>
    <BookmarkPlus size={15}/>{tr('标记复现')} <kbd>F8</kbd>{!!events.length&&' · '+events.length}
  </button>;
  const eventPanel=(active || events.length > 0) && <section className="li-panel wb-compact">
    <div className="li-split"><strong><Timer size={15}/>{tr('复现事件')}</strong>{active && <span className="li-muted">{tr('下次打点')}</span>}</div>
    {active && <IncidentWindow {...{span,setSpan,isDark}}/>}
    {events.length===0 && <p className="li-muted">{tr('问题出现时按 F8，自动保留前后日志。')}</p>}
    {events.map(event=><Reproduction key={event.id} {...{event,shelf}} {...options}/>)}
  </section>;
  const specialtyPanel = !!entries.length && <LogIncidentSpecialties key={documentId} {...options}/>;
  const tab = view?.documentId === documentId && ((view.tab === 'events' && eventPanel) || (view.tab === 'display' && specialtyPanel))
    ? view.tab : 'issues';
  const timeline=<LogIncidentTimeline key={documentId} events={events} {...options}/>;
  return {capture, eventPanel, specialtyPanel, tab, selectTab: tab => setView({documentId, tab}), events, timeline};
}
