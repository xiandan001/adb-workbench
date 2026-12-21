import ChoiceMenu from '../ChoiceMenu.jsx';
import { createElement, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, AppWindow, Archive, ChevronRight, Columns2, Fingerprint, History, ScreenShare, ScanEye, X } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { isDarkTheme } from '../../shared/theme.js';
import { connectionTarget } from '../../shared/deviceDiscovery.js';
import { isReadable, labelFor, stableKey, targetKey, requestReading, sessionSample, studioError } from '../../shared/deviceStudio.js';
import { listStudioData, readTimeline, recordLedger } from '../../shared/deviceLedger.js';
import { Overview, Timeline } from './Overview.jsx';
import { Compare, Templates } from './Compare.jsx';
import '../WorkbenchTabs.css';
import './studio.css';

const Wall = lazy(() => import('./DeviceWall.jsx'));
const Vision = lazy(() => import('./Vision.jsx'));
const Apk = lazy(() => import('./ApkAnalyzer.jsx'));
const Assets = lazy(() => import('./Assets.jsx'));

export default function Panel({ entry, devices, names, theme, activeId, onClose, onSelect, mirrorSettings }) {
  useLocale();
  const groups = [
    ['overview', Activity, tr('设备健康')], ['history', History, tr('设备履历')], ['compare', Columns2, tr('快照对比')],
    ['setup', Archive, tr('环境模板')], ['wall', ScreenShare, tr('投屏墙')], ['vision', ScanEye, tr('视觉检查')],
    ['apk', AppWindow, tr('APK 分析')], ['assets', Fingerprint, tr('资产标签')],
  ];
  const [section, setSection] = useState(groups.some(([id]) => id === entry.section) ? entry.section : 'overview');
  const [selected, setSelected] = useState(() => entry.deviceId || activeId || devices[0]?.id || '');
  const [record, setRecord] = useState(null);
  const [samples, setSamples] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [epoch, setEpoch] = useState(0);
  const [selectedAsset, setAsset] = useState('');
  const dialog = useRef(null), request = useRef(0), lock = useRef(false);
  const row = devices.find(item => item.id === selected);
  const connectedKey = stableKey(row), asset = selectedAsset || connectedKey;
  const token = row ? targetKey(row) : '';
  const live = row && !selectedAsset && isReadable(row);
  const title = row && !selectedAsset ? labelFor(row, names) : record?.profile?.model;
  const reload = () => setEpoch(old => old + 1);
  const pair = live && !asset ? samples[token] : null;
  const snapshot = samples[token]?.latest;
  const pin = () => {
    if (pair?.latest) setSamples(old=>({...old,[token]:sessionSample(pair,row,pair.latest,true)}));
  };
  const tone = isDarkTheme(theme);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let mounted = true;
    const ticket = ++request.current;
    Promise.all([listStudioData('profiles'), asset ? readTimeline(asset) : [], listStudioData('templates')])
      .then(([profiles, events, templates]) => {
        if (!mounted || ticket !== request.current) return;
        const sorted = profiles.sort((a,b) => b.lastSeen - a.lastSeen);
        setRecord({ asset, profile: sorted.find(item => item.asset === asset), events, profiles: sorted,
          templates: templates.sort((a,b) => b.at-a.at) });
      }).catch(() => { if (mounted) setError(tr('读取本地设备档案失败。')); });
    return () => { mounted = false; };
  }, [asset, epoch]);

  const history = record?.asset === asset ? record : null;
  const options = useMemo(() => devices.map(device => ({ value: device.id, text: labelFor(device,names) + ' · ' + device.id })), [devices, names]);
  const active = groups.find(([id]) => id === section);
  async function run(job) {
    if (lock.current) return;
    lock.current = true;
    setError(''); setBusy(true);
    try { return await job(); }
    catch (failure) { setError(failure.studioMessage || tr('设备操作未完成，请检查连接和本机存储。')); }
    finally { lock.current = false; setBusy(false); }
  }
  function select(id) {
    setSelected(id); setAsset(''); setError('');
    if (devices.some(device => device.id === id)) onSelect?.(id);
  }
  const capture = () => run(async () => {
    if (!live) return;
    const data = await requestReading(row, 'snapshot');
    if (!data.ok) return setError(studioError(data.code));
    setSamples(old => {
      const activeKeys = new Set(devices.filter(isReadable).map(targetKey));
      const next = Object.fromEntries(Object.entries(old).filter(([key])=>activeKeys.has(key)));
      next[token] = asset ? { latest:data } : sessionSample(old[token],row,data);
      return next;
    });
    if (asset) {
      await recordLedger(asset, 'snapshot', { data, note: data.info.build || row.model || '', at: data.at,
        patch: { ...(data.info.model && { model: data.info.model }), ...(data.info.build && { build: data.info.build }) } });
      reload();
    }
    return data;
  });
  const apply = async (rows, action) => {
    if (!rows.length || !rows.every(isReadable)) throw Object.assign(Error(),{ studioMessage: studioError('CHANGED') });
    const response = await window.electronAPI.studioApply({ targets: rows.map(connectionTarget), action });
    if (response.cancelled) return;
    if (!response.ok) throw Object.assign(Error(), { studioMessage: studioError(response.code) });
    for (const result of response.results) {
      const item = rows.find(value => value.id === result.id), key = stableKey(item);
      if (key && ['environment','install','push'].includes(action.type)) {
        await recordLedger(key, action.type, { note: result.ok ? tr('已执行') : tr('未验证') }).catch(() => setError(tr('无法写入设备履历，请检查本机剩余空间。')));
      }
      if (action.type === 'environment' && item) setSamples(old => {
        const token=targetKey(item);
        return {...old,[token]:old[token]?.baseline ? {...old[token],latest:null} : null};
      });
    }
    reload();
    return response;
  };
  const common = { row, live, devices, names, title, asset, history, snapshot, capture, pair, pin, apply, reload, run, busy, setSection, setError, onClose };
  const offlineArchive = ['history','assets'].includes(section);
  return createPortal(<dialog ref={dialog} aria-label={tr('设备工具')} data-dark={tone} className={'studio-dialog '+theme.card+' '+theme.text}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="studio-frame">
      <aside>
        <header><Fingerprint size={21}/><strong>{tr('设备工具')}</strong></header>
        <nav className="workbench-tabs" data-dark={tone} aria-label={tr('设备工具')}>{groups.map(([id, Icon, label]) => <button key={id} type="button" aria-pressed={id===section}
          disabled={busy} onClick={() => { if (!['history','assets'].includes(id)) setAsset(''); setSection(id); setError(''); }}>
          {createElement(Icon,{size:16,'aria-hidden':true})}{label}
        </button>)}</nav>
      </aside>
      <section className="studio-stage">
        <header className="studio-header">
          <h2>{active[2]}</h2>
          {!['wall','compare'].includes(section) && <ChoiceMenu compact={false} aria-label={tr('目标设备')} value={selectedAsset || selected} disabled={busy}
            onChange={e => {
              if (e.target.value.startsWith('asset:')) { setAsset(e.target.value); setError(''); }
              else select(e.target.value);
            }}>
            {!row&&!selectedAsset&&<option value={selected}>{tr('请选择在线设备')}</option>}
            {options.map(option => <option key={option.value} value={option.value}>{option.text}</option>)}
            {offlineArchive && record?.profiles.filter(item => !devices.some(device => stableKey(device)===item.asset))
              .map(item=><option key={item.asset} value={item.asset}>{tr('离线')} · {item.label || item.model} · {item.asset.slice(6,18)}</option>)}
          </ChoiceMenu>}
          <button type="button" disabled={busy} className="wb-btn wb-ghost wb-icon-btn" aria-label={tr('关闭')} onClick={onClose}><X size={18}/></button>
        </header>
        <main className="studio-content" key={section}>
          {error&&<div role="alert" className="ds-alert">{error}</div>}
          <Suspense fallback={<div role="status" className="ds-muted">{tr('加载中…')}</div>}>
            {section==='overview'&&<Overview {...common} key={token}/>}
            {section==='history'&&<Timeline {...common} key={asset}/>}
            {section==='compare'&&<Compare {...common} key={token}/>}
            {section==='setup'&&<Templates {...common} key={token}/>}
            {section==='wall'&&<Wall {...common} mirrorSettings={mirrorSettings}/>}
            {section==='vision'&&<Vision {...common} files={entry.files}/>}
            {section==='apk'&&<Apk {...common} files={entry.files} readOnly={entry.readOnly}/>}
            {section==='assets'&&<Assets {...common} key={asset}/>}
          </Suspense>
        </main>
        {busy&&<div className="ds-pending" role="status"><ChevronRight size={14}/>{tr('处理中…')}</div>}
      </section>
    </div>
  </dialog>,document.body);
}
