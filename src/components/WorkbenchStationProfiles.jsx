import { useEffect, useRef, useState } from 'react';
import { Cable, Loader2, Plus, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { confirmAppMessage, trapAppMessageFocus } from '../shared/appMessageDialog.js';
import { defaultSerialPreferences, readSerialPreferences } from '../shared/serialSettings.js';
import { ipControlError, validateModeEndpoint } from '../shared/ipControlModel.js';
import { isDarkTheme } from '../shared/theme.js';
import SelectMenu from './SelectMenu.jsx';
import StationTemplatePanel from './StationTemplatePanel.jsx';
import { draftGaps, exportDraft } from '../../electron/station-template.js';
import { boardLabel } from '../shared/stationBoard.js';

const ipModes = () => [{ value: 'tcp-client', label: tr('TCP Client') }, { value: 'tcp-server', label: tr('TCP Server') }, { value: 'udp', label: tr('UDP') }];
const emptyIp = { mode: '', host: '', port: '', localPort: '0' };
const initialSerial = () => {
  try { return readSerialPreferences().config; }
  catch { return defaultSerialPreferences().config; }
};

function editStation(item) {
  const policy=item?.template;
  return { id: item?.id, revision: item?.revision, name: item?.name || '', deviceId: item?.deviceId || '',
    board:item?.board,boardInput:'',captureId:item?.captureId || '',
    role:policy?.role || 'dut',protocol:policy?.protocol || 'unknown',ruleVersion:policy?.ruleVersion || 1,
    timeoutMs:policy?.timeoutMs || 5000,readback:policy?.readback || false,
    path: item?.serial?.path || '', config: item?.serial?.config || initialSerial(), ip: item?.ip || emptyIp, rebindSerial: false };
}

function stationPayload(draft) {
  const { name, deviceId, path, config, ip, id, revision, rebindSerial } = draft;
  const baudRate = Number(config.baudRate);
  if (!name.trim() || path && (!Number.isInteger(baudRate) || baudRate < 1 || baudRate > 4000000)) return null;
  if (ip.mode && validateModeEndpoint(ip.mode, ip)) return null;
  if (!deviceId && !path && !ip.mode) return null;
  if (draftGaps(draft).length) return null;
  let template;
  try {template=exportDraft(draft);} catch {return null;}
  return { ...(id ? { id, revision } : {}), name: name.trim(), deviceId,
    ...(draft.captureId?.trim() && { captureId:draft.captureId.trim() }),
    template,
    serial: path ? { path, config: { ...config, baudRate } } : null,
    ip: ip.mode ? { mode: ip.mode, host: ip.host.trim(), port: Number(ip.port), ...(ip.mode === 'udp' && { localPort: Number(ip.localPort || 0) }) } : null,
    ...(path && rebindSerial && { rebindSerial: true }) };
}

function SerialOptions({ config, set, select, field }) {
  return <div className="space-y-2">
    <label className="block space-y-1 text-xs">{tr('波特率')}<input value={config.baudRate} inputMode="numeric" className={field} onChange={event => set('baudRate', event.target.value)} /></label>
    <details className="space-y-2"><summary className="cursor-pointer text-xs">{tr('高级连接参数')}</summary>
      <div className="grid grid-cols-2 gap-2">
        {select(tr('数据位'), config.dataBits, value => set('dataBits', value), [5, 6, 7, 8].map(value => ({ value, label: String(value) })))}
        {select(tr('停止位'), config.stopBits, value => set('stopBits', value), [1, 1.5, 2].map(value => ({ value, label: String(value) })))}
        {select(tr('校验位'), config.parity, value => set('parity', value), [{ value: 'none', label: tr('无校验') }, { value: 'even', label: tr('偶校验') }, { value: 'odd', label: tr('奇校验') }, { value: 'mark', label: tr('标记校验') }, { value: 'space', label: tr('空格校验') }])}
        {select(tr('流控'), config.flowControl, value => set('flowControl', value), [{ value: 'none', label: tr('无流控') }, { value: 'rtscts', label: tr('硬件 RTS/CTS') }, { value: 'xonxoff', label: tr('软件 XON/XOFF') }])}
      </div>
    </details>
  </div>;
}

export default function WorkbenchStationProfiles({ theme, devices, onClose, triggerRef }) {
  useLocale();
  const dialog = useRef(null), alive = useRef(false), locked = useRef(false);
  const [data, setData] = useState({ items: [], ports: [] }), [draft, setDraft] = useState(() => editStation());
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const button = `inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs disabled:opacity-40 ${theme.button.secondary}`;
  const field = `w-full rounded-lg border px-3 py-2 text-sm ${theme.input}`;
  const change = (key, value) => setDraft(state => ({ ...state, [key]: value }));
  const changeIp = (key, value) => setDraft(state => ({ ...state, ip: { ...state.ip, [key]: value } }));
  async function action(request) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(''); setNotice('');
    try { await request(); }
    catch (failure) { if (alive.current) setError(failure.message || tr('测试工位操作失败，请重试。')); }
    finally { locked.current = false; if (alive.current) setBusy(false); }
  }
  function receive(result) {
    if (!result?.ok) throw new Error(result?.error || tr('测试工位操作失败，请重试。'));
    if (alive.current) setData(current => ({ ...current, ...result }));
  }
  async function load() {
    const [result, serial] = await Promise.all([window.electronAPI.testStationsList(), window.electronAPI.serialListPorts?.()]);
    receive(result);
    if (alive.current) setData(current => ({ ...current, ports: serial?.ports || [] }));
  }
  useEffect(() => {
    alive.current = true;
    const element = dialog.current, previous = triggerRef.current;
    element.showModal(); void action(load);
    return () => { alive.current = false; element.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
    // The owner of this dialog stays fixed while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const select = (label, value, onChange, options) => <div className="min-w-0 space-y-1 text-xs"><span>{label}</span><SelectMenu ariaLabel={label} value={value} onChange={onChange} options={options} className="w-full" isDark={isDarkTheme(theme)} disabled={busy} /></div>;
  const unassigned = { value: '', label: tr('未配置') };
  const targets = devices;
  const portPresent = data.ports.some(item => item.path === draft.path);
  const ipError = draft.ip.mode ? validateModeEndpoint(draft.ip.mode, draft.ip) : '';
  const payload = stationPayload(draft);
  const server = draft.ip.mode === 'tcp-server';
  const ipState = { listening: tr('正在监听，等待对端连接'), bound: tr('UDP 已绑定，未验证对端'), connected: tr('已连接') }[data.ipStatus?.state] || tr('未连接');
  const modes = ipModes();
  return <dialog ref={dialog} onKeyDown={trapAppMessageFocus} onCancel={event => { event.preventDefault(); if (!locked.current) onClose(); }}
    aria-label={tr('测试工位档案')} className={`fixed m-auto max-h-[90vh] w-[min(56rem,calc(100vw-2rem))] rounded-2xl border p-0 shadow-2xl backdrop:bg-black/50 ${theme.card} ${theme.text}`}>
    <header className="flex items-start justify-between gap-3 border-b border-current/10 p-4"><div><h3 className="flex items-center gap-2 font-semibold"><Cable size={17} className="text-emerald-500" />{tr('测试工位档案')}</h3><p className={`mt-1 text-xs leading-5 ${theme.textMuted}`}>{tr('只保存目标和参数，不连接设备或执行命令。')}</p></div><button type="button" autoFocus disabled={busy} onClick={onClose} aria-label={tr('关闭')} className="rounded-lg p-2 hover:bg-slate-500/10"><X size={18} /></button></header>
    <div className="grid max-h-[72vh] gap-4 overflow-auto p-4 md:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
      <section className="min-w-0 space-y-2"><div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => { setDraft(editStation()); setNotice(''); }} className={button}><Plus size={14} />{tr('新建工位')}</button><button type="button" aria-label={tr('刷新')} disabled={busy} onClick={() => action(load)} className={button}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /></button></div>
        {!data.items.length && !busy && <p className={`rounded-lg border border-dashed p-3 text-xs ${theme.textMuted}`}>{tr('尚未保存工位。')}</p>}
        {data.items.map(item => <button key={item.id} type="button" disabled={busy} aria-pressed={draft.id === item.id} onClick={() => { setDraft(editStation(item)); setNotice(''); }} className={`block w-full rounded-xl border p-3 text-left ${theme.input} ${draft.id === item.id ? 'ring-1 ring-emerald-500' : ''}`}><span className="block break-words text-sm font-medium">{item.name}</span><span className={`mt-1 block break-all text-xs ${theme.textMuted}`}>{[item.deviceId, item.serial?.path, modes.find(option => option.value === item.ip?.mode)?.label].filter(Boolean).join(' · ')}</span></button>)}
      </section>
      <form className="min-w-0 space-y-3" onSubmit={event => { event.preventDefault(); if (payload) void action(async () => {
        if (draft.imported && data.items.some(item=>item.name===payload.name)) throw new Error(tr('请为导入的工位选择新名称。'));
        const board=draft.boardInput.trim() ? await boardLabel(draft.boardInput) : draft.board;
        if (draft.boardInput.trim() && !board) throw Error(tr('板号需为 6–80 位字母、数字、点、短横线或下划线，不能使用通用编号或端口。'));
        const result = await window.electronAPI.testStationsSave(board ? {...payload,board} : payload); receive(result);
        const saved = result.items.find(item => item.id === draft.id || !draft.id && item.name === payload.name);
        if (alive.current && saved) { setDraft(editStation(saved)); setNotice(tr('工位已保存。')); }
      }); }}>
        <fieldset disabled={busy} className="space-y-3"><label className="block space-y-1 text-xs">{tr('工位名称')}<input required value={draft.name} maxLength={80} onChange={event => change('name', event.target.value)} className={field} /></label>
          <label className="block space-y-1 text-xs">{tr('采集硬件标识（选填，共用同一设备请填相同标识）')}
            <input value={draft.captureId} maxLength={64} onChange={event=>change('captureId',event.target.value)} className={field} />
          </label>
          {select(tr('目标设备'), draft.deviceId, value => change('deviceId', value), [unassigned, ...(draft.deviceId && !targets.some(item => item.id === draft.deviceId) ? [{ value: draft.deviceId, label: `${draft.deviceId} · ${tr('离线')}` }] : []), ...targets.map(item => ({ value: item.id, label: `${item.model || item.id} · ${item.id}` }))])}
          <section className="space-y-2 rounded-xl border border-current/15 p-3">{select(tr('串口'), draft.path, value => setDraft(state => ({ ...state, path: value, rebindSerial: false })), [unassigned, ...(draft.path && !portPresent ? [{ value: draft.path, label: tr('{0} · 当前未发现', { 0: draft.path }) }] : []), ...data.ports.map(item => ({ value: item.path, label: [item.path, item.friendlyName || item.manufacturer].filter(Boolean).join(' · ') }))])}
            {draft.path && <SerialOptions config={draft.config} field={field} select={select} set={(key, value) => setDraft(state => ({ ...state, config: { ...state.config, [key]: value } }))} />}
            {draft.id && portPresent && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={draft.rebindSerial} onChange={event => change('rebindSerial', event.target.checked)} />{tr('重新确认此串口绑定')}</label>}
          </section>
          <section className="space-y-2 rounded-xl border border-current/15 p-3">{select(tr('网络模式'), draft.ip.mode, value => changeIp('mode', value), [unassigned, ...modes])}
            {draft.ip.mode && <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem]">
              <label className="space-y-1 text-xs">{server ? tr('本地监听地址') : tr('远端 IP')}<input value={draft.ip.host} maxLength={64} spellCheck={false} onChange={event => changeIp('host', event.target.value)} className={field} /></label>
              <label className="space-y-1 text-xs">{server ? tr('监听端口') : tr('远端端口')}<input inputMode="numeric" value={draft.ip.port} onChange={event => changeIp('port', event.target.value)} className={field} /></label>
              {draft.ip.mode === 'udp' && <label className="space-y-1 text-xs">{tr('本地端口')}<input inputMode="numeric" value={draft.ip.localPort} onChange={event => changeIp('localPort', event.target.value)} className={field} /></label>}
            </div>}
            {draft.ip.host && draft.ip.port && ipError && <p className="text-xs text-amber-600 dark:text-amber-300">{ipControlError(ipError)}</p>}
            <p className={`break-all text-xs ${theme.textMuted}`}>{[tr('IP Control'), ipState, data.ipStatus?.endpoint, data.ipStatus?.peer].filter(Boolean).join(' · ')}</p>
          </section>
          <section className="space-y-2 rounded-xl border border-current/15 p-3">
            <label className="block space-y-1 text-xs">{tr('本机板号绑定（可选）')}
              <input type="password" autoComplete="new-password" maxLength={80} value={draft.boardInput} className={field}
                onChange={event=>change('boardInput',event.target.value)}
                placeholder={draft.board ? '••••'+draft.board.suffix : tr('输入实物板号')} />
            </label>
            <p className={`text-xs ${theme.textMuted}`}>{tr('板号仅在本机核对，不随模板导出。每次运行前核对一次，用于纯协议对比。')}</p>
            {draft.board && <button type="button" className={button}
              onClick={()=>setDraft(state=>({...state,board:null,boardInput:''}))}>{tr('解除本机板号绑定')}</button>}
          </section>
          <StationTemplatePanel key={draft.id || 'new'} {...{draft,select,field,button,change}}
            apply={template=>{setDraft({...editStation(), ...template, imported:template, config:template.serial || initialSerial(),
              ip:{...emptyIp,mode:template.ipMode}}); setError('');setNotice('');}}/>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2"><button type="submit" disabled={busy || !payload} className={`inline-flex min-h-9 items-center gap-2 rounded-lg px-3 text-sm disabled:opacity-40 ${theme.button.primary}`}><Save size={15} />{tr('保存工位')}</button>
          {draft.id && <button type="button" disabled={busy} className={button} onClick={() => action(async () => {
            if (!await confirmAppMessage({ title: tr('删除工位'), message: tr('删除“{0}”？', { 0: draft.name }), confirmLabel: tr('删除') })) return;
            receive(await window.electronAPI.testStationsRemove(draft.id)); if (alive.current) setDraft(editStation());
          })}><Trash2 size={14} />{tr('删除工位')}</button>}
          {busy && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
        </div>
        {error && <p role="alert" className="break-words text-xs text-red-500">{error}</p>}{notice && <p role="status" className="text-xs text-emerald-500">{notice}</p>}
      </form>
    </div>
  </dialog>;
}
