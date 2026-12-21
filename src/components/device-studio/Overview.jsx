import ChoiceMenu from '../ChoiceMenu.jsx';
import { useEffect, useState } from 'react';
import { Archive, ArrowRight, CircleAlert, History, ScanLine } from 'lucide-react';
import { formatDateTime, tr, useLocale } from '../../shared/i18n.js';
import { keyLabels, describeHealth, requestReading, studioError, targetKey } from '../../shared/deviceStudio.js';
import { recordLedger } from '../../shared/deviceLedger.js';

const number = (n, unit) => Number.isFinite(n) ? n + unit : '—';

function Sparkline({ values }) {
  const known = values.flatMap((v, i) => Number.isFinite(v) ? [[i, v]] : []);
  if (known.length < 2) return null;
  const max = Math.max(100, ...known.map(([,v]) => v));
  const segments = known.map(([i,v], index) => (known[index-1]?.[0] === i-1 ? 'L' : 'M')
    + (i*100/(values.length-1)).toFixed(2) + ',' + Math.max(1, 23-v/max*22).toFixed(2)).join(' ');
  return <svg viewBox="0 0 100 24" className="mt-2 h-6 w-full ds-accent" aria-hidden="true" preserveAspectRatio="none">
    <path d={segments} stroke="currentColor" fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke"/>
  </svg>;
}

function Packages({ snapshot, row }) {
  const [term, setTerm] = useState('');
  const [detail, setDetail] = useState(null);
  const packages = snapshot.packages.filter(([id]) => id?.toLowerCase().includes(term.trim().toLowerCase()));
  const [selected, select] = useState('');
  const [pending, setPending] = useState(false);
  async function inspect(packageName) {
    select(packageName); setPending(true); setDetail(null);
    try {
      const result = await window.electronAPI.studioProbe({ binding: { id:row.id, generation:row.generation,
        transportId:row.transportId, serverSession:row.serverSession }, application: packageName });
      setDetail(result.ok ? result : { error: true });
    } catch { setDetail({error:true}); }
    finally { setPending(false); }
  }
  return <details className="ds-panel">
    <summary>{tr('应用与进程')} · {snapshot.packages.length}</summary>
    <div className="ds-row mt-3">
      <input className="wb-field" type="text" aria-label={tr('按包名筛选')} placeholder={tr('按包名筛选')} value={term} onChange={e=>setTerm(e.target.value)}/>
      <span className="ds-muted">{packages.length}</span>
    </div>
    {selected&&<div className="ds-card my-2 text-xs">
      <strong>{selected}</strong>
      {pending ? <p>{tr('读取中…')}</p> : detail?.error ? <p>{studioError()}</p> : detail&&<>
        <div className="ds-row mt-1"><span>{detail.version}</span><span>{'PID'} · {detail.pids?.join(', ')||'—'}</span><span>{detail.memoryKiB?number(Math.round(detail.memoryKiB/1024),' MiB'):'—'}</span></div>
        <div className="ds-muted mt-1">{tr('权限')} · {detail.permissions?.join(' · ')||'—'}</div>
        {detail.foreground&&<code className="ds-accent">{detail.foreground}</code>}
      </>}
    </div>}
    <div className="ds-list max-h-48 overflow-auto mt-2">
      {packages.slice(0,150).map(([id,version])=><div key={id} className="ds-row ds-between text-xs">
        <button className="ds-link text-left" disabled={pending} onClick={()=>inspect(id)}>{id}</button><span>{version||'—'}</span>
      </div>)}
      {packages.length>150&&<p className="ds-muted">{tr('仅展示前 150 项，请输入包名缩小范围。')}</p>}
    </div>
  </details>;
}

export function Overview({ live, title, row, asset, busy, capture, snapshot, pair, pin, history, setSection }) {
  useLocale();
  const [values, setValues] = useState([]);
  const [failed, setFailed] = useState(false);
  const key=row?targetKey(row):'', transport=row?.transport;
  useEffect(()=>{
    if (!live) return;
    let current = true, timer;
    const visible = () => current && !document.hidden;
    async function sample() {
      if (!current) return;
      if (visible()) {
        const reading = await requestReading({...JSON.parse(key),transport,status:'device'}, 'metrics', visible);
        if (!current) return;
        if (!reading.cancelled) setFailed(!reading.ok);
        if (reading.ok) setValues(list => [...list.slice(-23), reading]);
      }
      timer = setTimeout(sample, 12000);
    }
    void sample();
    return ()=>{current=false;clearTimeout(timer);};
  },[live, key, transport]);
  const last = values.at(-1);
  const diagnostics = snapshot && (!last || last.at < snapshot.at) ? snapshot : last && { ...snapshot, ...last };
  const metrics = diagnostics?.metrics || {};
  const disconnects = history?.events.filter(e => e.type==='disconnect'&&diagnostics&&diagnostics.at-e.at<3600000).length;
  const warnings = describeHealth(diagnostics ? [...values.slice(0,-1),diagnostics] : [], disconnects);
  const labels=keyLabels();
  if (!live) return <p className="ds-muted">{tr('请选择在线设备')}</p>;
  return <div className="ds-stack">
    <div className="ds-row ds-between">
      <div><h3>{title}</h3><span className="ds-muted">{row.displayId||row.id} · {row.proof?.version||row.systemVersion||'—'}</span></div>
      <div className="ds-row">
        {asset&&<button className="wb-btn" disabled={busy} onClick={()=>setSection('history')}><History size={15}/>{tr('设备履历')}</button>}
        <button className="wb-btn wb-primary" disabled={busy} onClick={capture}><ScanLine size={15}/>{asset?tr('保存快照'):tr('采集快照')}</button>
      </div>
    </div>
    <div className="ds-metrics">{['cpu','memory','storage','temperature','thermal'].filter(id=>!['thermal','temperature'].includes(id)||metrics[id]!=null).map(id=><div className="ds-card" key={id}>
      <div className="ds-muted">{labels[id]}{id==='thermal'&&metrics.zone?' · '+metrics.zone:''}</div>
      <strong>{number(metrics[id],id==='temperature'||id==='thermal'?'°C':'%')}</strong>
      <Sparkline values={values.map(s=>s.metrics[id])}/>
    </div>)}</div>
    <div className="ds-row ds-between ds-muted">
      <span>{failed?tr('刷新失败，仍显示上次采样。'):diagnostics?formatDateTime(diagnostics.at):tr('读取中…')}</span>
      <span>{tr('仅本页可见时每 12 秒采样一次，— 表示未验证。')}</span>
    </div>
    {!!warnings.length&&<div className="ds-alert space-y-1">{warnings.map(item=><p className="ds-row" key={item}><CircleAlert size={15}/>{item}</p>)}</div>}
    {!asset&&<div className="ds-row ds-between">
      <p className="ds-muted">{pair?.baseline?tr('基准快照')+' · '+formatDateTime(pair.baseline.at)+' · '+tr('仅本次连接，不存档'):tr('无法唯一识别设备。本次快照仅用于当前会话，不写入长期履历。')}</p>
      {pair?.baseline&&snapshot&&pair.baseline!==snapshot&&<button className="ds-link" disabled={busy} onClick={pin}>{tr('将最新快照设为基准')}</button>}
    </div>}
    <section className="ds-panel">
      <div className="ds-row ds-between"><h4>{tr('设备概况')}</h4>
        <div className="ds-row">
          <button className="ds-link" disabled={busy} onClick={()=>setSection('compare')}>{tr('快照对比')}<ArrowRight size={13}/></button>
          {row.transport==='adb'&&<button className="ds-link" disabled={busy} onClick={()=>setSection('setup')}><Archive size={13}/>{tr('环境模板')}</button>}
        </div>
      </div>
      <dl className="ds-kv mt-3">
        <dt>{tr('运行时间')}</dt><dd>{Number.isFinite(metrics.uptime)?tr('{0} 小时',{0:(metrics.uptime/3600).toFixed(1)}):'—'}</dd>
        <dt>{tr('内存总量 (MiB)')}</dt><dd>{metrics.ramMiB||'—'}</dd>
        {snapshot&&<>
          <dt>{tr('快照时间')}</dt><dd>{formatDateTime(snapshot.at)}</dd>
          <dt>{tr('无线信号')}</dt><dd>{number(snapshot.wifiDbm,' dBm')}</dd>
          <dt>{tr('近期事件')}</dt><dd>{snapshot.incidents?tr('崩溃 {0} 次，ANR {1} 次',{0:snapshot.incidents.crash,1:snapshot.incidents.anr}):'—'}</dd>
          {Object.entries(snapshot.info).flatMap(([key, value])=>value?[<dt key={key}>{labels[key]||key}</dt>,<dd key={key+'-v'}>{value}</dd>]:[])}
        </>}
      </dl>
      {!snapshot&&<p className="ds-muted mt-3">{tr('快照读取系统参数、应用版本与故障计数，不保存日志原文。')}</p>}
    </section>
    {snapshot?.packages?.length>0&&<Packages snapshot={snapshot} row={row}/>}
  </div>;
}

const eventNames=()=>({ snapshot:tr('设备快照'), connect:tr('连接设备'), disconnect:tr('连接断开'),
  channels:tr('设备通道已变更'), build:tr('固件版本变更'), install:tr('安装 APK'), push:tr('分发测试文件'),
  environment:tr('应用设备模板'), asset:tr('更新资产资料'), borrow:tr('设备借出'), return:tr('设备归还'),
  repair:tr('维修记录'), issue:tr('问题记录'), test:tr('测试记录'), flash:tr('固件刷机') });

export function Timeline({ asset, history, run, busy, reload, setSection }) {
  useLocale();
  const [type,setType] = useState('repair'),[note,setNote] = useState('');
  const labels = eventNames();
  const profile = history?.profile;
  if (!asset) return <p className="ds-muted">{tr('请选择可唯一识别的设备或已有资产。')}</p>;
  const save = () => run(async()=>{
    if (!note.trim()) return;
    await recordLedger(asset, type, {note:note.trim()}); setNote(''); reload();
  });
  return <div className="ds-stack">
    <div className="ds-row ds-between"><div><h3>{profile?.label||profile?.model}</h3><span className="ds-muted">{asset.slice(6,18).toUpperCase()}</span></div>
      <button disabled={busy} className="wb-btn" onClick={()=>setSection('assets')}>{tr('资产标签')}</button></div>
    {profile&&<div className="ds-grid">
      <div className="ds-card"><div className="ds-muted">{tr('首次连接')}</div>{formatDateTime(profile.firstSeen)}</div>
      <div className="ds-card"><div className="ds-muted">{tr('累计观测在线时间')}</div>{tr('{0} 小时',{0:((profile.sessionMs+Math.max(0,profile.lastSeen-(profile.since||profile.lastSeen)))/3600000).toFixed(2)})}</div>
    </div>}
    <div className="ds-row">
      <ChoiceMenu compact={false} value={type} aria-label={tr('记录类型')} onChange={e=>setType(e.target.value)}>
        {['repair','issue','test','flash'].map(key=><option key={key} value={key}>{labels[key]}</option>)}
      </ChoiceMenu>
      <input className="wb-field" type="text" maxLength={500} value={note} onChange={e=>setNote(e.target.value)} placeholder={tr('添加履历备注')} aria-label={tr('添加履历备注')}/>
      <button className="wb-btn wb-primary" disabled={busy||!note.trim()} onClick={save}>{tr('添加记录')}</button>
    </div>
    <div className="ds-list">
      {history?.events.map(event=><div className="ds-row" key={event.id}>
        <span className="ds-muted">{formatDateTime(event.at)}</span><strong>{labels[event.type]}</strong>
        <span>{event.note}</span>
      </div>)}
    </div>
  </div>;
}
