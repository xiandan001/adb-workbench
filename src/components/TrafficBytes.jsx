import { useState } from 'react';
import { byteColumns } from '../shared/trafficBytes.js';
import { tr, useLocale } from '../shared/i18n.js';

export function TrafficBytePreview({ hex, className }) {
  const first=byteColumns(hex,0,8), next=byteColumns(hex,8,8);
  return <code className={'traffic-byte-preview '+className}>
    <span>{first.hex}{next.hex&&<span>{' '+next.hex}</span>}</span>
    <span>{first.ascii}{next.ascii&&<span>{next.ascii}</span>}</span>
  </code>;
}

const height=26, columns=16, count=16;
export function TrafficByteTable({ hex, expanded }) {
  useLocale();
  const [open,setOpen]=useState(expanded);
  const [top,setTop]=useState(0);
  if (!hex) return null;
  const total=Math.ceil(hex.length/2/columns),start=Math.max(0,Math.min(top,total)-2);
  return <details className="traffic-bytes" open={open} onToggle={event=>{setOpen(event.currentTarget.open);setTop(0);}}>
    <summary>{tr('HEX 与 ASCII 对照')}</summary>
    {open&&<div tabIndex={0} role="region" aria-label={tr('HEX 与 ASCII 对照')}
      onScroll={event=>setTop(Math.floor(event.currentTarget.scrollTop/height))}>
      <div className="traffic-byte-line"><strong>OFFSET</strong><strong>HEX</strong><strong>ASCII</strong></div>
      <div style={{height:total*height,position:'relative',minWidth:'77ch'}}>
        {Array.from({length:Math.min(count,total-start)},(_,index)=>{
          const row=start+index, offset=row*columns;
          const data=byteColumns(hex,offset);
          return <div key={offset} className="traffic-byte-line" style={{position:'absolute',top:row*height,height}}>
            <span>{offset.toString(16).toUpperCase().padStart(6,'0')}</span>
            <span>{data.hex}</span><span>{data.ascii}</span>
          </div>;
        })}
      </div>
    </div>}
  </details>;
}
