import { useState, useEffect } from 'react';
import { confirmAppMessage } from '../shared/appMessageDialog.js';
import { isDarkTheme } from '../shared/theme.js';
import SelectMenu from './SelectMenu.jsx';
import { SerialDriverLabel } from './SerialDriverCheck.jsx';
import { Activity, Loader2, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { serialTransactionStatus, serialTransactionValue, serialTxGuidance } from '../shared/serialTransactions.js';

export function SerialSelfCheckButton({ disabled, running, onCheck, theme, config, ports=[], path, sessionId, busy, rxBytes=0 }) {
  useLocale();
  const [profiles,setProfiles]=useState([]);
  const [driver,setDriver]=useState('');
  const [choice,setChoice]=useState('unknown');
  useEffect(()=>{
    let active=true;
    window.electronAPI?.serialDriverStatus?.().then(value=>{
      if(active) setDriver(value?.success ? value.state : 'unknown');
    }).catch(()=>{if(active)setDriver('unknown');});
    window.electronAPI?.testStationsList?.().then(value=>{
      if(active && value.ok) setProfiles(value.items.filter(item=>item.serial && item.template));
    }).catch(()=>{});
    return ()=>{active=false;};
  },[path]);
  const station=profiles.find(s=>s.id===choice);
  const selectedPort=ports.find(p=>p.path===path);
  const protocol=station?.template.protocol || (['tcl','xbh','loopback'].includes(choice) ? choice : 'unknown');
  const details=protocol==='xbh' ? 'XBHCMD / lango-005 · '+tr('获取电源状态') :
    protocol==='tcl' ? 'TCL / tcl-015 · '+tr('读取软件版本') :
    protocol==='loopback'?tr('本机回环测试'):tr('仅监听，不发送');
  const mismatch=station && (station.serial.path!==path || Object.keys(config).some(k=>config[k]!==station.serial.config[k]));
  const options=[{value:'unknown',label:tr('仅监听，不发送')},...profiles.map(s=>({value:s.id,label:s.name+' / '+s.serial.path})),
    {value:'xbh',label:'XBHCMD'},{value:'tcl',label:'TCL'},{value:'loopback',label:tr('本机回环测试')}];
  async function check(){
    if (protocol==='loopback' && !await confirmAppMessage({title:tr('本机回环测试'),
      message:tr('请断开被测设备并接入回环头。将发送一次本机测试数据。'),confirmLabel:tr('已断开，开始回环')}))return;
    if (station && !await confirmAppMessage({title:station.name,message:path+' · '+details,confirmLabel:tr('确认')})) return;
    onCheck({protocol,...(station && {stationId:station.id,revision:station.revision,confirmation:sessionId}),...(protocol==='loopback'&&{detached:true})});
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
    <SelectMenu ariaLabel={tr('自检方式')} value={choice} onChange={setChoice} disabled={disabled} options={options} compact isDark={isDarkTheme(theme)}/>
    <span className={`min-w-0 break-words ${theme.textMuted}`}>{path} · {selectedPort?.friendlyName || selectedPort?.manufacturer || tr('已连接')} · {config.baudRate} / {config.dataBits} / {config.stopBits} / {config.parity} / {config.flowControl} · {'RX'} {rxBytes} B</span>
    {driver && <span className={theme.textMuted}><SerialDriverLabel state={driver} /></span>}
    {ports.length>1 && <details><summary className="cursor-pointer">{tr('发现 {0} 个串口',{0:ports.length})}</summary>
      {ports.map(p=><p key={p.path}>{[p.path,p.friendlyName,p.manufacturer,p.serialNumber,p.pnpId].filter(Boolean).join(' · ')}</p>)}
    </details>}
    <span>{details}</span>
    {(busy || mismatch) && <span role="status" className="text-amber-500">{busy ? tr('测试任务占用串口') : tr('串口参数与工位不一致')}</span>}
    <button type="button" disabled={disabled||running||mismatch} onClick={check}
      className="wb-btn wb-compact">
      {running ? <Loader2 size={13} className="animate-spin" /> : <Activity size={13} />}
      {running ? tr('正在自检…') : tr('一键串口自检')}
    </button>
  </div>;
}

export default function SerialSelfCheck({ running, evidence, path, theme, onClose }) {
  useLocale();
  const item = evidence?.transaction;
  if (!running && !item && !evidence?.mode) return null;
  const guidance = item && serialTxGuidance(item);
  const verdict = item?.replyCheck?.status;
  const receives = item && Number.isSafeInteger(item.observedRxBytes) ? `${item.observedRxBytes} B` : '—';
  const finalResult = item ? ['pass', 'fail'].includes(verdict) ? verdict.toUpperCase() : serialTransactionStatus(item, true) : '—';
  return <section aria-label={tr('串口自检结果')} className={`space-y-2 rounded-xl border p-3 text-xs ${theme.input}`}>
    <div className="flex items-start justify-between gap-2">
      <p className="font-semibold">{tr('串口自检结果')} · {path} {evidence?.commandId} {evidence?.title}</p>
      {!running && <button type="button" onClick={onClose} aria-label={tr('关闭')} className="wb-icon-btn wb-compact wb-ghost"><X size={13} aria-hidden="true" /></button>}
    </div>
    <div role="status" aria-live="polite">
      {running ? <p className={theme.textMuted}>{tr('正在自检…')}</p> : !item ? <>
        {evidence.mode==='loopback' ? <p>{tr('本机回环测试')} · {evidence.matched?'PASS':'FAIL'} · {'TX'} #{evidence.tx.id} {evidence.tx.hex} · {'RX'} {evidence.rxBytes} B · {tr('仅验证本机到适配器的收发。')}</p>
          : <p>{tr('仅监听，不发送')} · {'TX'} 0 B · {'RX'} {evidence.rxBytes} B</p>}
      </> : <>
        <dl className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
          {[[tr('串口'), path], ['TX', item.writeState === 'written' ? tr('已写入') : tr('写入失败')],
            ['RX', receives], [tr('回包校验'), finalResult]].map(([label, value]) => <div key={label} className="min-w-0 rounded-md border border-current/15 px-2 py-1.5">
              <dt className={theme.textMuted}>{label}</dt><dd className="break-words font-medium">{value}</dd>
            </div>)}
        </dl>
        <p className={`mt-2 leading-5 ${theme.textMuted}`}>{guidance?.label} · {verdict === 'pass' ? serialTransactionValue(item) : guidance?.hint}</p>
        <details><summary className="cursor-pointer">{tr('查看回包校验详情')} · #{item.id} · {'ACK'} {evidence.ack ? '✓' : '—'}</summary>
          {['tx','ack','completion','rx'].map(type=>evidence[type] && <p className="break-all font-mono" key={type}>{type.toUpperCase()} #{evidence[type].id} · {evidence[type].hex}</p>)}
        </details>
      </>}
    </div>
  </section>;
}
