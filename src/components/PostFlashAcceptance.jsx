import {useEffect, useState} from 'react';
import {tr, useLocale, formatDateTime} from '../shared/i18n.js';
import {isDarkTheme} from '../shared/theme.js';
import SelectMenu from './SelectMenu.jsx';

function label(state) {
  if (state==='observed') return tr('已记录');
  if (state==='pass') return tr('通过');
  if (state==='fail') return tr('失败');
  return tr('未验证');
}

function wakeState(value){
  if(value==='Awake')return tr('运行中');
  if(value==='Dreaming')return tr('屏幕保护');
  if(value==='Asleep'||value==='Dozing')return tr('待机');
  return tr('未验证');
}

function runStatus(run) {
  const status={waiting:tr('等待原设备启动，最长 120 秒'),changed:tr('测试工位已变更，请刷新后重试。'),
    'checking-app':tr('系统已启动，正在等待应用进程'),'app-timeout':tr('系统已启动，未在时限内确认应用进程'),
    cancelled:tr('已取消'),timeout:tr('启动未确认，已超时'),unavailable:tr('读取失败')};
  if(run.phase==='done')return run.functional==='pass'?tr('验收通过'):
    run.functional==='fail'?tr('部分检查未通过'):tr('部分检查未确认');
  if(run.phase==='changed'&&run.reason)return tr('已停止');
  return status[run.phase];
}

function reasonText(run) {
  if(['cancelled','done'].includes(run.phase))return '';
  const messages={
    'no-adb':tr('未检测到目标 ADB，请保持原 USB 连接并开启调试。'),
    'adb-error':tr('读取 ADB 失败，请检查连接。'),offline:tr('设备离线'),unauthorized:tr('请在设备上允许 USB 调试。'),
    usb:tr('无法读取 USB 状态，请检查数据线和驱动。'),ambiguous:tr('无法确定唯一目标，请只连接本次刷写的设备。'),
    mismatch:tr('设备身份与本次写入不符，已停止检查。'),
    booting:run.phase==='waiting'?tr('已连接 ADB，等待系统完成启动。'):'',
  };
  return messages[run.reason];
}

function wirelessOptions(){
  return [{value:'observe',label:tr('仅记录开关')},{value:'1',label:tr('要求已开启')},
    {value:'0',label:tr('要求已关闭')},{value:'connected',label:tr('要求已连接')}];
}

function CheckDetails({checks,names}){
  return Object.entries(checks).map(([key,c])=>{
    if(key==='wake')return <p key={key}>{names[key]} · {wakeState(c.actual)}</p>;
    if(['packages','ready','power'].includes(key))return <p key={key}>{names[key]} · {label(c.status)}</p>;
    if(!['wifi','bluetooth'].includes(key))
      return <p className="break-all" key={key}>{key==='build'&&!c.expected?tr('构建标识'):names[key]} · {c.expected&&c.expected+' / '}{c.actual||'—'} · {label(c.status)}</p>;
    const goal=wirelessOptions().find(o=>o.value===c.expected)?.label||tr('仅记录开关');
    const state=c.actual==='1'?tr('已开启'):c.actual==='0'?tr('已关闭'):tr('未验证');
    const link=c.expected!=='connected'?tr('连通性未检查'):c.connection==='connected'?tr('已连接'):
      c.connection==='disconnected'?tr('未连接'):tr('未验证');
    return <p className="break-all" key={key}>{names[key]} · {goal} / {state} · {tr('连接状态')}：{link} · {c.status==='observed'?tr('已读取开关'):label(c.status)}</p>;
  });
}

export default function PostFlashAcceptance({theme,platform,firmwareId,job,onAcceptance}) {
  useLocale();
  const [config,setConfig]=useState({build:'',packageName:'',version:'',power:false,wifi:'observe',bluetooth:'observe'});
  const [stations,setStations]=useState([]);
  const [builds,setBuilds]=useState([]);
  const [selected,select]=useState('');
  const [data,setData]=useState({});
  const [warning,warn]=useState(false);
  const [pending,setPending]=useState(false);
  const jobId=job?.id,phase=job?.phase;
  const station=stations.find(s=>s.id===selected);
  const api=window.electronAPI?.firmwareAcceptance;
  const run=data.run?.jobId===jobId && data.run?.firmwareId===firmwareId && data.run?.platform===platform?data.run:null;
  useEffect(()=>{onAcceptance?.(run);},[onAcceptance,run]);
  useEffect(()=>{
    if(!api)return;
    let disposed=false,timer;
    async function refresh(){
      try{
        const next=await api(platform,{action:'state',firmwareId,jobId});
        if(disposed)return;
        if(!next.ok){warn('read');return;}
        setData(next);
        if(next.busy)timer=setTimeout(refresh,1200);
      }catch{if(!disposed)warn('read');}
    }
    if(!pending)void refresh();
    return ()=>{disposed=true;clearTimeout(timer);};
  },[api,platform,firmwareId,jobId,phase,pending]);
  if(!api)return null;
  const checking=run?.phase==='waiting'||run?.phase==='checking-app';
  const action=async type=>{
    setPending(true);warn(false);
    try{
      const suite=type==='prepare'&&data.prepared ? null : {...config,stationId:station?.id,revision:station?.revision};
      const result=await api(platform,{action:type,firmwareId,jobId,runId:run?.runId,
        ...(['prepare','start'].includes(type)&&{suite})});
      if(result.ok)setData(result);else warn(true);
    }catch{warn(true);}finally{setPending(false);}
  };
  const load=async e=>{
    if(!e.currentTarget.open)return;
    const [response,library]=await Promise.all([
      window.electronAPI.testStationsList?.().catch(()=>null),
      window.electronAPI.firmwareLibrary?.(platform,{action:'list'}).catch(()=>null),
    ]);
    const rows=response?.items?.filter(x=>x.deviceId) || [];
    setStations(rows);
    if(rows.length===1&&!selected)select(rows[0].id);
    setBuilds(library?.items||[]);
  };
  const names={build:tr('预期构建标识'),version:tr('预期应用版本'),app:tr('预期应用版本'),packageName:tr('包名'),
    android:tr('系统版本'),display:tr('分辨率'),packages:tr('包管理服务'),wake:tr('唤醒状态'),
    ready:tr('应用进程'),wifi:'Wi-Fi',bluetooth:tr('蓝牙状态'),power:tr('获取电源状态')};
  const button='rounded-md px-2 py-1.5 disabled:opacity-40 '+theme.button.secondary;
  const canStart=station && config.build.trim() && (!config.packageName || config.version.trim());
  const hint=run&&reasonText(run);
  const dark=isDarkTheme(theme);
  const tone=run?.functional==='pass'?(dark?'text-emerald-300':'text-emerald-700'):
    run?.functional==='fail'?(dark?'text-red-300':'text-red-700'):theme.textMuted;
  const afterWrite=phase==='written'&&!run;
  const advanced=<details onToggle={load}>
      <summary className="cursor-pointer py-1">{tr('刷后自动检查 · 高级选项')} {data.prepared && tr('已启用')}</summary>
      <p className={theme.textMuted}>{tr('默认检查启动、ADB、系统版本和基础功能。可另设工位验收条件。')}</p>
      <p className={theme.textMuted}>{tr('独立只读任务，不影响写入结果。按工位 USB 序列号核对原机。')}</p>
      {!data.prepared && <div className="my-2 grid gap-2 sm:grid-cols-2">
        {!!builds.length && <div className="sm:col-span-2">
          <SelectMenu compact ariaLabel={tr('从版本库填入预期值')} placeholder={tr('从版本库填入预期值')} isDark={isDarkTheme(theme)} value=""
            options={builds.map(b=>({value:b.sha256,label:[b.product,b.hardware,b.build,b.sha256.slice(0,8)].join(' · ')}))}
            onChange={digest=>{
              const item=builds.find(row=>row.sha256===digest);
              if(item)setConfig(old=>({...old,build:item.build,packageName:item.packageName,version:item.version}));
            }}/>
        </div>}
        <SelectMenu options={stations.map(s=>({value:s.id,label:s.name+' · '+s.deviceId}))} isDark={isDarkTheme(theme)}
          ariaLabel={tr('测试工位')} placeholder={tr('测试工位')} value={selected} onChange={id=>{select(id);setConfig({...config,power:false});}} />
        {['build','packageName','version'].map(key=><input key={key} aria-label={names[key]} placeholder={names[key]} value={config[key]} className={'min-w-0 rounded border p-2 '+theme.input} onChange={e=>setConfig({...config,[key]:e.target.value})}/>)}
        {['wifi','bluetooth'].map(key=><div key={key} className="min-w-0 space-y-1">
          <p className={theme.textMuted}>{names[key]}</p>
          <SelectMenu compact ariaLabel={names[key]} options={wirelessOptions()} isDark={isDarkTheme(theme)} value={config[key]}
            onChange={value=>setConfig(old=>({...old,[key]:value}))}/>
        </div>)}
        <p className={'sm:col-span-2 '+theme.textMuted}>{tr('仅检查当前连接，不主动联网或配对。')}</p>
        {station?.serial && station.template?.protocol==='xbh' && <label><input type="checkbox" checked={config.power} onChange={e=>setConfig({...config,power:e.target.checked})} /> {station.serial.path} · {names.power}</label>}
      </div>}
      <button type="button" className={button} disabled={pending||data.busy||(!data.prepared&&!canStart)} onClick={()=>action(afterWrite?'start':'prepare')}>
        {afterWrite?tr('开始验收'):data.prepared?tr('取消'):tr('本次写入后自动验收')}</button>
    </details>;
  return <div className="min-w-0 space-y-2 border-t border-current/10 pt-2 text-xs">
    {warning && <p role="alert">{warning==='read'?<>{tr('读取失败')} <button type="button" className={button} disabled={pending} onClick={()=>action('state')}>{tr('重试')}</button></>:tr('请核对工位、USB 序列号与验收条件。')}</p>}
    {run && <div className="space-y-1.5 leading-5" data-post-flash={run.phase}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status" className="font-medium">{tr('刷后验收')} · <span className={tone}>{runStatus(run)}</span></span>
        {checking?<button type="button" className={button} disabled={pending} onClick={()=>action('cancel')}>{tr('取消检查')}</button>:
          run.runId&&<button type="button" className={button} disabled={pending||data.busy} onClick={()=>action('recheck')}>{tr('仅重新验收')}</button>}
      </div>
      {hint&&<p className={theme.textMuted}>{hint}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span>{'ADB'} · {label(run.adb)}</span>
        <span>{tr('系统启动')} · {label(run.boot)}</span>
        {run.checks.wake?.actual && <span>{wakeState(run.checks.wake.actual)}</span>}
        <span className={tone}>{run.automatic?tr('功能验收'):tr('所选检查项')} · {label(run.functional)}</span>
      </div>
      {run.boot==='pass'&&<p className="break-all">{tr('系统版本')} · {run.checks.android?.actual?['Android',run.checks.android.actual].join(' '):tr('未验证')}
        {' · '}{tr('构建标识')} · {run.checks.build?.actual||tr('未验证')}</p>}
      <details><summary className="cursor-pointer">{tr('查看详情')}</summary>
        {!run.recheckOf&&<p>{tr('写入完成至启动确认')} · {run.bootMs ?? '—'} ms</p>}
        <p className="break-all">{run.jobId} · {run.sha256||tr('未知')}</p>
        <CheckDetails checks={run.checks} names={names}/>
        {run.storageError && <p role="alert">{tr('保存失败')}</p>}
        {!!data.history?.length&&<div className="mt-2 max-h-36 overflow-y-auto border-t border-current/10 pt-2">
          <strong>{tr('历次验收')}</strong>
          {data.history.map(previous=><details key={previous.runId}>
            <summary className="cursor-pointer py-1">{formatDateTime(previous.startedAt)} · {runStatus(previous)} · {label(previous.functional)}</summary>
            <CheckDetails checks={previous.checks} names={names}/>
          </details>)}
        </div>}
      </details>
    </div>}
    {!checking&&advanced}
  </div>;
}
