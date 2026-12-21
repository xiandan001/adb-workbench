import { useMemo, useState } from 'react';
import QRCode from 'qrcode-generator';
import { Download, Save } from 'lucide-react';
import { tr, useLocale, formatDateTime } from '../../shared/i18n.js';
import { labelContents, recordLedger } from '../../shared/deviceLedger.js';

QRCode.stringToBytes = QRCode.stringToBytesFuncs['UTF-8'];
function labelPng(payload, code) {
  const qr = QRCode(0, 'M');
  qr.addData(payload);
  qr.make();
  const size = qr.getModuleCount(), unit = Math.max(3, Math.ceil(470 / size));
  const canvas = document.createElement('canvas');
  canvas.width = (size + 8) * unit;
  canvas.height = canvas.width + 42;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = '#111';
  for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
    if (qr.isDark(y,x)) ctx.fillRect((x+4)*unit,(y+4)*unit,unit,unit);
  }
  ctx.font = '600 26px monospace'; ctx.textAlign = 'center';
  ctx.fillText(code,canvas.width/2,canvas.width+14);
  return canvas.toDataURL('image/png');
}

function AssetForm({asset,profile,run,busy,reload,setSection,events}) {
  useLocale();
  const [draft,setDraft] = useState({label:profile.label||'',owner:profile.owner||'',location:profile.location||''});
  const [holder,setHolder] = useState('');
  const [include,setInclude] = useState(false);
  const code = asset.slice(6,18).toUpperCase();
  const payload=labelContents(profile,events,include,tr('资产编号')+': '+code,formatDateTime);
  const png = useMemo(()=>labelPng(payload,code),[payload,code]);
  const mutate = (event, patch, note) => run(async()=>{
    await recordLedger(asset,event,{patch,note});setHolder('');reload();
  });
  const fields = { label:tr('资产名称'),owner:tr('归属人或部门'),location:tr('放置位置') };
  const modified = Object.entries(draft).some(([k,v])=>v!==(profile[k]||''));
  return <div className="ds-grid">
    <div className="ds-panel ds-stack">
      <h3>{profile.model} · {code}</h3>
      {Object.entries(fields).map(([id,label])=><label className="flex-wrap" key={id}><span className="min-w-24">{label}</span>
        <input type="text" disabled={busy} value={draft[id]} onChange={e=>setDraft({...draft,[id]:e.target.value})} maxLength={48} className="wb-field flex-1"/>
      </label>)}
      <button className="wb-btn wb-primary self-end" disabled={busy||!modified} onClick={()=>mutate('asset',draft,draft.label)}><Save size={15}/>{tr('保存')}</button>
      <h4>{tr('借用与归还')}</h4>
      {profile.holder?<div className="ds-row ds-between"><span>{profile.holder} · {formatDateTime(profile.borrowedAt)}</span>
        <button className="wb-btn" disabled={busy} onClick={()=>mutate('return',{holder:'',borrowedAt:null},profile.holder)}>{tr('登记归还')}</button></div>
        :<div className="ds-row">
          <input className="wb-field" type="text" maxLength={48} disabled={busy} value={holder} onChange={e=>setHolder(e.target.value)} aria-label={tr('借用人')} placeholder={tr('借用人')}/>
          <button className="wb-btn" disabled={busy||!holder.trim()} onClick={()=>mutate('borrow',{holder:holder.trim(),borrowedAt:Date.now()},holder.trim())}>{tr('登记借出')}</button>
        </div>}
      <button className="ds-link" onClick={()=>setSection('history')}>{tr('查看设备履历')}</button>
    </div>
    <div className="ds-panel ds-stack">
      <h3>{tr('离线二维码')}</h3>
      <img width={212} className="mx-auto rounded-lg" src={png} alt={tr('设备资产二维码')}/>
      <p className="ds-muted">{tr('手机扫码可查看下方快照，不含控制权限。资料变化后请重新生成标签。')}</p>
      <label><input type="checkbox" checked={include} onChange={e=>setInclude(e.target.checked)}/>{tr('包含归属、借用及最近的维护备注')}</label>
      <p className="whitespace-pre-wrap ds-card text-xs">{payload}</p>
      <a download={'asset-'+code+'.png'} href={png} className="wb-btn wb-primary self-end"><Download size={14}/>{tr('下载标签')}</a>
    </div>
  </div>;
}

export default function Assets({history,...props}) {
  useLocale();
  if (!props.asset) return <p className="ds-muted">{tr('请选择可唯一识别的设备或已有资产。')}</p>;
  if (!history?.profile) return <p className="ds-muted">{tr('读取中…')}</p>;
  return <AssetForm {...props} profile={history.profile} events={history.events}/>;
}
