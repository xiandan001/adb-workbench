import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Laptop, Loader2, Monitor, RefreshCw, Search, Wifi } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { confirmAppMessage } from '../shared/appMessageDialog.js';
import { isDarkTheme } from '../shared/theme.js';
import SelectMenu from './SelectMenu.jsx';
import LabDispatch from './LabDispatch.jsx';
import { outcomeLabel } from '../shared/taskOutcomeLabels.js';
import WorkbenchStationProfiles from './WorkbenchStationProfiles.jsx';

const autoScope=()=>tr('仅限授权时本机已保存且内容未变的普通脚本。新增或修改脚本后需更新授权，高风险操作仍需单独确认。');
const modeLabel=enabled=>enabled===true?tr('自动运行已开启'):tr('人工确认');

function CopyButton({text,label,btn}) {
  const [done,setDone] = useState('');
  return <button type="button" className={btn} onClick={async()=>{
    try {await navigator.clipboard.writeText(text); setDone(text);}
    catch {setDone('error');}
  }}>{done===text?<Check size={14}/>:<Copy size={14}/>}{done===text?tr('已复制'):done==='error'?tr('复制失败'):label}</button>;
}

function Join({theme,options,call,busy,btn,base,onBack,devices}){
  const trigger=useRef(null);
  const [editing,edit]=useState(false);
  const api=window.electronAPI;
  const [stations,setStations]=useState(null);
  const [stationId,selectStation]=useState('');
  const [hubs,list]=useState([]);
  const [chosen,choose]=useState('');
  const [manual,changeMode]=useState(false);
  const [typed,enter]=useState('');
  const [code,update]=useState('');
  const [autoRun,authorize]=useState(false);
  const [scanning,scan]=useState(false);
  const [computer,name]=useState(options.name);
  const [attempt,again]=useState(0);
  useEffect(()=>{
    let live=true;
    async function search(){
      scan(true);
      const [local,found]=await Promise.all([api.testStationsList().catch(()=>null),api.labControl('discover').catch(()=>null)]);
      if(!live)return;
      const rows=local?.ok?local.items:[];
      const available=found?.found||[];
      setStations(rows);
      selectStation(prev=>rows.some(r=>r.id===prev)?prev:rows.length===1?rows[0].id:'');
      list(available);
      choose(prev=>available.some(r=>r.fingerprint===prev)?prev:available.length===1?available[0].fingerprint:'');
      scan(false);
    }
    void search();
    return ()=>{live=false;};
  },[api,attempt]);
  const isDark=isDarkTheme(theme);
  const field='block w-full min-w-0 rounded-lg border px-3 py-2 text-sm '+theme.input;
  const selected=hubs.find(h=>h.fingerprint===chosen);
  const manualEntry=manual||!hubs.length;
  const parts=/^([\d.]+)(?::(\d{1,5}))?$/.exec(typed.trim());
  const target=manualEntry?parts&&{address:parts[1],port:Number(parts[2]||options.port)}:selected;
  const ready=stationId&&computer.trim()&&target&&/^[A-HJ-NP-Z2-9]{12}$/.test(code);
  return <><form className="space-y-3" onSubmit={e=>{
    e.preventDefault();
    if(!ready||busy||scanning)return;
    void call('join',{address:target.address,port:target.port,fingerprint:target.fingerprint,name:computer.trim(),stationId,code,autoRun});
  }}>
    <div className="flex flex-wrap items-center gap-2">
      <strong className="mr-auto text-sm">{tr('加入管理端')}</strong>
      <button ref={trigger} type="button" className={btn} disabled={!!busy} onClick={()=>{authorize(false);edit(true);}}>{tr('测试工位档案')}</button>
      {!!hubs.length&&<button type="button" className={btn} disabled={!!busy} onClick={()=>{authorize(false);changeMode(!manual);update('');}}>
        {manual?tr('选择已发现的管理端'):tr('手动输入地址')}</button>}
      <button type="button" className={btn} disabled={scanning||!!busy} onClick={()=>{authorize(false);changeMode(false);again(n=>n+1);}}>
        <Search size={14}/>{tr('重新发现')}</button>
    </div>
    {scanning?<p role="status" className="flex items-center gap-2"><Loader2 className="motion-safe:animate-spin" size={14}/>{tr('正在查找同一局域网内的管理端…')}</p>:
      !hubs.length&&<p className={theme.textMuted}>{tr('未发现管理端。请确认另一台电脑已创建管理端，或直接填写管理端显示的地址。')}</p>}
    <div className="grid min-w-0 gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))]">
      <div className="min-w-0 space-y-1">
        <span>{tr('管理端')}</span>
        {manualEntry?<input className={field} aria-label={tr('管理端地址')} placeholder={'192.168.1.20:'+options.port}
          value={typed} disabled={!!busy||scanning} maxLength={24} onChange={e=>{authorize(false);enter(e.target.value);}}/>:
          <SelectMenu className="w-full" isDark={isDark} ariaLabel={tr('管理端')} value={chosen} disabled={!!busy||scanning}
            options={hubs.map(h=>({value:h.fingerprint,label:h.name+' · '+h.address+':'+h.port}))}
            onChange={v=>{authorize(false);choose(v);update('');}}/>}
      </div>
      <label className="min-w-0 space-y-1"><span>{tr('本机名称')}</span>
        <input disabled={!!busy} maxLength={64} className={field} value={computer} onChange={e=>name(e.target.value)}/>
      </label>
      <div className="min-w-0 space-y-1">
        <span>{tr('测试工位')}</span>
        <SelectMenu className="w-full" isDark={isDark} ariaLabel={tr('测试工位')} value={stationId} disabled={!!busy||!stations?.length}
          options={(stations||[]).map(s=>({value:s.id,label:s.name+' · r'+s.revision}))} onChange={v=>{authorize(false);selectStation(v);}}/>
      </div>
      <label className="min-w-0 space-y-1"><span>{tr('配对码')}</span>
        <input disabled={!!busy} aria-label={tr('配对码')} className={field+' font-mono tracking-wide'} value={code}
          placeholder={'XXXX XXXX XXXX'} autoComplete="off" spellCheck={false} onChange={e=>update(e.target.value.toUpperCase().replace(/[\s-]/g,'').slice(0,12))}/>
      </label>
    </div>
    {stations?.length===0&&<p role="status" className="text-amber-600">{tr('请先在「工作集 → 测试工位」保存本机工位，然后点「重新发现」。')}</p>}
    <label className={'flex items-start gap-2 rounded-lg border p-3 leading-5 '+(autoRun?'border-emerald-500/40 bg-emerald-500/5':'border-current/10')}>
      <input type="checkbox" className="mt-0.5 shrink-0 accent-emerald-500" disabled={!!busy||scanning||!target||!stationId}
        aria-label={tr('允许此管理端自动运行本工位通过预检的普通测试')} checked={autoRun}
        onChange={e=>authorize(e.target.checked)}/>
      <span>
        <strong className="block">{tr('允许此管理端自动运行本工位通过预检的普通测试')}</strong>
        <span className={theme.textMuted}>{autoScope()}</span>
      </span>
    </label>
    <div className="wb-actions justify-end">
      <p className={'mr-auto min-w-48 flex-1 leading-5 '+theme.textMuted}>
        {tr('仅共享工位状态、脚本目录和结果摘要，不发送脚本正文。未勾选时需在本机批准任务。')}
      </p>
      <button type="button" disabled={!!busy} className={btn} onClick={onBack}>{tr('返回')}</button>
      <button type="submit" className={base+theme.button.primary} disabled={!ready||!!busy||scanning}>{tr('申请加入')}</button>
    </div>
  </form>
    {editing&&<WorkbenchStationProfiles theme={theme} devices={devices} triggerRef={trigger} onClose={()=>{edit(false);again(n=>n+1);}}/>}
  </>;
}

function Home({theme,api,base,btn,call,busy,devices}) {
  const [options,set]=useState(null);
  const [address,choose]=useState('');
  const [joining,join]=useState(false);
  const [error,warn]=useState('');
  useEffect(()=>{
    let live=true;
    api('options').then(result=>{
      if(!live)return;
      if(result.ok){
        set(result);choose(result.addresses[0]||'');
        if(result.autoError)warn(tr('自动恢复连接失败，请检查局域网并手动重试。'));
      }else warn(result.error);
    }).catch(()=>{if(live)warn(tr('读取失败'));});
    return ()=>{live=false;};
  },[api]);
  if(!options)return <p role="status">{error||tr('加载中…')}</p>;
  if(joining)return <Join {...{theme,options,base,btn,call,busy,devices}} onBack={()=>join(false)}/>;
  return <div className="space-y-3">
    {error&&<p role="alert" className="text-amber-600">{error}</p>}
    {options.saved&&<div className="flex flex-wrap items-center gap-2 rounded-lg bg-emerald-500/5 px-3 py-2">
      <HistoryRow saved={options.saved}/>
      <button type="button" className={btn} disabled={!!busy} onClick={async()=>{
        if(await call('forgetPeer'))set(prev=>({...prev,saved:null}));
      }}>{tr('忘记管理端')}</button>
      <button type="button" className={base+theme.button.primary} disabled={!!busy} onClick={()=>call('resume')}>
        <RefreshCw size={14}/>{tr('恢复连接')}</button>
    </div>}
    <div className="grid min-w-0 gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))]">
      <div className="flex flex-col gap-2 rounded-xl border border-current/10 p-4">
        <strong className="flex items-center gap-2 text-sm"><Monitor size={17} className="text-emerald-500"/>{tr('在这台电脑上管理测试')}</strong>
        <p className={'grow leading-5 '+theme.textMuted}>{tr('生成配对码，批准其他电脑加入，再选择多个工位下发测试。')}</p>
        <div className="flex flex-wrap items-center gap-2">
          {options.addresses.length>1?<SelectMenu ariaLabel={tr('本机局域网地址')} isDark={isDarkTheme(theme)} className="min-w-0 flex-[1_1_10rem]" value={address}
            options={options.addresses.map(value=>({value,label:value}))} onChange={choose} disabled={!!busy}/>:<span className={'mr-auto '+theme.textMuted}>{address||tr('当前没有可用的局域网地址')}</span>}
          <button type="button" disabled={!address||!!busy} className={base+theme.button.primary}
            onClick={()=>call('manage',{address})}>{tr('创建管理端')}</button>
        </div>
      </div>
      <div className="flex flex-col gap-2 rounded-xl border border-current/10 p-4">
        <strong className="flex items-center gap-2 text-sm"><Laptop size={17} className="text-emerald-500"/>{tr('在这台电脑上执行测试')}</strong>
        <p className={'grow leading-5 '+theme.textMuted}>{tr('自动发现管理端，输入它显示的配对码，选择本机工位接收任务。')}</p>
        <button type="button" className={btn+' self-end'} disabled={!!busy} onClick={()=>join(true)}>{tr('加入管理端')}</button>
      </div>
    </div>
  </div>;
}

function HistoryRow({saved}){
  return <span className="mr-auto break-all">{tr('上次连接')} · {saved.name} · {saved.stationName}</span>;
}

function Invite({status,btn,base,theme,busy,call}){
  const {invite,pending}=status;
  const address=status.address+':'+status.port;
  const seconds=status.remainingSeconds;
  return <>
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-current/10 p-3">
      <div className="mr-auto min-w-0">
        <div className="flex items-center gap-2">
          <Wifi size={16} className="text-emerald-500"/>
          <strong className="text-sm">{status.name}</strong>
          <code className="select-all">{address}</code>
        </div>
        <div className={'mt-1 leading-5 '+theme.textMuted}>
          {!status.discovery?tr('自动发现不可用，请在执行端手动填写此地址。'):invite?tr('请在另一台电脑点击「加入管理端」，输入此处的配对码。'):
            pending?tr('请确认两台电脑的配对标识一致。'):tr('请点击「生成配对码」邀请下一台电脑。')}
        </div>
      </div>
      <CopyButton text={address} label={tr('复制地址')} btn={btn}/>
      {invite&&<>
        <div className="text-center">
          <code className="select-all whitespace-nowrap text-lg font-bold tracking-widest">{invite.code.match(/.{4}/g).join(' ')}</code>
          <div className={theme.textMuted}>{tr('一次有效，剩余 {0} 秒',{0:seconds})}</div>
        </div>
        <CopyButton text={invite.code} label={tr('复制配对码')} btn={btn}/>
      </>}
      {!pending&&<button type="button" className={invite?btn:base+theme.button.primary}
        disabled={!!busy} onClick={()=>call('issue')}>{invite?tr('更换配对码'):tr('生成配对码')}</button>}
    </div>
    {pending&&<div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3">
      <div className="mr-auto min-w-0">
        <strong className="break-all text-sm">{pending.name} · {pending.stationName} · {pending.address}</strong>
        <p className="mt-1">{tr('执行端')} · {pending.autoRun===true?tr('申请自动运行'):tr('人工确认')}</p>
        <div className="mt-1">{tr('请确认两台电脑的配对标识一致。')} · {seconds} s</div>
      </div>
      <code className="text-lg font-bold tracking-widest">{pending.match}</code>
      <button type="button" className={btn} disabled={!!busy} onClick={()=>call('reject',{id:pending.id})}>{tr('拒绝加入')}</button>
      <button type="button" className={base+theme.button.primary} disabled={!!busy} onClick={()=>call('approve',{id:pending.id})}>{tr('同意加入')}</button>
    </div>}
  </>;
}

export default function LabQuickPanel({theme,status,busy,call,base,btn,onOpenQueue,devices=[]}) {
  const locale=useLocale();
  const api=window.electronAPI.labControl;
  const confirming=useRef(false);
  const session=useRef(0);
  useEffect(()=>()=>{session.current++;},[status.mode,status.approved,status.name,status.address,status.port,status.stationName,status.online,status.autoRun]);
  if(!status.mode)return <Home {...{theme,api,busy,call,base,btn,devices}}/>;
  const manager=status.mode==='manager', ready=manager||status.approved;
  const automatic=status.autoRun===true;
  const orders=new Map((status.data?.jobs||[]).filter(job=>job.taskId).map(job=>[job.stationId+':'+job.taskId,job]));
  function reveal(job){
    const details=document.getElementById('lab-result-'+job.id);
    if(!details)return;
    details.open=true;
    details.querySelector('summary')?.focus({preventScroll:true});
    details.scrollIntoView({block:'center'});
  }
  const authorizeLabel=automatic?tr('更新授权'):tr('启用自动运行');
  async function authorize(){
    if(confirming.current||busy||manager||!ready||!status.online)return;
    confirming.current=true;
    const stamp=session.current;
    try{
      const accepted=await confirmAppMessage({type:'warning',title:authorizeLabel,confirmLabel:authorizeLabel,
        message:tr('允许此管理端自动运行本工位通过预检的普通测试'),
        detail:[status.name,status.stationName,autoScope()].join('\n')});
      if(accepted&&stamp===session.current)await call('setAutoRun',{enabled:true});
    }finally{confirming.current=false;}
  }
  return <div className="space-y-3">
    <div className="wb-actions">
      <strong className="mr-auto break-all text-sm">{manager?tr('连接管理'):tr('工位状态')}</strong>
      {ready&&<label className="mr-2 flex cursor-pointer items-center gap-1.5">
        <input type="checkbox" className="accent-emerald-500" checked={!!status.autoResume} disabled={!!busy||!status.online}
          onChange={e=>call('autoResume',{enabled:e.target.checked})}/>
        {tr('启动时自动重连')}
      </label>}
      {!manager&&ready&&<button type="button" disabled={!!busy} className={btn} onClick={()=>call('reconnect')}>{status.online?tr('立即同步'):tr('重试连接')}</button>}
      <button type="button" disabled={!!busy} className={btn} onClick={()=>call('disable')}>{ready?tr('停用'):tr('取消')}</button>
    </div>
    {manager?<>
      <Invite {...{status,btn,base,theme,busy,call}}/>
      {!!status.data?.peers.length&&<LabDispatch theme={theme} data={status.data} call={call} busy={busy}/>}
      {!!status.data?.reports.length&&<details className="rounded-lg border border-current/10 p-3">
        <summary className="cursor-pointer font-semibold">{tr('测试结果')} · {status.data.reports.length}</summary>
        <div className="mt-2 max-h-72 divide-y divide-current/10 overflow-auto">
          {status.data.reports.slice().reverse().map(r=>{
            const order=orders.get(r.station+':'+r.id);
            return <div key={r.station+':'+r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="break-all">{order&&<strong>{order.name} · </strong>}{r.owner} · {r.id} · {r.version||tr('未记录有效版本')} · {new Date(r.at).toLocaleString(locale)}</span>
            <span>{outcomeLabel(r.counts)}</span>
            {order&&<button type="button" className={btn} onClick={()=>reveal(order)}>{tr('查看本次报告')}</button>}
          </div>;})}
        </div>
      </details>}
    </>:!ready?!status.reason&&<div className="rounded-lg bg-emerald-500/5 p-4">
      <p>{tr('正在等待管理端确认，请核对配对标识。')}</p>
      <code className="text-lg font-bold tracking-widest">{status.match}</code>
    </div>:<div className="space-y-2 rounded-lg border border-current/10 p-3">
      <p>{status.address}:{status.port} · {tr('最后同步')} {status.lastSync?new Date(status.lastSync).toLocaleString(locale):'—'} · {tr('待补传')} {status.pending}</p>
      <div className="flex flex-wrap items-center gap-2 border-t border-current/10 pt-2">
        <div className="mr-auto min-w-48 flex-1 space-y-1 leading-5">
          <strong>{modeLabel(automatic)}</strong>
          {automatic&&<span> · {tr('授权目录：{0} 个脚本',{0:status.authorizedCount??0})}</span>}
          <p className={theme.textMuted}>{autoScope()}</p>
          {automatic&&status.catalogChanged&&<p role="status" className="text-amber-600">{tr('脚本目录已变化。请核对后更新授权。')}</p>}
        </div>
        {automatic&&<button type="button" className={btn} disabled={!!busy} onClick={()=>call('setAutoRun',{enabled:false})}>{tr('关闭自动运行')}</button>}
        {(!automatic||status.catalogChanged)&&<button type="button" className={base+theme.button.primary}
          disabled={!!busy||!status.online} onClick={authorize}>{authorizeLabel}</button>}
      </div>
      {status.online&&status.awaiting>0&&<p>{tr('待批准任务：{0}。请前往「测试中心 → 任务 → 工位预约与队列」批准并核对运行。',{0:status.awaiting})}</p>}
      {onOpenQueue&&<button className={btn} type="button" onClick={onOpenQueue}>{tr('打开工位队列')}</button>}
    </div>}
  </div>;
}
