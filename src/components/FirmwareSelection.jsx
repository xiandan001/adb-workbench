import {chipLabel} from '../shared/firmwareSuggestion.js';
import {Check,FileBox,FolderOpen,UploadCloud,TriangleAlert} from 'lucide-react';
import {tr,useLocale} from '../shared/i18n.js';
import {formatBytes} from '../shared/artifactWorkspace.js';

export function FlashSteps({job,acceptance}){
  useLocale();
  const phase=job?.phase;
  const done=acceptance?.jobId===job?.id&&acceptance?.boot==='pass'&&acceptance?.functional==='pass';
  const powered=phase==='waiting'&&job?.platform!=='mtk'||phase==='armed';
  const i=phase==='written'||phase==='verified'?(done?4:3):
    ['writing','verifying'].includes(phase)?2:powered||phase==='choice-required'?1:0;
  const steps=[tr('核对固件'),powered?tr('现在上电'):tr('等待上电'),tr('写入固件'),tr('启动验收')];
  return <ol className="fw-steps">{steps.map((label,index)=><li key={index} aria-current={i===index?'step':undefined}
    data-done={index<i}><b>{index<i?<Check size={14}/>:index+1}</b><span>{label}</span></li>)}</ol>;
}

function FirmwareGlyph(){
  return <svg viewBox="0 0 72 76" className="fw-art" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="M7 25L36 9 65 25V55L36 71 7 55Z" fill="currentColor" fillOpacity=".07" strokeOpacity=".36"/>
    <path d="M7 45L36 61 65 45M7 35L36 51 65 35"/>
    <path d="M7 25L36 9 65 25 36 41Z" fill="currentColor" fillOpacity=".2"/>
    <path d="M24 25L36 18 48 25 36 32Z" fill="currentColor"/><path d="M36 41V70" strokeOpacity=".6"/>
  </svg>;
}

export function FirmwareSelection({view,detail,explanation,board}){
  useLocale();
  const {busy,confirm,file,restoringFile}=view;
  const pick=()=>view.act('file');
  return <section className="fw-selected" aria-labelledby="firmware-preflight-title">
    <h3 id="firmware-preflight-title" className="sr-only">{tr('固件预检')}</h3>
    {file?<div className="fw-file-line">
      <FirmwareGlyph/>
      <div className="fw-lines">
        <div className="fw-inline">
          <span className={file.ok?'fw-chip':'fw-warning'}>{file.ok?<Check size={14}/>:<TriangleAlert size={14}/>}
            {file.ok?tr('固件结构检查通过'):tr('固件需要检查')}</span>
          <span className="fw-muted">{view.platform.toUpperCase()}</span>
        </div>
        <h2 title={file.filePath}>{file.fileName}</h2>
        <small>{[board,file.project,chipLabel(file.chip),file.sizeBytes>0&&formatBytes(file.sizeBytes)].filter(Boolean).join(' · ')}</small>
      </div>
      <div className="wb-actions">
        <button type="button" className="wb-btn" disabled={!!busy||confirm} onClick={pick}>
          <FolderOpen size={16}/>{busy==='file'?tr('正在预检固件…'):tr('更换固件')}</button>
        {file.ok&&<button type="button" className="wb-btn wb-ghost" title={tr('清除记录')}
          disabled={!!busy||!!confirm} onClick={()=>view.act('clear')}>{tr('清除')}</button>}
      </div>
    </div>:<div className="fw-drop" data-disabled={!!busy}>
      <UploadCloud size={30} aria-hidden="true"/>
      <strong>{view.automatic?tr('拖入固件，自动识别平台'):view.platform==='rk'?tr('选择 RK 完整固件（update.img）。'):tr('选择 MTK 下载清单（flash.xml），保留配套文件原有目录。')}</strong>
      {view.automatic&&<small>{tr('支持 update.img 和 flash.xml，请保留完整的配套目录。')}</small>}
      <button type="button" className="wb-btn wb-primary" disabled={!!busy||!!confirm} onClick={pick}>
        <FolderOpen/>{busy==='file'?tr('正在预检固件…'):tr('选择固件')}</button>
      {restoringFile&&<span role="status">{tr('正在恢复上次固件…')}</span>}
    </div>}
    {file&&!file.ok&&<div className="fw-inline fw-file-error">
      <p role="alert" className="fw-warning">{explanation}</p>
      <button type="button" className="wb-btn wb-compact" disabled={!!busy||!!confirm}
        onClick={()=>view.act('clear')}>{tr('清除')}</button>
    </div>}
    {file?.ok&&<details className="fw-file-info"><summary><FileBox size={14}/>{tr('文件与校验信息')}</summary>
      <p>{explanation}</p>{detail}</details>}
    {file&&!file.ok&&detail}
  </section>;
}
