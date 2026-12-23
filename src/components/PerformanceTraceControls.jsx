import { cloneElement, useState } from 'react';
import { Activity, Check, Rocket, Power, MousePointer2, Layers, MemoryStick, ClockAlert, Settings2, CheckCircle2, ChevronDown, FileInput, Info, Loader2, Play, RefreshCw, TriangleAlert } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu.jsx';
import ApplicationPicker from './ApplicationPicker.jsx';
import './DiagnosticWorkspace.css';
import './TraceCapture.css';

const sceneIcons={launch:Rocket,boot:Power,ui:MousePointer2,frames:Layers,memory:MemoryStick,anr:ClockAlert};

export default function PerformanceTraceControls({condensed,panel,setPanel,theme,isDark,deviceId,deviceSelector,android,online,pending,active,
  scenario,capacity,retryCheck,act,setError,message,importHelp}) {
  useLocale();
  const [expanded,expand]=useState(false);
  const {scene,seconds}=panel;
  const {probe,checking}=capacity;
  const busy=!!pending||active;
  const canCheck=android&&online;
  const disabled=busy||!canCheck||checking;
  const importing=pending==='import';
  const advisory=probe&&['high','unknown'].includes(probe.loadLevel);
  const capture=panel.capture||{};
  const change=(patch,duration=seconds)=>{
    setError('');setPanel(prev=>({...prev,seconds:duration,capture:{...capture,ownerId:deviceId,...patch}}));
  };
  const target=scene!=='boot'&&(capture.packageName||probe?.foregroundPackage);
  const stacks=target&&probe?.sdk>=31&&probe.sources.includes('linux.perf');
  const heap=target&&probe?.sources.includes('android.heapprofd');
  const devices=deviceSelector?.props.options?.filter(item=>!item.disabled).length;
  const durations=capture.rolling?[60,300,1800,3600,7200]:scene==='boot'?[10,30,60]:[5,10,20,30];
  const rolling=value=>change({rolling:value,manualDuration:false},value?300:10);
  const durationOptions=durations.map(n=>({value:String(n),label:capture.rolling?n/60+' min':n+' s'}));
  if(!capture.rolling)durationOptions.unshift({value:'auto',label:tr('自动 · {0}',{0:probe?probe.recommendedSeconds+' s':'—'})});
  const auto=!capture.rolling&&!capture.manualDuration;
  const collapsed=condensed&&!expanded;
  const selectScene=value=>{
    if(busy||value===scene)return;
    setError('');
    const resetDuration=value==='boot'?![10,30,60].includes(seconds):!capture.rolling&&seconds>30;
    setPanel({...panel,scene:value,capture:value==='boot'?undefined:panel.capture,seconds:resetDuration?10:seconds});
  };
  const selectedDevice=deviceSelector?.props.options?.find(o=>o.value===deviceId)?.label;
  const duration=durationOptions.find(option=>option.value===(auto?'auto':String(seconds)))?.label;
  const start=<button type="button" disabled={disabled||!probe?.ready||!probe.token} onClick={()=>act('start')}
    className="wb-btn wb-primary trace-start">
    {pending==='start'||checking?<Loader2 size={15} className="animate-spin"/>:<Play size={15}/>}
    {checking?tr('检查中…'):tr('开始追踪')}
  </button>;
  const enabledOptions=[
    capture.stacks&&tr('调用栈采样'),capture.heap&&tr('原生堆采样'),capture.joint&&tr('联合采证 · 录屏、日志与性能'),
    capture.trigger&&tr('异常触发保存'),capture.rolling&&tr('滚动缓冲'),
  ].filter(Boolean);
  const subtitle=canCheck?tr('开始追踪后，请在设备上复现问题。'):tr('无需连接设备，可导入本机跟踪文件。');
  return <section data-condensed={collapsed} className={`trace-setup rounded-xl border ${theme.card}`}>
    <header className="diagnostic-header trace-controls">
      {condensed?<button type="button" className="tp-setup-toggle" aria-expanded={expanded}
        onClick={()=>expand(!expanded)} title={capacity.error||tr('采集设置')}>
        <Settings2 size={16}/>{expanded?tr('收起设置'):tr('采集设置')}
        {collapsed&&<small>{[selectedDevice||tr('离线'),scenario[scene],target,duration,...enabledOptions].filter(Boolean).join(' · ')}</small>}
        <ChevronDown size={14}/></button>
        :<div className="trace-heading">
          <span><Activity size={22}/></span>
          <div><h3>{tr('Android 深度追踪 · Perfetto')}</h3><p className="trace-muted">{subtitle}</p></div>
        </div>}
      <div className="trace-actions">
        <button type="button" data-trace-import aria-label={tr('导入跟踪')} title={importHelp} disabled={busy}
          className="wb-btn trace-import" onClick={()=>act('import',{scene})}>
          {importing?<Loader2 size={15} className="animate-spin"/>:<FileInput size={15}/>}{tr('导入跟踪')}</button>
        {collapsed&&canCheck&&start}
      </div>
    </header>
    {!collapsed&&<div className="diagnostic-setup">
      <div className="trace-targets">
        {deviceSelector&&<div className="trace-device-box">
          <span>{tr('目标设备')}</span>
          {cloneElement(deviceSelector,{disabled:deviceSelector.props.disabled||busy,onChange:id=>{
            setPanel(prev=>({...prev,capture:undefined,seconds:prev.capture?.rolling?10:prev.seconds}));deviceSelector.props.onChange(id);
          }})}
        </div>}
        <div className="trace-target">
          <span>{tr('目标应用')}</span>
          <ApplicationPicker device={{id:deviceId,status:canCheck?'device':'offline'}} theme={theme}
            value={scene==='boot'?'':capture.packageName} disabled={busy||!canCheck||scene==='boot'} label={tr('目标应用')}
            emptyOption={{label:tr('自动识别前台应用')}} onChange={packageName=>change({packageName})}
            placeholder={scene==='boot'?tr('启动阶段'):target?tr('自动 · {0}',{0:target}):tr('自动识别前台应用')}/>
        </div>
        <div className="trace-seconds">
          <span>{tr('追踪时长')}</span>
          <SelectMenu ariaLabel={tr('追踪时长')} isDark={isDark} value={auto?'auto':String(seconds)}
            disabled={busy||!canCheck} options={durationOptions}
            onChange={v=>change({manualDuration:v!=='auto'},v==='auto'?10:Number(v))}/>
        </div>
      </div>
      <div role="group" aria-label={tr('追踪场景')}>
        <p className="trace-muted mb-1.5">{tr('追踪场景')}</p>
        <div className="diagnostic-scenes">
          {Object.entries(scenario).map(([value,label])=>{
            const Icon=sceneIcons[value]||Activity;
            return <button key={value} type="button" aria-pressed={scene===value} disabled={busy} onClick={()=>selectScene(value)}>
              <Icon size={18} aria-hidden="true"/>{label}{scene===value&&<Check size={14} aria-hidden="true"/>}
            </button>;
          })}
        </div>
      </div>
      {canCheck&&<details className="trace-notes trace-more">
        <summary><ChevronDown size={14}/>{tr('更多设置')}
          {enabledOptions.length>0&&<small>{enabledOptions.join(' · ')}</small>}
        </summary>
        <div className="trace-advanced">
          {probe&&<div className="trace-inline trace-muted">
            <span>{[probe.model,probe.resolution,probe.refreshHz&&probe.refreshHz+' Hz',probe.targetPid&&'PID '+probe.targetPid,
              probe.appVersion,devices>1&&tr('{0} 台在线',{0:devices})].filter(Boolean).join(' · ')}</span>
            <span className="trace-facts">API {probe.sdk} · {tr('负载')} {probe.loadLevel==='unknown'?'—':probe.load+' / '+probe.cores+' CPU'}</span>
          </div>}
          {probe&&<p className="trace-muted">{Number.isFinite(probe.freeKiB)?(probe.freeKiB/1024).toFixed(0)+' MiB · ':''}{tr('最长')} {probe.maxSeconds} s · {probe.sources.join(' · ')||'—'}</p>}
          {scene!=='boot'&&<>
            <div className="trace-inline mt-2">
              <label><input type="checkbox" disabled={busy||capture.rolling||(!stacks&&!capture.stacks)} checked={!!capture.stacks}
                onChange={e=>change({stacks:e.target.checked})}/>{tr('调用栈采样')}</label>
              <label><input type="checkbox" disabled={busy||capture.rolling||(!heap&&!capture.heap)} checked={!!capture.heap}
                onChange={e=>change({heap:e.target.checked})}/>{tr('原生堆采样')}</label>
            </div>
            <p className="trace-muted">{tr('采样需要目标应用、设备数据源及应用允许分析。权限不足时可能没有样本。')}</p>
            <div className="trace-inline mt-2">
              <label><input type="checkbox" disabled={busy||capture.rolling} checked={!!capture.joint}
                onChange={e=>change({joint:e.target.checked})}/>{tr('联合采证 · 录屏、日志与性能')}</label>
              <label><input type="checkbox" disabled={busy} checked={!!capture.trigger}
                onChange={e=>change({trigger:e.target.checked})}/>{tr('异常触发保存')}</label>
              <label><input type="checkbox" disabled={busy||capture.joint||capture.stacks||capture.heap}
                checked={!!capture.rolling} onChange={e=>rolling(e.target.checked)}/>{tr('滚动缓冲')}</label>
            </div>
            {capture.trigger&&<p className="trace-muted">{tr('监听整机日志，首次出现崩溃、ANR 或连续跳过至少 30 帧时，再采集最多 2 秒后保存。')}</p>}
          </>}
        </div>
      </details>}
    </div>}
    {capacity.error&&<p role="alert" className="trace-caution">{capacity.error}</p>}
    {probe&&!probe.ready&&<p role="alert" className="trace-caution">{probe.issues.map(message).join(' · ')} · {tr('深度指标未验证，可继续普通监控。')}</p>}
    {scene==='boot'&&canCheck&&<p className="trace-caution">{tr('需要单独确认并手动重启。已存在的启动配置或跟踪不会被覆盖。')}</p>}
    {capture.rolling&&<p className="trace-muted trace-buffer-note">{tr('滚动缓冲仅保留最近的 12 MiB 数据，停止或超时后取回。')}</p>}
    {!collapsed&&<footer className="diagnostic-actions">
      {canCheck?<div className="trace-inline" role="status">
        {probe?.ready&&<strong className={advisory?'trace-amber':'trace-green'}>
          {advisory?<TriangleAlert size={15}/>:<CheckCircle2 size={15}/>}
          {probe.loadLevel==='high'?tr('负载较高，仍可追踪'):probe.loadLevel==='unknown'?tr('负载暂不可用，仍可追踪'):tr('采集就绪')}
        </strong>}
        {probe?.ready&&!auto&&!capture.rolling&&seconds!==probe.recommendedSeconds&&
          <button type="button" className="trace-link" disabled={disabled} onClick={()=>change({manualDuration:false},probe.recommendedSeconds)}>
            {tr('建议采集 {0} 秒',{0:probe.recommendedSeconds})} · {tr('应用建议时长')}
          </button>}
        <button type="button" disabled={disabled} onClick={retryCheck} className="wb-btn wb-ghost wb-compact">
          <RefreshCw size={14} className={checking?'animate-spin':''}/>{tr('重新检查')}</button>
      </div>:<p role="status" className="trace-muted trace-inline"><Info size={14}/>
        {deviceId&&!android?tr('系统不支持'):tr('设备离线，重新连接后将自动检查。')}</p>}
      <div className="diagnostic-submit">{start}</div>
    </footer>}
  </section>;
}
