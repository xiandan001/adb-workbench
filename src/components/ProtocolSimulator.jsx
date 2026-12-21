import { useEffect, useRef, useState } from 'react';
import { Download, FlaskConical, RotateCcw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import SelectMenu from './SelectMenu.jsx';

const modes = () => ({
  normal:tr('正常'), delay:tr('延迟'), 'ack-only':tr('仅 ACK'), silent:tr('无回应'), wrong:tr('错误值'),
  split:tr('分段'), disconnect:tr('断连'), late:tr('迟到'), merged:tr('粘包'), duplicate:tr('重复'), reordered:tr('乱序'),
});
const configKey = medium => 'protocol-simulator.v1.' + medium;
function initial(medium) {
  const defaults = { model:'Demo', seed:42, fault:'normal', delay:250, commandId:'lango-043' };
  try {
    const value = JSON.parse(localStorage.getItem(configKey(medium)));
    if (value?.version === 1 && typeof value.model === 'string' && Number.isInteger(value.seed) &&
      Object.hasOwn(modes(),value.fault) && Number.isInteger(value.delay) && typeof value.commandId === 'string') return value;
  } catch { /* Saved configuration is optional. Never reopen a listener. */ }
  return defaults;
}

function exportReport(report) {
  const link = document.createElement('a');
  link.download = 'simulation-' + report.medium + '-' + report.seed + '.json';
  link.href = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)], {type:'application/json'}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),1000);
}

export default function ProtocolSimulator({ medium, theme }) {
  const locale = useLocale();
  const [boot] = useState(() => initial(medium));
  const [config,setConfig] = useState(boot), [params,setParams] = useState({});
  const [session,setSession] = useState(null), [commands,setCommands] = useState([]);
  const [busy,setBusy] = useState(true), [notice,setNotice] = useState(''), [preview,setPreview] = useState(null);
  const invoke = useRef(null);
  useEffect(() => {
    const api = window.electronAPI, owner = crypto.randomUUID();
    const request = (action, data) => api.protocolSimulation({ ...data, medium, owner, action });
    let active = true, revision = 0, pending = false;
    const send = async (action, data = {}) => {
      if (pending && action !== 'read') return;
      const ticket = ++revision;
      if (action !== 'read') { pending=true; setBusy(true); setNotice(''); }
      try {
        const next = await request(action,data);
        if (!active || (action === 'read' && ticket !== revision)) return;
        if (!next?.ok) {
          if (action === 'start') { setSession(null); setCommands([]); }
          setNotice(next?.code === 'SIM_NO_SAMPLE' ? tr('没有可转换的已识别实机记录。')
            : tr('模拟操作未完成，请检查配置或重置模拟实例。'));
          return;
        }
        if (next.commands) setCommands(next.commands);
        if (next.report) setSession(next);
        if (action === 'preview') setPreview(next);
        if (action === 'confirm') {
          setConfig(previous => ({...previous, commandId:next.scenario.commandId, fault:next.scenario.fault}));
          setParams({}); setPreview(null); setNotice(tr('场景已载入，未发送指令。'));
        }
        if (action === 'start') setPreview(null);
      } catch { if (active) setNotice(tr('模拟操作未完成，请检查配置或重置模拟实例。')); }
      finally { if (active && action !== 'read') { pending=false; setBusy(false); } }
    };
    invoke.current = send;
    void send('start', { model:boot.model,seed:boot.seed });
    const refresh = () => { if (!document.hidden && !pending) void send('read'); };
    const off = api.onProtocolSimulationChanged?.(source => { if (source === medium) refresh(); });
    document.addEventListener('visibilitychange',refresh);
    return () => {
      active=false; invoke.current=null; off?.(); document.removeEventListener('visibilitychange',refresh);
      void request('stop').catch(() => {});
    };
  }, [medium,boot]);

  const report=session?.report, endpoint=session?.endpoint;
  const pendingConfig = !report || report.model !== config.model.trim() || report.seed !== Number(config.seed);
  const command=commands.find(row => row.commandId === config.commandId);
  const name = row => row?.labels?.[locale] || row?.name;
  const faults = modes();
  const menu = (ariaLabel,value,options,onChange,placeholder) => <SelectMenu ariaLabel={ariaLabel} value={value}
    options={options} onChange={onChange} placeholder={placeholder} disabled={busy || !!endpoint} isDark={isDarkTheme(theme)} className="mt-1 w-full" />;
  const field = 'wb-field mt-1 block w-full min-w-0';
  const button = 'wb-btn';
  const ready = !busy && !pendingConfig && report?.connected;
  const set = patch => setConfig({ ...config,...patch });
  const save = () => {
    try {
      localStorage.setItem(configKey(medium),JSON.stringify({ version:1,model:report.model,seed:report.seed,
        commandId:config.commandId, fault:config.fault,delay:Number(config.delay) }));
      setNotice(tr('模拟配置已保存。'));
    } catch { setNotice(tr('保存失败')); }
  };
  const scenario = {fault:config.fault,delay:Number(config.delay)};
  return <div data-simulated="true" className="space-y-4 border-t border-current/10 p-4 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <FlaskConical size={17} className="text-emerald-500" />
      <h3 className="font-semibold">{tr('虚拟设备')} · {medium === 'rs232' ? 'RS232' : 'IP Control'}</h3>
      <p className={theme.textMuted}>{tr('仅模拟，不发送到实机，不计入实机验收。')}</p>
    </div>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3">
      <label>{tr('模拟型号')}<input className={field} disabled={busy || !!endpoint} maxLength={40} value={config.model} onChange={e=>set({model:e.target.value})} /></label>
      <label>{tr('种子')}<input className={field} disabled={busy || !!endpoint} type="number" min={0} max={4294967295} value={config.seed} onChange={e=>set({seed:e.target.value})} /></label>
      <div>{tr('应答场景')}{menu(tr('应答场景'),config.fault,Object.entries(faults).map(([value,label])=>({value,label})),fault=>set({fault}))}</div>
      {config.fault==='delay' && <label>{tr('延迟（毫秒）')}<input type="number" min={0} max={30000} className={field} value={config.delay} disabled={busy || !!endpoint} onChange={e=>set({delay:e.target.value})} /></label>}
      <div className="flex flex-wrap items-end gap-2">
        <button type="button" disabled={busy || !!endpoint || !config.model.trim() || config.seed===''} className={button} onClick={()=>invoke.current('start',{model:config.model.trim(),seed:Number(config.seed)})}><RotateCcw size={14} />{tr('重置模拟')}</button>
        <button type="button" disabled={!ready || !command} className={button} onClick={save}>{tr('保存配置')}</button>
      </div>
    </div>
    {report && <section className="space-y-3 rounded-xl border border-current/15 p-3">
      <div className="flex flex-wrap items-center gap-3 text-xs" role="status">
        <strong>{report.model} · {report.connected ? tr('模拟中') : tr('已断开')}</strong>
        <span>{tr('电源')} {report.state.power===1 ? tr('开机') : report.state.power===0 ? tr('关机') : tr('休眠')}</span>
        <span>{tr('音量')} {report.state.volume}</span>
        <span>{tr('信号源')} {({9:'HDMI1',10:'HDMI2',17:'DP',19:'OPS',29:'Type-C'})[report.state.source]}</span>
        {pendingConfig && <span className="text-amber-500">{tr('重置模拟后应用新配置。')}</span>}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-[1_1_16rem]">{tr('模拟指令')}
          {menu(tr('模拟指令'),command?.commandId || '',commands.map(row=>({value:row.commandId,
            label:(row.protocol==='tcl'?'TCL':'XBHCMD')+' · '+name(row)+(row.custom?' · '+tr('自定义'):'')})),
          commandId=>{set({commandId});setParams({});},tr('请选择指令'))}
        </div>
        {command?.parameters.map(p=><div key={p.key} className="w-36">{p.labels?.[locale] || p.label}
          {p.options?.length ? menu(p.labels?.[locale] || p.label,params[p.key] ?? '',p.options.map(o=>({value:o.value,label:o.labels?.[locale] || o.label})),
            value=>setParams({...params,[p.key]:value})) :
            <input type="number" aria-label={p.labels?.[locale] || p.label} className={field} min={p.min} max={p.max} placeholder={p.min+'–'+p.max} disabled={busy || !!endpoint} value={params[p.key] ?? ''} onChange={e=>setParams({...params,[p.key]:e.target.value})}/>}
        </div>)}
        <button type="button" disabled={!ready || !!endpoint || !command || command.parameters.some(p=>params[p.key]==null || params[p.key]==='')}
          className="wb-btn wb-primary"
          onClick={()=>invoke.current('run',{commandId:command.commandId,params,...scenario})}>{tr('执行模拟')}</button>
      </div>
      <div className="wb-actions text-xs">
        {endpoint ? <><code>{tr('TCP · {0}:{1}',{0:endpoint.address,1:endpoint.port})}</code>
          <button type="button" className={button} disabled={busy} onClick={()=>invoke.current('unlisten')}>{tr('关闭测试端点')}</button></>
          : <button type="button" className={button} disabled={!ready} onClick={()=>invoke.current('listen',{confirm:true,...scenario})}>{tr('开启本机 TCP 模拟端点')}</button>}
        <button type="button" className={button} disabled={!ready || !!endpoint} onClick={()=>invoke.current('preview',{consent:true})}>{tr('授权读取最近一条实机事务并预览脱敏场景')}</button>
        <button type="button" className={button} disabled={!report.turn} onClick={()=>exportReport(report)}><Download size={14}/>{tr('导出模拟报告')}</button>
      </div>
      {preview && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-emerald-500/10 p-3">
        <span>{preview.scenario.commandId} · {faults[preview.scenario.fault]} · {tr('只保留指令编号与故障类型，不复制实机参数。')}</span>
        <button type="button" className={button} disabled={busy} onClick={()=>invoke.current('confirm',{token:preview.token})}>{tr('载入场景')}</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setPreview(null)}>{tr('取消')}</button>
      </div>}
    </section>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {report && <section className="space-y-2">
      <h4 className="font-semibold">{tr('模拟轨迹')} · {report.rows.length}/{report.turn}</h4>
      <div className="max-h-[48vh] divide-y divide-current/10 overflow-auto">
        {report.rows.slice().reverse().map(row=><details key={row.turn} className="py-2">
          <summary className="cursor-pointer break-words">
            {tr('模拟')} #{row.turn} · {name(commands.find(c=>c.commandId===row.commandId))} · {faults[row.fault]} · <strong className={row.status==='pass'?'text-emerald-500':'text-amber-500'}>{row.status.toUpperCase()}</strong> · {row.elapsedMs} ms
          </summary>
          <div className="mt-2 select-text space-y-1 break-all font-mono text-xs">
            <p>{tr('TX · {0}',{0:row.tx})}</p><p>{tr('ACK · {0}',{0:row.ack || '—'})}</p><p>{tr('RX · {0}',{0:row.rx || '—'})}</p>
            <p>{tr('匹配规则')} · {row.commandId} · {row.rule ? JSON.stringify(row.rule) : '—'}</p>
            {row.trace.map((part,i)=><p key={i}>{tr('+{0} ms · {1}',{0:part.at,1:part.hex})}</p>)}
          </div>
        </details>)}
      </div>
    </section>}
  </div>;
}
