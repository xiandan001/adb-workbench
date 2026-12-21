import {useState} from 'react';
import {Play,Square,Braces} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {evidenceScope,traceQuestions} from '../shared/traceAssistantEvidence.js';

function Results({data,onFocus}){
  const [page,change]=useState(0);
  const {rows,columns,limited}=data;
  return <>
    <div className="tp-flex">
      <strong>{rows.length}{limited?'+':''} {tr('条记录')}</strong>
      {limited&&<small>{tr('当前显示前 1000 行，请缩小查询范围。')}</small>}
      <button disabled={!page} onClick={()=>change(page-1)}>{tr('上一页')}</button>
      <button disabled={(page+1)*50>=rows.length} onClick={()=>change(page+1)}>{tr('下一页')}</button>
    </div>
    <div className="tp-results"><table><thead><tr>{columns.map(name=><th key={name}>{name}</th>)}</tr></thead>
      <tbody>{rows.slice(page*50,page*50+50).map((row,index)=>{
        const startMs=row.startMs??(row.ts/1e6);
        const time=Number.isFinite(startMs);
        return <tr key={index} data-time={time} onClick={()=>time&&onFocus({...row,startMs,
          endMs:row.endMs??startMs+Math.max(.01,(row.dur||0)/1e6)})}>
          {columns.map(name=><td key={name}>{String(row[name]??'—')}</td>)}
        </tr>;
      })}</tbody>
    </table></div>
  </>;
}
export default function TraceSql({report,selection,onFocus}){
  useLocale();
  const [question,ask]=useState(''),[sql,edit]=useState('SELECT name, ts, dur FROM slice ORDER BY dur DESC LIMIT 50');
  const [results,display]=useState(null),[busy,pending]=useState(false),[error,fail]=useState('');
  async function run(text){
    if(busy)return;
    fail('');pending(true);display(null);
    try{
      const response=await window.electronAPI.perfTrace({action:'query',id:report.id,sql:text});
      if(response.ok)display(response.result);
      else if(response.code!=='cancelled')fail(response.detail||tr('请检查只读查询语句或缩小结果范围。'));
    }catch{fail(tr('读取失败'));}
    finally{pending(false);}
  }
  function translate(input){
    try{
      const scope=evidenceScope(report,selection,input);
      const [{sql:statement}]=traceQuestions(input,scope);
      ask(input);edit(statement);void run(statement);
    }catch{fail(tr('请核对时间范围。'));}
  }
  return <div className="tp-list">
    <div className="tp-flex">
      <input className="tp-search" type="search" placeholder={tr('例如：哪个线程等待 CPU 最久？')}
        value={question} onChange={e=>ask(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&question.trim())translate(question);}}/>
      <button disabled={busy||!question.trim()} onClick={()=>translate(question)}><Braces/>{tr('匹配模板并查询')}</button>
    </div>
    <div className="tp-flex">
      {[tr('主线程等待'),tr('掉帧'),tr('内存异常'),'Binder','CPU','GC'].map(text=>
        <button className="tp-chip" disabled={busy} key={text} onClick={()=>translate(text)}>{text}</button>)}
    </div>
    <textarea spellCheck={false} aria-label="SQL" value={sql} onChange={e=>edit(e.target.value)}/>
    <div className="tp-flex">
      {busy?<button onClick={()=>window.electronAPI.perfTrace({action:'cancelDeep',id:report.id})}><Square/>{tr('取消')}</button>:
        <button className="tp-primary" disabled={!sql.trim()} onClick={()=>run(sql)}><Play/>{tr('运行查询')}</button>}
      <small>{tr('仅允许只读 SELECT 查询。点击包含 ts 的结果可定位时间线。')}</small>
    </div>
    {error&&<p className="trace-caution">{error}</p>}
    {results&&<Results data={results} onFocus={onFocus}/>}
  </div>;
}
