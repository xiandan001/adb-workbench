import { createElement, useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Maximize, Minimize, Plus, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { channelApi } from '../shared/serialChannelApi.js';
import { confirmAppMessage } from '../shared/appMessageDialog.js';
import { readSerialWorkspace } from '../shared/serialWorkspace.js';

// Survive page switches but never restore or connect hardware on a new launch.
let sessions = [{ id:'', number:1 }];
let selected = '', sequence = 1;

function Channel({ item, active, Panel, report, ...props }) {
  const [api] = useState(() => channelApi(window.electronAPI, item.id));
  const summary = useCallback((name,status) => report(item.id,name,status), [item.id,report]);
  return <div hidden={!active}>
    {createElement(Panel, { ...props, api, active, channel:item.id ? item : null, onSummary:summary,
      worksetRequest:item.id ? null : props.worksetRequest, navigationRequest:item.id ? null : props.navigationRequest,
      onWorksetContext:item.id ? undefined : props.onWorksetContext })}
  </div>;
}

export default function SerialSessions({ Panel, ...props }) {
  useLocale();
  const [items, setItems] = useState(sessions);
  const [current, setCurrent] = useState(selected);
  const [closing, setClosing] = useState(null);
  const [focus, setFocus] = useState(false);
  const select = id => { selected=id; setCurrent(id); };
  const report = useCallback((id,name,status) => {
    const item = sessions.find(s => s.id===id);
    if (!item || item.name===name && item.status===status) return;
    item.name=name;
    item.status=status;
    setItems([...sessions]);
  }, []);
  useEffect(() => {
    if (props.navigationRequest || props.worksetRequest?.serial) select('');
  }, [props.navigationRequest, props.worksetRequest]);
  useEffect(() => {
    if (!focus) return;
    function exit(e) {
      if (e.key==='Escape' && !e.defaultPrevented && !document.querySelector('dialog[open], [role=listbox], .serial-find')) setFocus(false);
    }
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [focus]);
  function add(mode) {
    if (sessions.length >= 6) return;
    const id = crypto.randomUUID();
    const workspace = {...readSerialWorkspace(),mode,draft:'',selectedPath:'',terminalSelectedPath:'',commandsOpen:false,following:true};
    sessions = [...sessions,{id,number:++sequence,workspace}];
    setItems(sessions);
    select(id);
  }
  async function createFlow(source) {
    const id = current;
    try {
      const { trafficTaskDraft } = await import('../shared/trafficTaskDraft.js');
      const {steps, skipped, total, adjusted} = trafficTaskDraft(source);
      if (selected !== id) return;
      if (!steps.length) {
        props.showToast?.(tr('没有可转为任务的发送记录。请选择支持的协议命令，IP 仅支持只读查询。'));
        return;
      }
      if ((skipped || adjusted) && !await confirmAppMessage({
        title:tr('核对任务草稿'),
        message:tr('共 {0} 条发送记录，跳过 {1} 条不支持或超限的记录，调整 {2} 个等待间隔。仅生成草稿，不发送。',{0:total,1:skipped,2:adjusted}),
        confirmLabel:tr('载入草稿'),
      })) return;
      if (selected === id) props.onOpenTrafficDraft({steps, name:source.kind === 'ip' ? tr('IP Control 复测') : tr('RS232 复测')});
    } catch (error) { props.showToast?.(error.message); }
  }
  async function close(item) {
    if (!item.id || closing) return;
    if (!await confirmAppMessage({type:'warning',title:tr('关闭会话'),message:tr('将断开此会话的串口和网络连接，未保存的记录及草稿将丢失。'),confirmLabel:tr('关闭会话')})) return;
    flushSync(() => setClosing(item.id));
    try {
      const result = await channelApi(window.electronAPI,item.id).closeChannel();
      if (!result?.success) throw Error(result?.error || tr('关闭失败'));
      sessions = sessions.filter(s=>s.id!==item.id);
      if (selected===item.id) select('');
      setItems(sessions);
    } catch (error) { props.showToast?.(error.message); }
    finally { setClosing(null); }
  }
  const bar = mode => <div className="serial-session-tools">
    {items.length>1 && <div className="serial-sessions" role="group" aria-label={tr('连接会话')}>
      {items.map(item=><span key={item.id} className="serial-session" data-current={current===item.id}>
        <button type="button" disabled={!!closing} aria-pressed={current===item.id} title={item.name}
          onClick={()=>select(item.id)}><b>{item.number}</b>{item.name || tr('新会话')}</button>
        {item.id&&<button type="button" aria-label={tr('关闭会话')} disabled={!!closing} onClick={()=>close(item)}><X size={13}/></button>}
      </span>)}
    </div>}
    <button type="button" data-new-channel className="wb-btn wb-compact" disabled={items.length>=6 || !!closing}
      title={tr('最多同时打开 6 个会话')} onClick={()=>add(mode)}><Plus/>{tr('新会话')}</button>
    <button type="button" data-serial-focus aria-pressed={focus} className="wb-icon-btn wb-compact wb-ghost"
      title={focus ? tr('退出专注模式') : tr('专注模式')} aria-label={focus ? tr('退出专注模式') : tr('专注模式')}
      onClick={()=>setFocus(!focus)}>{focus ? <Minimize/> : <Maximize/>}</button>
  </div>;
  return <div className="serial-surface" data-focused={focus}>
    {items.map(item=>item.id!==closing && <Channel key={item.id} {...props} Panel={Panel} item={item}
      active={current===item.id} onCreateFlow={createFlow} report={report} sessionBar={bar}/>)}
  </div>;
}
