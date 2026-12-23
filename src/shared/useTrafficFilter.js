import { useEffect, useMemo, useState } from 'react';
import { compileTrafficSearch, filterTraffic, readIpHistory } from './trafficRecords.js';

const empty = {query:'', direction:'', status:''};

export function useTrafficFilter({ entries, transactions, locale, active, owner }) {
  const [value,setValue] = useState(null);
  const criteria = value && value.owner===owner ? value.criteria : empty;
  const filtered = Boolean(criteria.query.trim() || criteria.direction || criteria.status);
  const matcher = useMemo(()=>compileTrafficSearch(criteria.query),[criteria.query]);
  const [revision,finish] = useState(0);
  // A late IP archive or a large serial burst can arrive after the initial search.
  // Chunk these too, but allow small deltas to use the existing cache immediately.
  const scanning = useMemo(()=>{
    void revision;
    if (!matcher) return false;
    let bytes=0;
    for (const row of entries) {
      if (!matcher.cached(row)) bytes+=Math.max(512,row.hex.length);
      if (bytes>128*1024) return true;
    }
    return false;
  },[matcher,entries,revision]);
  useEffect(()=>{
    if (!active || !matcher || !scanning) return;
    let cursor=entries.length, timer;
    function scan() {
      let budget=128*1024;
      while (cursor && budget>0) {
        const row=entries[--cursor];
        if (matcher.cached(row)) continue;
        matcher.matches(row);
        budget-=Math.max(1024,row.hex.length);
      }
      if (cursor) timer=setTimeout(scan,0);
      else finish(n=>n+1);
    }
    timer=setTimeout(scan,0);
    return ()=>clearTimeout(timer);
  },[active,matcher,entries,scanning]);
  const result = useMemo(()=>scanning ? {rows:[],transactions:[]} :
    filterTraffic(entries,transactions,criteria,matcher,locale),[scanning,entries,transactions,criteria,matcher,locale]);
  return {...result,criteria,filtered,scanning,
    change:patch=>setValue({criteria:{...criteria,...patch},owner}), reset:()=>setValue(null)};
}

export function useIpHistory(snapshot, active, api) {
  const [history, setHistory] = useState(null);
  useEffect(()=>{
    if (!snapshot || !active) return;
    let current=true;
    readIpHistory(snapshot,args=>(api || window.electronAPI).ipControlRead(args),()=>current)
      .then(result=>{if (current && result) setHistory({snapshot,...result});});
    return ()=>{current=false;};
  },[snapshot,active,api]);
  if (!snapshot && history) setHistory(null);
  if (!snapshot) return null;
  return history?.snapshot===snapshot ? history : {entries:snapshot.entries,pending:true};
}
