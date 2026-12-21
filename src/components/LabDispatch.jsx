import { useRef, useState } from 'react';
import { Send, Server, Unlink } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import { confirmAppMessage } from '../shared/appMessageDialog.js';
import SelectMenu from './SelectMenu.jsx';
import LabCoverage from './LabCoverage.jsx';
import { outcomeLabel } from '../shared/taskOutcomeLabels.js';

const limit = 32;
const cancellable = new Set(['paused', 'scheduled', 'held', 'sent', 'pending-approval', 'queued', 'reserved']);
const phases = () => ({
  scheduled:tr('等待定时下发'),
  paused:tr('下发已暂停'),
  idle:tr('空闲'), offline:tr('离线'), waiting:tr('等待上电'), running:tr('运行中'), failed:tr('失败'),
  held:tr('等待首台通过'), sent:tr('等待对端接收'), cancelling:tr('正在取消'), rejected:tr('已拒绝'), revoked:tr('已撤销'), expired:tr('已过期'),
  'pending-approval':tr('等待人工授权'), queued:tr('排队中'), reserved:tr('已预约'), protected:tr('写入保护中'),
  reconcile:tr('等待核对'), completed:tr('已完成'), cancelled:tr('已取消'), stale:tr('预约已失效'),
});
const reasons = () => ({
  PREFLIGHT_FAILED:tr('预检未通过'), STATION_FORBIDDEN:tr('工位权限不足'), QUEUE_STORAGE:tr('任务保存失败'),
  QUEUE_CORRUPT:tr('工位队列损坏'), LAB_SCRIPT:tr('脚本已变更'), LAB_TARGET:tr('工位已变更'), LAB_EXPIRED:tr('已过期'),
  RESOURCE_BUSY:tr('资源忙，等待重新预检'), STALE_BINDING:tr('设备、连接或工位绑定已变化'), MANUAL_REQUIRED:tr('需要执行端单独确认'),
  AUTO_REVOKED:tr('自动运行授权已撤销'), AUTO_CHANGED:tr('脚本在授权后已变更'), DEVICE_OFFLINE:tr('设备离线'),
  DEVICE_UNAUTHORIZED:tr('请在设备上允许调试'), SERIAL_UNAVAILABLE:tr('请检查串口连接'), IP_UNAVAILABLE:tr('请检查 IP Control 连接'),
  INPUT_MISSING:tr('缺少输入文件'), RUN_FAILED:tr('执行端未能启动任务'),
});

function eligibilityLabel(script){
  if(!script.automatic)return tr('人工确认')+' · '+tr('未授权或授权已变化');
  switch(script.hint){
    case 'auto':return tr('预检通过后自动运行');
    case 'protocol':return tr('需预检串口或网络协议');
    case 'board':return tr('人工确认')+' · '+tr('需核对实物板号');
    case 'ai':return tr('人工确认')+' · '+tr('涉及 AI 发送');
    case 'manual':return tr('人工确认')+' · '+tr('步骤不在自动运行范围内');
    default:return tr('授权目录内')+' · '+tr('待执行端预检');
  }
}

function bind(peer, choice) {
  const { peerId, stationId, revision, scripts = [] } = peer;
  // Heartbeats and list reordering do not affect the selected script. A new
  // station revision or a changed catalog, even with the same titles, does.
  const catalog = scripts.map(s => JSON.stringify([s.scriptId, s.name, s.digest, s.automatic===true,s.hint])).sort();
  const binding = JSON.stringify([stationId, revision, peer.autoRun===true, catalog]);
  const stale = peer.online && choice && binding !== choice.binding;
  const script = !stale && scripts.find(s => s.scriptId === choice?.scriptId);
  const target = peer.online && script && { peerId, stationId, revision, scriptId:script.scriptId, digest:script.digest };
  return { peer, scripts, binding, stale, script, target, checked:!!choice?.checked };
}

function batchChoices(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.peer.online) continue;
    // Within a station, non-unique names must be disambiguated locally.
    const names = new Map();
    for (const s of row.scripts) names.set(s.name, names.has(s.name) ? null : s);
    for (const [name, script] of names) {
      if (!script) continue;
      if (!groups.has(name)) groups.set(name, new Map());
      groups.get(name).set(row.peer.peerId, { checked:true, binding:row.binding, scriptId:script.scriptId });
    }
  }
  return groups;
}

export default function LabDispatch({ theme, data, call, busy }) {
  const locale = useLocale();
  const [choices, select] = useState(() => new Map());
  const [schedule, plan] = useState(null);
  const lock = useRef(false);
  const request = useRef(null);
  const rows = data.peers.map(peer => bind(peer, choices.get(peer.peerId)));
  // Losing a selected station must not silently shrink the requested batch.
  // A catalog change also invalidates the old choice if that catalog reappears.
  if (rows.some(row => row.stale && choices.get(row.peer.peerId).binding !== null)) {
    const next = new Map(choices);
    for (const { peer, stale, checked } of rows) {
      if (stale) next.set(peer.peerId,{ checked, binding:null });
    }
    select(next);
  }
  const groups = batchChoices(rows);
  const selected = [...choices.values()].filter(c => c.checked).length;
  const targets = rows.filter(r => r.checked && r.target).map(r => r.target).sort((a,b)=>a.peerId.localeCompare(b.peerId));
  const canSend = !busy && selected > 0 && targets.length === selected && selected <= limit;
  const labels = phases(), failures = reasons();
  const muted = theme.textMuted, dark = isDarkTheme(theme);
  const base = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-45 ';
  const jobs = [...(data.jobs || [])].sort((a,b)=>b.createdAt-a.createdAt);
  const reports=new Map((data.reports||[]).map(row=>[row.station+':'+row.id,row]));
  function choose(row, checked, scriptId) {
    select(old => new Map(old).set(row.peer.peerId, { checked, binding:row.binding, scriptId }));
  }

  async function dispatch(list, pilot=false, when='', coverage=null) {
    if (busy || !list.length || list.length>limit || lock.current) return false;
    const scheduledAt = when ? new Date(when).getTime() : 0;
    if (when && (!Number.isFinite(scheduledAt) || scheduledAt<=Date.now() || scheduledAt>Date.now()+7*86400000)) return false;
    lock.current = true;
    try {
      const key = JSON.stringify([list,pilot,scheduledAt,coverage]);
      if (request.current?.key !== key) request.current = { key, id:crypto.randomUUID() };
      if (await call(pilot?'pilotDispatch':'dispatch', { requestId:request.current.id, targets:list, ...(scheduledAt&&{scheduledAt}), ...(coverage&&{coverage}) })) {
        request.current = null;
        plan(null);
        select(new Map());
        return true;
      }
      return false;
    } finally { lock.current = false; }
  }

  async function retest(job) {
    if(busy||lock.current)return;
    const key='retest:'+job.id;
    if(request.current?.key!==key)request.current={key,id:crypto.randomUUID()};
    lock.current=true;
    try{
      if(await call('retestOrder',{id:job.id,taskId:job.taskId,requestId:request.current.id}))request.current=null;
    }finally{lock.current=false;}
  }

  async function revoke(peer) {
    if (busy || lock.current) return;
    lock.current = true;
    try {
      if (!await confirmAppMessage({ type:'warning', title:tr('解除配对'), confirmLabel:tr('解除配对'),
        message:tr('解除与“{0}”的配对？恢复连接需重新配对。', {0:peer.name}),
        detail:peer.stationName+' · '+peer.address })) return;
      if (await call('revokePeer', { peerId:peer.peerId })) {
        select(old => { const next = new Map(old); next.delete(peer.peerId); return next; });
      }
    } finally { lock.current = false; }
  }

  return <section className="min-w-0 space-y-3 text-xs" aria-label={tr('已配对电脑')}>
    {rows.length>1&&<LabCoverage rows={rows} groups={groups} theme={theme} busy={busy} submit={dispatch} eligibilityLabel={eligibilityLabel}/>}
    <div className="flex flex-wrap items-center gap-2">
      <h4 className="mr-auto text-sm font-semibold">{tr('已配对电脑')} · {tr('在线')} {rows.filter(r=>r.peer.online).length}/{rows.length}</h4>
      {choices.size>0 && <button type="button" disabled={!!busy} className={base+muted} onClick={()=>select(new Map())}>{tr('清空选择')}</button>}
      {rows.length>1 && <SelectMenu compact isDark={dark} className="min-w-0 max-w-full sm:w-60" value=""
        ariaLabel={tr('按名称批量选择')} placeholder={tr('按名称批量选择')} disabled={!!busy||!groups.size}
        options={[...groups].map(([name, group])=>({value:name,label:name+' · '+group.size}))}
        onChange={name=>select(groups.get(name))}/>}
    </div>
    <div className="grid min-w-0 gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
      {rows.map(row=>{
        const { peer:p, scripts, script, checked, stale } = row;
        const disabled = !!busy || !p.online || !scripts.length;
        return <div key={p.peerId} className={'min-w-0 space-y-2 rounded-xl border p-3 '+(checked?'border-emerald-500/50 bg-emerald-500/5':'border-current/15')}>
          <div className="flex items-center gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={checked} disabled={!!busy||(!checked && disabled)} className="accent-emerald-500"
                onChange={e=>choose(row,e.target.checked,script?.scriptId)} />
              <span className="truncate" title={p.name}>{p.name}</span>
            </label>
            <span className={p.online?'text-emerald-600':'text-amber-600'}>{p.online?labels[p.status]||tr('在线'):tr('离线')}</span>
            <button type="button" title={tr('解除配对')} aria-label={tr('解除配对')+' · '+p.name} disabled={!!busy}
              className="wb-icon-btn wb-danger wb-compact" onClick={()=>revoke(p)}><Unlink size={14}/></button>
          </div>
          <div className={'flex flex-wrap items-center gap-1.5 '+muted}>
            <Server size={13} className="shrink-0"/><span className="mr-auto break-all">{p.stationName} · {p.address}</span>
            {p.online&&<span className={'rounded px-2 py-0.5 '+(p.autoRun===true?'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300':'bg-current/5')}>
              {p.autoRun===true?tr('自动运行已开启'):tr('人工确认')}
            </span>}
          </div>
          {p.online && p.progress?.total>0 && <div className="flex items-center gap-2">
            <progress className="wb-meter flex-1" aria-label={p.name} max={p.progress.total} value={p.progress.completed}/>
            <span className="tabular-nums">{p.progress.completed}/{p.progress.total}</span>
          </div>}
          {!p.online && !!p.lastSeen && <p className={muted}>{tr('最后更新')} · {new Date(p.lastSeen).toLocaleString(locale)}</p>}
          <SelectMenu key={row.binding} compact className="w-full" isDark={dark} disabled={disabled}
            ariaLabel={p.name+' · '+tr('请选择脚本')} placeholder={!p.online?tr('离线'):scripts.length?tr('请选择脚本'):tr('暂无可下发的脚本')}
            options={scripts.map(s=>({value:s.scriptId,label:s.name+' · '+s.digest.slice(0,8)+' · '+
              eligibilityLabel(s)}))}
            value={script?.scriptId||''} onChange={id=>choose(row,true,id)}/>
          {stale && <p role="status" className="text-amber-600">{tr('工位或脚本目录已变更，请重新选择。')}</p>}
          {checked && script && <p role="status" className={script.automatic&&script.hint==='auto'?'text-emerald-600':muted}>{eligibilityLabel(script)}</p>}
        </div>;
      })}
    </div>
    <div className="wb-actions">
      <p className={'mr-auto min-w-0 flex-[1_1_14rem] leading-5 '+muted}>{tr('授权目录内的普通测试预检通过后自动运行，资源忙时排队。未授权或高风险操作仍需执行端确认。')}</p>
      <span role="status">{tr('已选 {0} 台',{0:selected})}</span>
      {selected>0 && <label className="flex items-center gap-2">
        <input type="checkbox" checked={schedule!==null} disabled={!!busy} className="accent-emerald-500"
          onChange={event=>plan(event.target.checked?new Date(Date.now()+600000-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16):null)}/>
        {tr('定时下发')}
      </label>}
      {selected>0 && schedule!==null && <input type="datetime-local" aria-label={tr('定时下发')} value={schedule}
        className={'rounded-lg border px-2 py-1.5 '+theme.input} disabled={!!busy} onChange={event=>plan(event.target.value)}/>}
      <button type="button" disabled={!canSend || schedule!==null && !(Date.parse(schedule)>Date.now() && Date.parse(schedule)<=Date.now()+7*86400000)}
        className={base+theme.button.primary} onClick={()=>canSend&&schedule!==''&&dispatch(targets,false,schedule)}><Send size={14}/>{schedule!==null?tr('预约下发'):tr('下发任务')}</button>
    </div>
    {selected>0 && schedule && <p className={muted}>{tr('可预约未来 7 天。到时请保持两端在线，仍需预检；超时 5 分钟自动失效。')}</p>}
    {selected>limit && <p role="alert" className="text-amber-600">{tr('每次最多下发至 {0} 台电脑，请分批选择。',{0:limit})}</p>}
    {selected!==targets.length && <p role="status" className="text-amber-600">{tr('请为每台选中的在线电脑指定脚本，并取消选择离线电脑。')}</p>}
    {jobs.length>0 && <div className="space-y-1">
      <h5 className="font-semibold">{tr('下发记录')} · {jobs.length}</h5>
      <div className="max-h-56 divide-y divide-current/10 overflow-auto">
        {jobs.map(job=>{
          const peer = rows.find(r=>r.peer.peerId===job.peerId && r.peer.stationId===job.stationId)?.peer;
          const report=job.taskId&&reports.get(job.stationId+':'+job.taskId);
          const done=['completed','failed','cancelled'].includes(job.status);
          const script=peer?.scripts?.find(s=>s.scriptId===job.scriptId&&s.digest===job.digest);
          const blocked=!peer?.online?tr('设备离线'):peer.revision!==job.revision||!script?tr('工位或脚本目录已变更，请重新选择。'):'';
          return <div key={job.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="mr-auto min-w-0 break-all">
              <strong>{job.name}</strong>
              {job.retestOf&&<span className="ml-2">{tr('复测来源')} · {job.retestOf}</span>}
              {job.original&&<span className="ml-2">{tr('已自动补位')}</span>}
              {job.backup&&job.offeredAt!==undefined&&!peer?.online&&job.status==='sent'&&<span className="ml-2">{tr('已送达待回执，不重复下发')}</span>}
              <p className={muted}>{peer ? peer.name+' · '+peer.stationName : job.stationId} · {new Date(job.updatedAt||job.createdAt).toLocaleString(locale)}</p>
              {done&&!report&&<p className={muted}>{job.taskId?tr('等待执行端同步报告'):tr('未生成任务记录')}</p>}
            </div>
            <span>{job.status==='failed'&&report?.counts.unknown&&!report.counts.failed?tr('未验证'):labels[job.status]||tr('未知')}{job.status==='scheduled'?' · '+new Date(job.scheduledAt).toLocaleString(locale):''}{Object.hasOwn(failures,job.code)?' · '+failures[job.code]:''}</span>
            {report&&<details id={'lab-result-'+job.id} className="min-w-0 basis-full rounded-lg bg-current/5 px-3 py-2">
              <summary className="cursor-pointer break-all">{tr('查看本次报告')} · {report.version||tr('未记录有效版本')}</summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <div className="mr-auto min-w-0 break-all">
                  <p className={muted}>{tr('任务 ID')} · {report.id} · {new Date(report.at).toLocaleString(locale)}</p>
                  <p>{outcomeLabel(report.counts)}</p>
                  {!!report.counts.unknown&&<p className={muted}>{tr('部分结果未验证，请在执行端按任务 ID 核对原始证据。')}</p>}
                </div>
                {done&&(blocked?<span className={muted}>{blocked}</span>:<>
                  <span className={muted}>{eligibilityLabel(script)}</span>
                  <button type="button" className={base+theme.button.secondary} disabled={!!busy} onClick={()=>retest(job)}>{tr('按原工位复测')}</button>
                </>)}
              </div>
            </details>}
            {cancellable.has(job.status)&&<button type="button" className={base+theme.button.secondary} disabled={!!busy}
              onClick={()=>call('cancelOrder',{id:job.id})}>{tr('取消下发')}</button>}
            {job.undelivered===true&&['sent','scheduled','held','paused'].includes(job.status)&&
              <button type="button" className={base+theme.button.secondary} disabled={!!busy}
                onClick={()=>call(job.status==='paused'?'resumeOrder':'pauseOrder',{id:job.id})}>
                {job.status==='paused'?tr('继续下发'):tr('暂停下发')}
              </button>}
          </div>;
        })}
      </div>
    </div>}
  </section>;
}
