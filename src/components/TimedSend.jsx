import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Play, Square } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { confirmAppMessage } from '../shared/appMessageDialog.js';
import { formatHex } from '../shared/serialFormat.js';
import { createTimedSender, timedPlan } from '../shared/serialTimedSend.js';

export default function TimedSend({ active, connected, sessionKey, targetLabel, disabled, wireHex, getMessage, onSend, onRunningChange }) {
  useLocale();
  const id = useId();
  const [count, setCount] = useState('5'), [interval, setIntervalMs] = useState('1000'), [delay, setDelay] = useState('0');
  const [status, setStatus] = useState(null);
  const live = useRef(null);
  const plan = timedPlan(count, delay, interval);
  const target = active && connected && sessionKey && wireHex ? sessionKey : '';
  const running = ['review', 'waiting', 'writing'].includes(status?.phase);
  const preview = formatHex(wireHex.slice(0, 64)) + (wireHex.length > 64 ? ' …' : '');
  const sender = useRef(null);
  useLayoutEffect(() => {
    live.current = { target, disabled, onSend, confirm: () => confirmAppMessage({
      type:'warning', title:tr('定时发送'),
      message:tr('请核对目标和报文。写入无法撤回，请勿重复发送有风险的命令。'),
      detail:[targetLabel, tr('共 {0} 次 · 首次延迟 {1} ms · 每次写入后间隔 {2} ms',
        {0:plan.count,1:plan.delay,2:plan.interval}), wireHex.length / 2 + ' B · HEX', preview,
        wireHex.length > 64 && tr(' · 仅预览前 32 B')].filter(Boolean).join('\n'),
      confirmLabel:tr('开始发送'),
    }) };
  });
  useLayoutEffect(() => {
    const controller = createTimedSender({
      current: () => !document.hidden && live.current?.target,
      confirm: () => live.current.confirm(),
      write: message => !live.current.disabled && live.current.onSend(message, {repeating:true}),
      onUpdate(next) {
        if (!live.current) return;
        setStatus(next);
        onRunningChange(['review', 'waiting', 'writing'].includes(next.phase));
      },
    });
    sender.current = controller;
    const stopOnHide = () => { if (document.hidden) controller.stop(); };
    document.addEventListener('visibilitychange', stopOnHide);
    return () => {
      document.removeEventListener('visibilitychange', stopOnHide);
      controller.stop();
      sender.current = null;
    };
  }, [onRunningChange, target, wireHex]);

  const result = { waiting:tr('等待发送'), writing:tr('写入中…'), review:tr('请确认'),
    failed:tr('写入失败，已停止'), stopped:tr('已停止'), completed:tr('已完成'), cancelled:tr('已取消') };
  return <section className="serial-timer" aria-label={tr('定时发送')} id={id}>
    <div className="serial-timer-inputs">
      <label>{tr('发送次数')}<input type="number" min={1} max={99999} step={1} disabled={running} value={count}
        onChange={e=>setCount(e.target.value)} className="wb-field wb-compact"/></label>
      <label>{tr('间隔 (ms)')}<input type="number" min={100} max={86400000} step={1} disabled={running || Number(count)===1}
        value={interval} onChange={e=>setIntervalMs(e.target.value)} className="wb-field wb-compact"/></label>
      <label>{tr('首次延迟 (ms)')}<input type="number" min={0} max={86400000} step={1} disabled={running} value={delay}
        onChange={e=>setDelay(e.target.value)} className="wb-field wb-compact"/></label>
    </div>
    {!plan && <p role="alert">{tr('次数 1–99999，间隔至少 100 ms，首次延迟可为 0，最长 24 小时。')}</p>}
    {preview && <code title={tr('实际发送字节（HEX）')}>{preview}</code>}
    <p>{tr('次数填 1 可定时单发。切换会话、离开页面或断开连接即停止。')}</p>
    {status && <progress className="wb-meter" aria-label={tr('执行进度')} value={status.done} max={status.count}/>}
    <div className="wb-actions">
      <span role="status">{status ? result[status.phase] + ' · ' + status.done + ' / ' + status.count : targetLabel}</span>
      {running
        ? <button type="button" className="wb-btn wb-danger wb-compact" onClick={() => sender.current?.stop()}><Square/>{tr('停止发送')}</button>
        : <button type="button" className="wb-btn wb-primary wb-compact" disabled={!plan || !target || disabled}
            onClick={() => sender.current?.start(plan,getMessage())}><Play/>{tr('开始发送')}</button>}
    </div>
  </section>;
}
