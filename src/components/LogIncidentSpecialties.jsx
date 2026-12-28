import { useEffect, useRef, useState } from 'react';
import { Monitor, RefreshCw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import SelectMenu from './SelectMenu.jsx';
import { scanSpecialties } from '../shared/logIncidentSpecialties.js';

function playbook() {
  return {
    board:[tr('白板书写'),tr('比对触笔事件与绘制耗时。缺少笔迹或渲染记录时，补采白板 Perfetto。')],
    touch:[tr('触摸异常'),tr('检查输入分发与主线程阻塞。触摸到显示的延迟需同一时钟的输入与帧证据。')],
    display:[tr('显示异常'),tr('对照 SurfaceFlinger、缓冲队列和显示合成记录。缺少帧时间时补采图形追踪。')],
    hdmi:['HDMI',tr('核对热插拔顺序、EDID、HDCP 和信号锁定状态。缺少底层记录时补采内核日志。')],
    audio:[tr('音频'),tr('对照音频路由、焦点切换和缓冲欠载。补充 AudioFlinger 与音频策略状态。')],
    boot:[tr('系统启动'),tr('按启动阶段检查服务耗时。缺少启动初期日志时，补采启动追踪或串口日志。')],
    power:[tr('休眠唤醒'),tr('对照唤醒源、唤醒锁和显示状态。缺少挂起阶段时补采内核或串口日志。')],
    casting:[tr('无线投屏'),tr('区分设备连接、服务传输、编码与解码阶段。补充投屏工具和网络日志。')],
    usb:[tr('USB 外设'),tr('核对插拔、枚举、驱动绑定及授权。缺少端口记录时补采 USB 内核日志。')],
    system:[tr('系统稳定性'),tr('检查 Watchdog、ANR、内存与进程退出。崩溃需补充对应的线程或原生堆栈。')],
  };
}

// Analyse one bounded window per request, not on every live packet.
export default function LogIncidentSpecialties({entries,device,busy,isDark,onLocate,onAnalyze}) {
  useLocale();
  const [snapshot,setSnapshot]=useState(()=>({rows:entries}));
  const [result,setResult]=useState(null);
  const [choice,pick]=useState('');
  const latest=useRef(null);
  const model=device?.model || '';
  useEffect(()=>{
    if(!snapshot.rows.length)return;
    latest.current=snapshot;
    let active=true;
    void scanSpecialties(snapshot.rows,{model,current:()=>active && latest.current===snapshot})
      .then(report=>{ if(active && report)setResult({report,snapshot}); });
    return ()=>{active=false;};
  },[snapshot,model]);
  const report=result?.snapshot===snapshot?result.report:null;
  const selected=report && (report.groups.find(group=>group.key===choice)||report.groups[0]);
  const help=playbook();
  const waiting=snapshot.rows.length>0&&!report;
  const refresh=()=>{setSnapshot({rows:entries});setResult(null);pick('');};
  return <section className="li-panel wb-compact">
    <div className="li-split">
      <strong><Monitor size={14}/>{tr('大屏专项')}{report?.platform && ' · '+report.platform}</strong>
      <button type="button" className="wb-btn wb-ghost" disabled={!entries.length || waiting} onClick={refresh}>
        <RefreshCw size={13} className={waiting?'motion-safe:animate-spin':''}/>{waiting?tr('正在检查…'):tr('重新检查')}
      </button>
    </div>
    {report && <>
      <p className="li-muted">{tr('按打开时的 {0} 条未过滤日志检查，命中仅为线索。',{0:snapshot.rows.length})}</p>
      <SelectMenu compact isDark={isDark} ariaLabel={tr('大屏专项')} value={selected.key} onChange={pick} className="mt-2"
        options={report.groups.map(({key,count})=>({value:key,label:help[key][0]+' · '+count}))}/>
      <p className="mt-1.5">{help[selected.key][1]}</p>
      {report.platform==='RK' && <p className="li-muted">{tr('RK 建议核对 VOP、HDMI RX 与 MPP 日志。')}</p>}
      {report.platform==='MTK' && <p className="li-muted">{tr('MTK 建议核对显示合成、HDMI 与多媒体驱动日志。')}</p>}
      {selected.count>0 ? <>
        <div className="li-rows">
          {selected.rows.slice(0,3).map(row=><button type="button" key={row.id} onClick={()=>onLocate(row)}>{String(row.raw).slice(0,210)}</button>)}
        </div>
        <div className="wb-actions">
          <button type="button" className="wb-btn" onClick={()=>onLocate(selected.rows.at(-1))}>{tr('定位末次')}</button>
          <button type="button" className="wb-btn" disabled={busy} onClick={()=>onAnalyze(selected.rows)}>
            {tr('分析所选 {0} 条',{0:selected.rows.length})}</button>
        </div>
      </> : <p className="li-muted">{tr('本次未找到相关异常，不代表问题已排除。')}</p>}
    </>}
  </section>;
}
