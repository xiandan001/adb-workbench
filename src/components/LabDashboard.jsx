import { useEffect, useState } from 'react';
import { ChevronDown, CircleHelp, Network, Power, RefreshCw, Search, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import LabAccessHelp from './LabAccessHelp.jsx';
import LabQuickPanel from './LabQuickPanel.jsx';
import LabMonitor from './LabMonitor.jsx';
import LabRoom from './LabRoom.jsx';
import LabRoomFile from './LabRoomFile.jsx';

function quickError(code) {
  return ({
    LAB_PAIR_CODE:tr('配对码错误，请核对管理端当前显示的 12 位配对码。'),
    LAB_PAIR_LIMIT:tr('配对尝试次数过多或已达到连接上限，请在管理端重新生成配对码。'),
    LAB_PAIR_BUSY:tr('管理端正在处理其他申请，请等待新的配对码。'),
    LAB_PAIR_EXPIRED:tr('配对码已过期或已使用，请重新申请。'),
    LAB_REVOKED:tr('管理端未批准或已解除配对，请停用后重新加入。'),
    LAB_PEER:tr('管理端身份不匹配，请重新发现并核对。'),
    LAB_NO_NETWORK:tr('当前没有可用的局域网地址'),
    LAB_OFFLINE:tr('连接中断，正在自动重试。'),
    LAB_TARGET:tr('工位或授权已变化，请重新核对并配对。'),
    LAB_STATION_TAKEN:tr('该电脑或工位已配对。请恢复连接，或在管理端解除后重新加入。'),
    LAB_IDENTITY:tr('无法读取本机身份，请检查系统账户和本地数据。'),
    LAB_STORAGE:tr('无法安全保存局域网配置，请检查系统安全存储和目录权限。'),
    LAB_SCRIPT:tr('测试目录已变化，请重新选择脚本。'),
    LAB_REQUEST:tr('请求内容无效，请检查地址、工位和任务选择。'),
    LAB_CANCEL:tr('无法取消已开始的任务，请在执行端核对。')
  })[code];
}

function LabDashboard({ theme, devices, onOpenQueue }) {
  const locale = useLocale();
  const api = window.electronAPI?.labControl;
  const [panel, show] = useState(false);
  const [status, set] = useState({});
  const [query, search] = useState('');
  const [busy, lock] = useState('');
  const [error, warn] = useState('');
  const [notice, notify] = useState('');
  const [raw, open] = useState(null);
  const [help, explain] = useState(false);
  useEffect(() => {
    if (!api || busy) return;
    let active = true, timer;
    async function read() {
      try {
        const response = await api(panel ? 'view' : 'state');
        if (!active) return;
        set(response);
        if (!response.data?.raw) open(null);
        if (panel && response.enabled) timer = setTimeout(read, response.mode ? 1200 : 5000);
      } catch {
        if (active) {
          set({ error: tr('读取失败') });
          open(null);
        }
      }
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [api, panel, busy]);
  if (!api) return null;
  async function call(action, payload) {
    lock(action); warn(''); notify(''); open(null);
    try {
      const response = await api(action, payload);
      if (response.cancelled) return false;
      if (!response.ok) { warn(quickError(response.code) || response.error || tr('读取失败')); return false; }
      if (action === 'raw') open(response.data);
      if (response.notice) notify(response.notice);
      if (response.mode || action === 'disable') {
        set(response); explain(false); search('');
      }
      return true;
    } catch { warn(tr('读取失败')); return false; }
    finally { lock(''); }
  }
  const running = Boolean(status.enabled);
  const muted = theme.textMuted;
  const base = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium disabled:opacity-50 ';
  const btn = base + theme.button.secondary;
  const label = running ? status.online ? tr('已连接') : status.mode==='station' && !status.reason ? tr('连接中') : tr('离线') : tr('未启用');
  const data = status.mode ? null : status.data;
  const date = value => value ? new Date(value).toLocaleString(locale) : '—';
  const phase = {idle:tr('空闲'),reserved:tr('已预约'),running:tr('运行中'),waiting:tr('等待上电'),offline:tr('离线'),
    failed:tr('失败'),unknown:tr('未知'),completed:tr('已完成'),cancelled:tr('已取消')};
  const role = {viewer:tr('查看者'),executor:tr('执行者'),maintainer:tr('维护者'),reviewer:tr('审核者')};
  const terms = query.toLowerCase().trim().split(/\s+/);
  const reports = data?.reports.filter(row => {
    const text = [row.organization,row.project,row.station,row.owner,row.id,row.version].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  }).reverse();
  const issue = error || status.error || quickError(status.reason) || (status.failed && tr('保存失败'));
  return <details className={'group/lab min-w-0 rounded-xl border text-sm '+theme.card+' '+theme.text}
    onToggle={event => { show(event.currentTarget.open); open(null); }}>
    <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 hover:bg-current/[.03] focus-visible:outline-2 focus-visible:outline-emerald-500">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-500/10 text-emerald-500"><Network size={18}/></span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <strong>{tr('局域网管理')}</strong>
          <span role="status" className={'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs '+(running?
            status.online?'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300':'bg-amber-500/10 text-amber-600':'bg-current/5 '+muted)}>
            <span className="h-1.5 w-1.5 rounded-full bg-current"/>{label}
          </span>
        </span>
        <span className={'mt-1 block text-xs leading-5 '+muted}>{status.mode?
          [status.mode==='manager'?tr('管理端'):tr('执行端'),status.name,status.stationName].filter(Boolean).join(' · '):running?
          [status.organization,status.project,role[status.role]].filter(Boolean).join(' · '):
          tr('集中查看同一局域网内各工位的在线状态、任务进度和测试结果。单机使用无需开启。')}</span>
      </span>
      <ChevronDown size={17} className={'shrink-0 group-open/lab:rotate-180 '+muted}/>
    </summary>
    <div className="space-y-3 border-t border-current/10 px-4 py-3 text-xs">
      {panel && status.mode==='manager' && <LabMonitor {...{status,call,busy,base,btn,theme}}/>}
      {panel && status.mode && status.online && (status.approved||status.mode==='manager') && <LabRoom {...{status,devices,call,busy,base,btn,theme}}/>}
      {panel && status.online && status.room?.approved && <LabRoomFile {...{status,call,busy,btn,theme}}/>}
      {panel && (!running || status.mode) && <LabQuickPanel {...{status,call,busy,base,btn,theme,devices,onOpenQueue}}/>}
      {!running ? <>
        <button type="button" className={base+'hover:bg-current/5 '+muted} aria-expanded={help} onClick={()=>explain(!help)}>
          <CircleHelp size={15}/>{help ? tr('收起') : tr('如何使用？')}
        </button>
        {help&&<LabAccessHelp/>}
      </> : !status.mode && <div className="flex flex-wrap items-center gap-2">
        <p className={'mr-auto flex flex-wrap gap-x-4 gap-y-1 '+muted}>
          <span>{tr('最后同步')} · {date(status.lastSync)}</span>
          <span>{tr('待补传')} · {status.pending??'—'}</span>
          <span>{tr('冲突')} · {data?.conflicts??'—'}</span>
        </p>
        <button type="button" className={btn} disabled={!!busy} onClick={()=>call('sync')}>
          <RefreshCw size={14} className={busy==='sync'?'animate-spin':''}/>{status.online?tr('刷新'):tr('重试连接')}
        </button>
        <button type="button" className={btn} disabled={!!busy} onClick={()=>call('disable')}><Power size={14}/>{tr('停用')}</button>
      </div>}
      {issue&&<p role="alert" className="rounded-lg bg-amber-500/10 px-3 py-2 leading-5 text-amber-600">{issue}</p>}
      {notice&&<p role="status">{notice}</p>}
      {running&&data&&<>
        <div className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
          {data.stations.map(station=><div key={station.station} className="min-w-0 rounded-lg border border-current/15 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2"><strong className="break-all">{station.station}</strong>
              <span className={station.status==='offline'||station.status==='failed'?'shrink-0 text-amber-600':'shrink-0'}>{phase[station.status]||tr('未知')}</span>
            </div>
            <p className={'mt-1 '+muted}>{station.lastSeen?tr('最后更新')+' · '+date(station.lastSeen):tr('等待工位连接')}</p>
            {data.role==='executor' && station.status!=='offline' && station.queued?.map(id=>
              <button type="button" key={id} className={btn+' mt-2 max-w-full break-all'} disabled={!!busy}
                onClick={()=>call('cancel',{station:station.station,id})}>{tr('取消预约')} · {id}</button>)}
          </div>)}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <strong>{tr('任务记录')} · {reports.length}/{data.reports.length}</strong>
          <div className="relative ml-auto min-w-0 max-w-lg flex-[1_1_18rem]">
            <Search size={14} className={"pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 "+muted}/>
            <input type="search" aria-label={tr('搜索工位、任务、项目、版本或负责人')} placeholder={tr('搜索工位、任务、项目、版本或负责人')}
              value={query} className="wb-field w-full pl-9" onChange={e=>{search(e.target.value);open(null);}}/>
            {query&&<button type="button" aria-label={tr('清除筛选')} onClick={()=>{search('');open(null);}}><X size={14}/></button>}
          </div>
        </div>
        {!reports.length&&<p className={'rounded-lg border border-dashed border-current/15 p-4 text-center '+muted}>
          {data.reports.length?tr('没有匹配的任务记录。'):tr('还没有报告。工位完成测试并同步后，结果会显示在这里。')}</p>}
        <div className="max-h-80 divide-y divide-current/10 overflow-auto">
          {reports.map(row=>{
            const target={id:row.id,station:row.station};
            return <div key={JSON.stringify(target)} className="flex flex-wrap items-center gap-2 py-2">
              <span className="mr-auto break-all">
                {[row.station,row.version,row.owner,row.id,phase[row.status],row.review==='accepted'?tr('已通过'):row.review==='rejected'?tr('未通过'):''].filter(Boolean).join(' · ')}
              </span>
              {data.raw&&<button type="button" className={btn} disabled={!!busy} onClick={()=>call('raw',target)}>{tr('查看原文')}</button>}
              {data.export&&<button type="button" className={btn} disabled={!!busy} onClick={()=>call('export',target)}>{tr('导出')}</button>}
              {data.role==='reviewer'&&['accepted','rejected'].map(verdict=><button type="button" key={verdict} className={btn} disabled={!!busy}
                onClick={()=>call('review',{...target,verdict})}>{verdict==='accepted'?tr('通过'):tr('未通过')}</button>)}
            </div>;
          })}
        </div>
        {raw&&data.raw&&<pre className="max-h-64 overflow-auto whitespace-pre-wrap">{JSON.stringify(raw,null,2)}</pre>}
      </>}
    </div>
  </details>;
}

export default LabDashboard;
