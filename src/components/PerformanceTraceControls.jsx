import { cloneElement, useState } from 'react';
import { Settings2, CheckCircle2, ChevronDown, FileInput, Info, Loader2, Play, RefreshCw, TriangleAlert } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu.jsx';
import ApplicationPicker from './ApplicationPicker.jsx';
import './TraceCapture.css';

export default function PerformanceTraceControls({condensed,panel,setPanel,theme,isDark,deviceId,deviceSelector,android,online,pending,active,
  scenario,capacity,button,retryCheck,act,setError,message,importHelp}) {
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

  return <section data-condensed={!!condensed&&!expanded} className={`trace-setup rounded-xl border ${theme.card}`}>
    <div className="trace-controls">
      {condensed&&<button className="tp-setup-toggle trace-link" aria-expanded={expanded}
        onClick={()=>expand(!expanded)} title={capacity.error||tr('采集设置')}>
        <Settings2 size={15}/>{expanded?tr('收起设置'):tr('采集设置')}
        {!expanded&&<small>{[deviceSelector?.props.options?.find(o=>o.value===deviceId)?.label||tr('离线'),scenario[scene],capture.rolling?seconds/60+' min':auto?probe?.recommendedSeconds&&probe.recommendedSeconds+' s':seconds+' s'].filter(Boolean).join(' · ')}</small>}
        <ChevronDown size={14}/></button>}
      {deviceSelector&&<div className="trace-device-box">
        {cloneElement(deviceSelector,{disabled:deviceSelector.props.disabled||busy,onChange:id=>{
          setPanel(prev=>({...prev,capture:undefined,seconds:prev.capture?.rolling?10:prev.seconds}));deviceSelector.props.onChange(id);
        }})}
      </div>}
      <div className="trace-target">
        <ApplicationPicker device={{id:deviceId,status:canCheck?'device':'offline'}} theme={theme}
          value={scene==='boot'?'':capture.packageName} disabled={busy||!canCheck||scene==='boot'} label={tr('目标应用')}
          emptyOption={{label:tr('自动识别前台应用')}} onChange={packageName=>change({packageName})}
          placeholder={scene==='boot'?tr('启动阶段'):target?tr('自动 · {0}',{0:target}):tr('自动识别前台应用')}/>
      </div>
      <div className="trace-source">
        <SelectMenu compact ariaLabel={tr('追踪场景')} className="min-w-0 flex-1" isDark={isDark} value={scene}
          disabled={busy} options={Object.entries(scenario).map(([value,label])=>({value,label}))} onChange={v=>{
            setError('');
            setPanel({...panel,scene:v,capture:v==='boot'?undefined:panel.capture,
              seconds:(v==='boot'&&![10,30,60].includes(seconds))||(v!=='boot'&&!capture.rolling&&seconds>30)?10:seconds});
          }}/>
        <SelectMenu compact ariaLabel={tr('追踪时长')} className="trace-seconds" isDark={isDark} value={auto?'auto':String(seconds)}
          disabled={busy||!canCheck} options={durationOptions}
          onChange={v=>change({manualDuration:v!=='auto'},v==='auto'?10:Number(v))}/>
      </div>
      <div className="trace-actions">
        <button type="button" disabled={disabled||!probe?.ready||!probe.token} onClick={()=>act('start')}
          className={'trace-start '+theme.button.primary}>
          {pending==='start'||checking?<Loader2 size={15} className="animate-spin"/>:<Play size={15}/>}{checking?tr('检查中…'):tr('开始追踪')}</button>
        <button type="button" data-trace-import aria-label={tr('导入跟踪')} title={importHelp} disabled={busy}
          className={button+' trace-import'} onClick={()=>act('import',{scene})}>
          {importing?<Loader2 size={15} className="animate-spin"/>:<FileInput size={15}/>}{tr('导入跟踪')}</button>
      </div>
    </div>
    {!active&&!canCheck&&<p role="status" className="trace-muted trace-inline"><Info size={14}/>
      {deviceId&&!android?tr('系统不支持'):tr('设备离线，重新连接后将自动检查。')}
      {tr('无需连接设备，可导入本机跟踪文件。')}</p>}
    {capacity.error&&<p role="alert" className="trace-caution">{capacity.error}</p>}
    {scene==='boot'&&canCheck&&<p className="trace-caution">{tr('需要单独确认并手动重启。已存在的启动配置或跟踪不会被覆盖。')}</p>}
    {canCheck&&!active&&<details className="trace-notes trace-more">
      <summary><ChevronDown size={13}/>{tr('更多设置')}{devices>1&&<span>{tr('{0} 台在线',{0:devices})}</span>}
        {!!probe&&<span className={probe.ready&&!advisory?'trace-green':'trace-amber'}>
          {probe.ready&&!advisory?<CheckCircle2 size={14}/>:<TriangleAlert size={14}/>}
          {probe.ready?(advisory?tr('建议采集 {0} 秒',{0:probe.recommendedSeconds}):tr('采集就绪')):tr('采集详情')}
        </span>}</summary>
      <div className="trace-inline mt-2">
        <button type="button" disabled={disabled} onClick={retryCheck} className={button}>
          <RefreshCw size={14} className={checking?'animate-spin':''}/>{tr('重新检查')}</button>
        {probe&&<span className="trace-muted">{[probe.model,probe.resolution,probe.refreshHz&&probe.refreshHz+' Hz',
          probe.targetPid&&'PID '+probe.targetPid,probe.appVersion].filter(Boolean).join(' · ')}</span>}
      </div>
      {probe&&<div className="trace-inline mt-2" role="status">
        {probe.ready?<><strong className={advisory?'trace-amber':'trace-green'}>
          {advisory?<TriangleAlert size={14}/>:<CheckCircle2 size={14}/>}
          {probe.loadLevel==='high'?tr('负载较高，仍可追踪'):probe.loadLevel==='unknown'?tr('负载暂不可用，仍可追踪'):tr('采集就绪')}
        </strong>
        <span className="trace-muted">{tr('建议采集 {0} 秒',{0:probe.recommendedSeconds})}</span>
        {!auto&&seconds!==probe.recommendedSeconds&&<button type="button" className="trace-link" disabled={disabled}
          onClick={()=>change({manualDuration:false},probe.recommendedSeconds)}>{tr('应用建议时长')}</button>}</>:
          <span className="trace-amber">{probe.issues.map(message).join(' · ')} · {tr('深度指标未验证，可继续普通监控。')}</span>}
        <span className="trace-facts trace-muted">API {probe.sdk} · {tr('负载')} {probe.loadLevel==='unknown'?'—':probe.load+' / '+probe.cores+' CPU'}</span>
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
    </details>}
    {capture.rolling&&<p className="trace-muted">{tr('滚动缓冲仅保留最近的 12 MiB 数据，停止或超时后取回。')}</p>}
    {probe&&!probe.ready&&<p role="alert" className="trace-caution">{probe.issues.map(message).join(' · ')}</p>}
  </section>;
}
