'use strict';
const ns=ms=>BigInt(Math.round(ms*1e6)).toString();
const sources={
  cpu:`SELECT s.ts,s.dur,t.tid,p.pid,'CPU '||s.cpu AS lane,COALESCE(t.name,p.name,'?') AS label,s.id
    FROM sched s JOIN thread t USING(utid) LEFT JOIN process p USING(upid)`,
  state:`SELECT s.ts,s.dur,t.tid,p.pid,COALESCE(t.name,'?')||' · '||t.tid AS lane,s.state AS label,s.id
    FROM thread_state s JOIN thread t USING(utid) LEFT JOIN process p USING(upid)`,
  slice:`SELECT s.ts,s.dur,t.tid,p.pid,COALESCE(t.name,k.name,'#'||k.id)||' · '||COALESCE(t.tid,k.id)||' / '||s.depth AS lane,s.name AS label,s.id
    FROM slice s JOIN track k ON k.id=s.track_id LEFT JOIN thread_track tt ON tt.id=s.track_id
    LEFT JOIN thread t ON t.utid=tt.utid LEFT JOIN process p ON p.upid=t.upid`,
};
async function timeline(query,{startMs,endMs,pid,tid,filter='',mode='slice'}){
  if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||startMs>=endMs||!Object.hasOwn(sources,mode)
    ||typeof filter!=='string'||filter.length>128||filter.includes('\0'))throw Error('invalid');
  const where=[`s.ts < ${ns(endMs)}`,`s.dur >= 0`,`s.ts + MAX(1,s.dur) > ${ns(startMs)}`];
  if(Number.isSafeInteger(pid))where.push('p.pid='+pid);
  if(Number.isSafeInteger(tid))where.push('t.tid='+tid);
  if(mode==='cpu')where.push('t.tid!=0');
  const match=filter.trim()? "WHERE instr(lower(lane || ' ' || ifnull(label,'')),lower('"+filter.trim().replaceAll("'","''")+"')) > 0":"";
  const queryText=`WITH visible AS (${sources[mode]} WHERE ${where.join(' AND ')})
    SELECT ts/1e6 AS startMs,(ts+dur)/1e6 AS endMs,dur/1e6 AS durationMs,tid,pid,
      substr(lane,1,128) AS lane,substr(label,1,192) AS label,id FROM visible
      ${match} ORDER BY MIN(ts+dur,${ns(endMs)})-MAX(ts,${ns(startMs)}) DESC,id LIMIT 4001`;
  const rows=await query(queryText);
  return {mode,limited:rows.length>4000,rows:rows.slice(0,4000)};
}
module.exports={timeline};
