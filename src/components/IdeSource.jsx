import { ArrowUpRight, FileCode2, FileText, Logs, Search, Sparkles } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

export default function IdeSource({text,edit,locations,snippet,locked,deviceId,apply,analyze,title}) {
  useLocale();
  return <section className="ide-content">
    <div className="ide-section-head">
      <h3>{tr('堆栈或报告片段')}</h3>
      <button disabled={locked||!deviceId} onClick={()=>apply('logs')} title={deviceId||tr('请先连接并授权一台 Android 设备。')}>
        <Logs/>{tr('读取设备日志')}
      </button>
    </div>
    {title&&<small className="ide-truncate">{title}</small>}
    <textarea className="wb-field" aria-label={tr('堆栈或报告片段')} value={text} rows={6} maxLength={262144} disabled={locked}
      placeholder={tr('粘贴错误堆栈，例如 MainActivity.kt:42')} onChange={e=>edit(e.target.value)}
      onKeyDown={e=>{if(e.ctrlKey&&e.key==='Enter'&&!e.nativeEvent.isComposing&&text.trim()&&!locked){e.preventDefault();apply('find');}}}/>
    {text.length===262144&&<small>{tr('当前为节选，仅处理输入框内显示的内容。')}</small>}
    <div className="ide-buttons">
      <button className="desk-primary" disabled={locked||!text.trim()} onClick={()=>apply('find')}><Search/>{tr('定位源码')}</button>
      <button disabled={locked||!text.trim()} onClick={analyze}><Sparkles/>{snippet?tr('结合源码分析'):tr('AI 分析')}</button>
      <button className="ide-link" disabled={locked||!text.trim()} onClick={()=>apply('note')}><FileText/>{tr('导出脱敏文本并打开')}</button>
    </div>
    {!locations&&<small>{tr('仅匹配项目内的文件名与行号。唯一匹配时直接打开，多项匹配时供你选择。')}</small>}
    {locations&&<div className="ide-matches">
      {locations.matches.map(row=><button key={row.token} className="ide-match" title={row.file}
        disabled={locked} aria-pressed={snippet?.token===row.token} onClick={()=>apply('open',row.token)}>
        <FileCode2/><span className="ide-truncate">{row.file}</span><code>{row.line}:{row.column}</code><ArrowUpRight/>
      </button>)}
      {!locations.matches.length&&<small>{tr('没有找到对应文件，请检查源码版本和项目路径。')}</small>}
      {locations.partial&&<small>{tr('结果较多，请选择更具体的项目子目录。')}</small>}
    </div>}
    {snippet&&<section className="ide-box">
      <pre className="ide-source-code">{snippet.text.split('\n').map((line,i)=>
        <span key={i} data-hit={snippet.start+i===snippet.line}>{line}{'\n'}</span>)}</pre>
    </section>}
  </section>;
}
