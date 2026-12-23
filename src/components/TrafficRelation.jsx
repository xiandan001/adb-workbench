import { ArrowUpRight } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

export default function TrafficRelation({ links, compact, onJump }) {
  useLocale();
  if (!links?.length) return null;
  return <span className={compact ? 'traffic-jump' : 'traffic-links'}>
    {(compact ? links.slice(0,1) : links).map(link=>{
      const name = tr('查看事务 {0} 的 {1} 原文', {0:link.transaction,1:link.direction});
      return <button key={link.transaction+':'+link.target} type="button" className="traffic-link" title={name}
        aria-label={name} onClick={()=>onJump(link.target)}>
        <span>#{link.transaction}</span>
        <strong>{link.direction}</strong>
        {link.elapsedMs!=null&&<span>{link.elapsedMs} ms</span>}
        {compact&&links.length>1&&<span>+{links.length-1}</span>}
        <ArrowUpRight size={12} aria-hidden="true"/>
      </button>;
    })}
  </span>;
}
