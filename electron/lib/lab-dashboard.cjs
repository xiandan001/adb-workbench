const {isIPv4}=require('node:net');
const {createHash}=require('node:crypto');
const allowed=new Set(['idle','reserved','running','waiting','offline','failed','unknown','completed','cancelled']);
const id=v=>typeof v==='string'&&/^[\p{L}\p{N}_.:@ -]{1,128}$/u.test(v)&&v.trim()===v;
const deny=()=>{throw Error('LAB_POLICY');};
const number=v=>Number.isSafeInteger(v)&&v>=0?v:0;
function displayVersion(value){
  if(typeof value!=='string'||value.length>256)return '';
  const clean=value.trim();
  return /^[\p{L}\p{N}_.@+-][\p{L}\p{N}_.:@ +/()-]*$/u.test(clean) &&
    !/\/\/|:\s*\/|(?:^|\/)\.\.?(?:\/|$)/.test(clean)?clean:'';
}
function taskVersion(task){
  const device=task.deviceRuns?.[0];
  return displayVersion(task.comparisonContext?.firmware)||displayVersion(device?.displayBuild)||displayVersion(device?.firmwareBuild);
}
function endpoint(url){
  const parsed=new URL(url);
  if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash||parsed.pathname!=='/'||
    !isIPv4(parsed.hostname)||! /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1$)/.test(parsed.hostname))deny();
  return parsed;
}
function project(row){
  if(!row || !id(row.station)||!id(row.id)||!allowed.has(row.status))deny();
  const counts=row.counts||{};
  return {id:row.id,station:row.station,at:number(row.at),status:row.status,version:displayVersion(row.version),
    owner:id(row.owner)?row.owner:'',evidence:id(row.evidence)?row.evidence:'',
    counts:{passed:number(counts.passed),failed:number(counts.failed),unknown:number(counts.unknown),
      ...(['rounds','steps'].includes(counts.unit)&&{unit:counts.unit,notRun:number(counts.notRun),cancelled:number(counts.cancelled)})}};
}
function grantFor(g,station,action){
  if(!g||!['viewer','executor','maintainer','reviewer'].includes(g.role)||!id(g.project)||!id(g.organization)||
    !Array.isArray(g.stations)||!g.stations.includes(station))deny();
  if(action==='export'||action==='raw'){if(g[action]!==true)deny();}
  else if(action && g.role!==action)deny();
  return g;
}

const identity=row=>JSON.stringify([row.organization,row.project,row.station,row.id]);
const digest=row=>createHash('sha256').update(JSON.stringify(row)).digest('hex');
function dashboard({grants,now=Date.now,persist=()=>{},initial={},raw,cancel}){
  let db={reports:[],conflicts:[],reviews:[],audit:[],...initial};
  const hearts=new Map();
  let tail=Promise.resolve();
  function commit(fn){
    const pending=tail.then(async()=>{
      const next={...db};
      const result=fn(next);
      await persist(next);
      db=next;
      return result;
    });
    tail=pending.catch(()=>{});
    return pending;
  }

  function scope(principal,station,role){
    const {organization,project}=grantFor(grants(principal),station,role);
    return {organization,project,station};
  }
  function heartbeat(principal,{station,status,pending,queued}){
    const where=scope(principal,station,'executor');
    hearts.set(identity(where),{...where,status:allowed.has(status)?status:'unknown',pending:number(pending),
      queued:Array.isArray(queued)?queued.filter(id).slice(0,50):[],lastSeen:now()});
    return {ok:true};
  }
  function receive(principal,input){
    const event=project(input);
    return commit(db=>{
      const row={...event,...scope(principal,event.station,'executor')};
      const key=identity(row);
      const existing=db.reports.find(x=>identity(x)===key);
      if(existing){
        if(digest(existing)===digest(row))return {ok:true,duplicate:true};
        if(!db.conflicts.some(c=>c.key===key&&c.digest===digest(row)))db.conflicts=[...db.conflicts,{...scope(principal,row.station),key,digest:digest(row),at:now()}];
        return {ok:false,conflict:true};
      }
      db.reports=[...db.reports,row];
      return {ok:true};
    });
  }
  function view(principal,filter={}){
    const g=grants(principal);
    if(!g)deny();
    const visible=r=>g.project===r.project&&g.organization===r.organization&&g.stations.includes(r.station);
    const match=r=>visible(r)&&['organization','project','station','owner','version'].every(k=>!filter[k]||filter[k]===r[k]);
    const stations=g.stations.map(station=>{
      const where=scope(principal,station);
      const last=hearts.get(identity(where));
      return last?{...last,status:now()-last.lastSeen>30000?'offline':last.status}:{...where,status:'unknown'};
    }).filter(s=>!filter.station||filter.station===s.station);
    const reports=db.reports.filter(match).map(r=>({...r,review:db.reviews.findLast(x=>identity(x)===identity(r))?.verdict}));
    return {stations,reports,conflicts:db.conflicts.filter(visible).length,
      audit:g.role==='maintainer'?db.audit.filter(visible).slice(-100):[],role:g.role,raw:g.raw===true,export:g.export===true};
  }
  async function action(principal,op,payload){
    const role={raw:'raw',export:'export',cancel:'executor',review:'reviewer'}[op];
    if(!role||!id(payload.id))deny();
    const where=scope(principal,payload.station,role);
    const key=identity({...where,id:payload.id});
    const row=db.reports.find(r=>identity(r)===key);
    if(!row&&op!=='cancel')deny();
    await commit(db=>{
      const entry={...where,id:payload.id,at:now(),principal,op};
      db.audit=[...db.audit.slice(-999),entry];
      if(op==='review'){
        if(!['accepted','rejected'].includes(payload.verdict))deny();
        db.reviews=[...db.reviews,{...entry,verdict:payload.verdict}];
      }
    });
    scope(principal,payload.station,role);
    if(op==='raw'){
      if(!row.evidence||!raw)deny();
      const value=await raw(row);
      scope(principal,payload.station,role);
      return value;
    }
    if(op==='cancel')return cancel(payload.station,payload.id);
    return op==='export'?row:{ok:true};
  }
  return {heartbeat,receive,action,view};
}

function clientQueue({initial,persist,send}){
  let db=initial||{items:[],lastSync:null},tail=Promise.resolve();
  const save=async next=>{await persist(next);db=next;};
  const serial=fn=>{
    const job=tail.then(fn);tail=job.catch(()=>{});return job;
  };
  function push(input){
    const row=project(input);
    return serial(async()=>{
      if(db.items.some(item=>digest(item)===digest(row)))return;
      await save({...db,items:[...db.items,row]});
    });
  }
  function sync(){
    return serial(async()=>{
      while(db.items.length){
        const result=await send(db.items[0]).catch(()=>null);
        if(!result?.ok&&!result?.conflict)break;
        await save({items:db.items.slice(1),lastSync:Date.now()});
      }
    });
  }
  return {sync,push,state:()=>({pending:db.items.length,lastSync:db.lastSync})};
}
module.exports={dashboard,clientQueue,project,endpoint,grantFor,taskVersion};
