import {useEffect,useRef,useState} from 'react';
import {tr,useLocale} from '../shared/i18n.js';
import {createDisplaySampler} from '../shared/displaySampler.js';
import {W,H,sources} from '../../electron/lib/physical-display.mjs';
import SelectMenu from './SelectMenu.jsx';
import {isDarkTheme} from '../shared/theme';

const fresh=key=>({x:5,y:key==='camera'?10:5,width:90,height:85,rotation:0,mask:[],
  exposure:0,uncertaintyMs:250,dynamic:false,freezeMs:5000});
const labels=()=>({camera:tr('相机 · 实屏'),capture:tr('采集卡 · 输出链路'),screen:tr('系统截图')});
const statuses=()=>({black:tr('黑屏'),noise:tr('疑似花屏'),dim:tr('疑似背光偏暗'),freeze:tr('疑似冻结'),
  normal:tr('正常'),occluded:tr('镜头疑似遮挡'),'no-signal':tr('无信号'),calibration:tr('校准失效'),pending:tr('等待连续帧')});
const joint=()=>({'physical-path':tr('系统或输出链路有画面，请检查实屏链路。'),
  inspect:tr('检测到画面异常，请对照同窗日志。'),unverified:tr('尚未核实实体面板是否点亮。'),
  observed:tr('相机观测到实屏画面。'),unaligned:tr('来源时间未对齐，不做联合判断。')});

function CalibrationFields({settings:s,update,field,isCamera,dark}) {
  const fields=[[tr('左侧 (%)'),'x'],[tr('顶部 (%)'),'y'],[tr('宽度 (%)'),'width'],[tr('高度 (%)'),'height']];
  const input=(title,value,set,max=100,min=0,step=1)=><label key={title} className="grid min-w-0 gap-1">
    {title}<input className={field} type="number" min={min} max={max} step={step} value={value} onChange={e=>set(Number(e.target.value))}/>
  </label>;
  return <details className="space-y-2">
    <summary className="cursor-pointer">{tr('关注区域与隐私遮罩')}</summary>
    {isCamera && <p>{tr('画面顶部 6% 留作面板外静态参照，不留存像素。请保持照明稳定。')}</p>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{fields.map(([label,key])=>input(label,s[key],value=>update(key,value)))}</div>
    <label className="flex items-center gap-1"><input type="checkbox" checked={!!s.mask.length}
      onChange={e=>update('mask',e.target.checked?[40,40,20,20]:[])}/>{tr('遮罩隐私区域')}</label>
    {s.mask.length>0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{fields.map(([label],i)=>
      input(label,s.mask[i],value=>update('mask',s.mask.map((v,j)=>j===i?value:v))))}</div>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <div className="grid gap-1">{tr('旋转角度')}<SelectMenu compact isDark={dark} ariaLabel={tr('旋转角度')}
        value={s.rotation} onChange={value=>update('rotation',value)}
        options={[0,90,180,270].map(value=>({value,label:value+'°'}))}/></div>
      {input(tr('曝光补偿 (EV)'),s.exposure,value=>update('exposure',value),2,-2,.25)}
      {input(tr('时间误差 (ms)'),s.uncertaintyMs,value=>update('uncertaintyMs',value),5000)}
      {s.dynamic && input(tr('冻结阈值 (ms)'),s.freezeMs,value=>update('freezeMs',value),120000,2000,500)}
    </div>
    <label className="flex items-center gap-1"><input type="checkbox" checked={s.dynamic}
      onChange={e=>update('dynamic',e.target.checked)}/>{tr('预期动态图案，检测冻结')}</label>
  </details>;
}

export default function PhysicalDisplay({deviceId,theme,button}) {
  useLocale();
  const api=window.electronAPI;
  const [stations,setStations]=useState([]),[stationId,setStation]=useState('');
  const [videos,setVideos]=useState([]),[inputs,setInputs]=useState({});
  const [settings,configure]=useState(()=>Object.fromEntries(sources.map(key=>[key,fresh(key)])));
  const [selected,choose]=useState(['screen']);
  const [authorized,authorize]=useState(false),[continuous,record]=useState(false);
  const [phase,setPhase]=useState('idle'),[message,notify]=useState('');
  const [result,setResult]=useState(null),[profile,setProfile]=useState(null);
  const current=useRef(null),canvases=useRef({});
  const active=phase!=='idle';
  const dark=isDarkTheme(theme);
  const field='w-full min-w-0 rounded-md border px-2 py-1 '+theme.input;
  useEffect(()=>{
    let live=true;
    const update=()=>navigator.mediaDevices?.enumerateDevices().then(rows=>{
      if(live)setVideos(rows.filter(row=>row.kind==='videoinput'));
    }).catch(()=>{});
    void api.testStationsList().then(value=>{
      if(live)setStations((value.items || []).filter(row=>row.deviceId===deviceId));
    }).catch(()=>{});
    void update();
    navigator.mediaDevices?.addEventListener('devicechange',update);
    return ()=>{
      live=false;
      navigator.mediaDevices?.removeEventListener('devicechange',update);
      void current.current?.stop();current.current=null;
    };
  },[api,deviceId]);

  function stop(error=''){
    const sampler=current.current;
    current.current=null;
    void sampler?.stop();
    authorize(false);record(false);
    setPhase('idle');notify(error);
  }
  async function start(){
    const failure=tr('预览失败或采集已停止，请核对授权、工位及输入信号。');
    if(current.current)return;
    if(selected.includes('camera') && selected.includes('capture') &&
      (!inputs.camera || !inputs.capture || inputs.camera===inputs.capture)) {
      notify(tr('请为相机和采集卡选用不同的视频输入。'));return;
    }
    setResult(null);setProfile(null);setPhase('opening');notify('');
    const sampler=createDisplaySampler({api,canvases:canvases.current,
      selection:{stationId,inputs,sources:selected,settings,authorized,continuous},
      changed:setResult,failed:()=>{if(current.current===sampler)stop(failure);}});
    current.current=sampler;
    try {
      await sampler.open();
      if(current.current!==sampler)return;
      setPhase('preview');
      const rows=await navigator.mediaDevices?.enumerateDevices();
      if(rows && current.current===sampler)setVideos(rows.filter(row=>row.kind==='videoinput'));
    } catch {if(current.current===sampler)stop(failure);}
  }
  async function begin(){
    const sampler=current.current;
    if(!sampler)return;
    try{
      const calibration=await sampler.calibrate();
      if(current.current!==sampler)return;
      setProfile(calibration);setPhase('monitoring');notify('');
    }catch{notify(tr('画面授权已失效或校准无效，请核对工位和正常参考画面。'));}
  }
  return <details className="space-y-2 rounded-lg border border-current/15 p-3">
    <summary className="cursor-pointer font-semibold">{tr('联合画面检测')} {active && <span role="status" className="text-emerald-500">● {tr('联合画面采集中')}</span>}</summary>
    <p className={theme.textMuted}>{tr('仅用于排查，不判定硬件损坏。关闭复现窗口或停止采集会释放视频输入。')}</p>
    <fieldset disabled={active} className="space-y-2">
      <SelectMenu ariaLabel={tr('工位')} compact disabled={active} isDark={dark} value={stationId} onChange={setStation}
        options={[{value:'',label:tr('请选择绑定当前设备的工位')},...stations.map(row=>({value:row.id,label:row.name}))]}/>
      {sources.map(key=><section key={key} className="space-y-2">
        <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={selected.includes(key)} onChange={e=>
          choose(e.target.checked?[...selected,key]:selected.filter(value=>value!==key))}/>{labels()[key]}</label>
        {selected.includes(key) && <>
          {key!=='screen' && <SelectMenu ariaLabel={labels()[key]} compact disabled={active} isDark={dark}
            value={inputs[key]||''} onChange={value=>setInputs({...inputs,[key]:value})}
            options={[{value:'',label:tr('默认视频输入')},...videos.filter(row=>row.deviceId).map((row,i)=>({value:row.deviceId,label:row.label || '#'+(i+1)}))]}/>}
          <CalibrationFields dark={dark} field={field} settings={settings[key]} isCamera={key==='camera'}
            update={(name,value)=>configure({...settings,[key]:{...settings[key],[name]:value}})}/>
        </>}
      </section>)}
      <label className="flex items-center gap-2"><input type="checkbox" checked={authorized} onChange={e=>authorize(e.target.checked)}/>
        {tr('允许本次所选视频输入及截图采样，留存遮罩后的异常帧')}</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={continuous} onChange={e=>record(e.target.checked)}/>
        {tr('额外允许连续留存脱敏画面（约每秒 1 帧，无音频）')}</label>
    </fieldset>
    <div className={active?'grid gap-2 sm:grid-cols-3':'hidden'}>
      {selected.map(key=>{
        const row=result?.results[key];
        return <div key={key} className="space-y-1">
          <p>{labels()[key]}</p>
          <canvas ref={node=>{canvases.current[key]=node;}} width={W} height={H} className="w-full rounded bg-black"/>
          {profile?.[key] && <p>{tr('参考亮度')} {Math.round(profile[key].brightness)}</p>}
          {row && <p>{statuses()[row.status]} · {tr('{0} 帧',{0:row.frames})} · {tr('耗时 (ms)')} {row.durationMs} · {tr('亮度')} {row.brightness??'—'} · {tr('置信度')} {Math.round(row.confidence*100)}%</p>}
        </div>;
      })}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {!active && <button type="button" className={button} onClick={start} disabled={!stationId || !selected.length || !authorized}>{tr('授权并预览')}</button>}
      {phase==='preview' && <button type="button" className={button} onClick={begin}>{tr('以当前正常画面校准并开始')}</button>}
      {active && <button type="button" className={button} onClick={()=>stop()}>{tr('停止画面采集')}</button>}
    </div>
    {active && result && <p role="status">{joint()[result.joint]}</p>}
    {message && <p role="alert" className="text-amber-500">{message}</p>}
  </details>;
}
