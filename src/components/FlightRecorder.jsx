import {useEffect,useState} from 'react';
import {tr,useLocale} from '../shared/i18n.js';
import {Playback} from './RoundPlayback.jsx';
import PhysicalDisplay from './PhysicalDisplay.jsx';
import SelectMenu from './SelectMenu.jsx';
import {isDarkTheme} from '../shared/theme.js';

export default function FlightRecorder({deviceId,disabled,theme,button}){
  useLocale();
  const [state,setState]=useState({});
  const [busy,setBusy]=useState(false);
  const [options,configure]=useState({quotaMiB:256,screen:false,protocol:false,keyword:''});
  const [clip,select]=useState(null);
  const api=window.electronAPI;
  useEffect(()=>{
    if(!api?.flightState||busy)return;
    let live=true,timer;
    async function update(){
      const data=await api.flightState().catch(()=>({error:'read'}));
      if(!live)return;
      setState(data);
      if(data.deviceId)timer=setTimeout(update,2000);
    }
    void update();
    return ()=>{live=false;clearTimeout(timer);};
  },[busy,api]);
  const [issue,warn]=useState('');
  async function action(fn){
    setBusy(true);warn('');
    try{
      const res=await fn();
      if(!res.ok)warn(res.error||tr('读取失败'));
      else if(res.clip)select(res);
      else setState(res);
    }catch{warn(tr('读取失败'));}finally{setBusy(false);}
  }
  if(!api?.flightState)return null;
  const active=!!state.deviceId;
  const issueHint=state.error||state.corrupt||state.warning||state.dropped;
  const toggle=k=>e=>configure({...options,[k]:e.target.checked});
  return <details className="space-y-2 rounded-xl border border-current/15 p-3 text-xs">
    <summary className="cursor-pointer text-sm font-semibold">{tr('长测黑匣子')} {active && tr('正在采集')} {state.displayActive && tr('联合画面采集中')} {Boolean(issueHint)&&tr('证据不完整')}</summary>
    <p className={theme.textMuted}>{tr('日志、任务步骤、资源与连接状态。异常前 30 秒、后 15 秒；仅回收未锁定缓存。')}</p>
    <p>{tr('剩余空间')} · {state.free==null?'—':Math.floor(state.free/1048576)} {'MiB'} · {tr('已用')} {Math.ceil((state.used||0)/1048576)} {'MiB'}</p>
    <fieldset className="flex flex-wrap items-center gap-2" disabled={busy||active||disabled}>
      <SelectMenu ariaLabel={tr('容量限制')} isDark={isDarkTheme(theme)} disabled={busy||active||disabled} compact
        options={[64,256,512,1024].map(n=>({value:String(n),label:n+' MiB'}))}
        value={String(active?state.quota/1048576:options.quotaMiB)} onChange={v=>configure({...options,quotaMiB:Number(v)})}/>
      <input maxLength={80} value={options.keyword} onChange={e=>configure({...options,keyword:e.target.value})} className={'min-w-0 rounded p-1 '+theme.input} placeholder={tr('触发关键字（可选）')}/>
      <label><input type="checkbox" checked={options.screen} onChange={toggle('screen')}/> {tr('保存画面（每 5 秒）')}</label>
      <label><input type="checkbox" checked={options.protocol} onChange={toggle('protocol')}/> {tr('包含本机纯协议压测')}</label>
    </fieldset>
    {active?<button className={button} disabled={busy} onClick={()=>action(()=>api.flightStop())}>{tr('停止采集')} · {state.deviceId}</button>
      :<button className={button} disabled={busy||disabled||!deviceId||!state.ok} onClick={()=>action(()=>api.flightStart({...options,deviceId}))}>{tr('开始长测留证')}</button>}
    {active && !state.screen && api.flightDisplay && <PhysicalDisplay key={state.startedAt} deviceId={state.deviceId} theme={theme} button={button}/>}
    {!active && <p className={theme.textMuted}>{tr('联合画面检测：取消上方“保存画面”，开始长测后可单独授权相机、采集卡或系统截图。')}</p>}
    {(issue||Boolean(issueHint))&&<p role="alert" className="text-amber-500">{issue||(state.error?tr('已停止写入，请检查空间与目录权限。'):tr('证据不完整'))} · {state.error||state.warning} · {state.dropped||0}</p>}
    <div className="max-h-52 overflow-auto">
      {state.clips?.map(c=><button key={c.id} className="block w-full rounded p-1.5 text-left hover:bg-current/10" disabled={busy} onClick={()=>action(()=>api.flightRead(c.id))}>
        {new Date(c.at).toLocaleString()} · {c.kind} × {c.count} · #{c.round??'—'} · −{c.beforeMs/1000} / +{c.afterMs/1000}s
        {(!c.closed||c.interrupted||c.dropped>0||c.beforeMs<30000||c.afterMs<15000)&&tr('证据不完整')}
      </button>)}
    </div>
    {clip&&<Playback key={clip.clip.id} data={clip} button={button} onClose={()=>select(null)}/>}
  </details>;
}
