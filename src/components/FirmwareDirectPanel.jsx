import { useId, useLayoutEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Loader2, TriangleAlert, X } from 'lucide-react';
import ProgressCard from './ProgressCard.jsx';
import { tr, useLocale } from '../shared/i18n.js';
import { isDarkTheme } from '../shared/theme.js';
import FirmwareModes from './FirmwareModes.jsx';
import { diagnoseFlash } from '../shared/firmwareDiagnosis.js';
import PostFlashAcceptance from './PostFlashAcceptance.jsx';

import { cancellableDirectPhases } from './FirmwareDirectState.js';

const defaultModes = { rk: 'upgrade', mtk: 'download-only' };
const modeLabels = {
  upgrade: () => tr('整包升级'),
  'download-only': () => tr('仅下载'),
  'firmware-upgrade': () => tr('固件升级'),
  'format-all-download': () => tr('格式化后下载'),
};
const firmwareCheckFailed = code => code === 'flash-profile-no-match' || code === 'flash-firmware-content-unverified';
const sessionReviewExpired = code => code === 'flash-firmware-review-required' || code === 'flash-firmware-changed';
const phaseLabels = {
  preparing: () => tr('正在核对刷机固件…'),
  confirming: () => tr('等待确认本次刷机'),
  waiting: () => tr('等待刷机设备'),
  'choice-required': () => tr('无法确定唯一刷机目标，请取消后重新准备。'),
  checking: () => tr('正在复查刷机目标…'),
  authorizing: () => tr('正在启动 MTK 刷机工具…'),
  armed: () => tr('刷机工具已就绪'),
  writing: () => tr('正在写入固件…'),
  verifying: () => tr('正在验证刷机结果…'),
  written: () => tr('固件已写入，设备启动未验证'),
  verified: () => tr('刷机已完成并验证'),
  failed: job => firmwareCheckFailed(job.code) ? tr('未开始刷机：固件校验未通过') : tr('刷机未完成'),
  cancelled: () => tr('刷机等待已取消'),
};
const preparationLabels = {
  'checking-environment': () => tr('正在检查工具、USB 和磁盘空间…'),
  'staging-firmware': () => tr('正在准备固件文件…'),
};
const writeStageLabels = {
  connecting: () => tr('正在连接刷机设备…'),
  formatting: () => tr('正在格式化设备存储…'),
  finalizing: () => tr('正在完成写入…'),
};
const validPercent = value => Number.isFinite(value) && value >= 0 && value <= 100 ? Math.trunc(value) : undefined;

function writeDetail(job) {
  const partPercent = validPercent(job.partPercent);
  if (Number.isInteger(job.part) && Number.isInteger(job.total) && job.part > 0 && job.part <= job.total) {
    if (job.phase === 'failed' && partPercent !== undefined) {
      return tr('上次写入：分区 {0}/{1} · {2}%', { 0: job.part, 1: job.total, 2: partPercent });
    }
    return partPercent === undefined ? tr('当前分区 {0}/{1}', { 0: job.part, 1: job.total })
      : tr('当前分区 {0}/{1} · {2}%', { 0: job.part, 1: job.total, 2: partPercent });
  }
  if (partPercent !== undefined) return tr('当前分区 {0}%', { 0: partPercent });
  const stagePercent = validPercent(job.stagePercent);
  return stagePercent === undefined ? '' : tr('当前阶段 {0}%', { 0: stagePercent });
}
const keepSameDevice = () => tr('保持目标设备接在原 USB 口，不要换线或更换设备。');
const waitForAutoPowerOn = () => tr('请保持目标设备断电，等刷机工具提示就绪后再上电。');
const errorText = code => diagnoseFlash(code).message;

function firmwareMismatchActions({ button, theme, disabled, fingerprint, onCopyPath, onOpenVendor, onCopyFingerprint, feedback }) {
  const action = callback => () => { if (!disabled) void callback(); };
  const style = `${button} ${theme.button.secondary}`;
  return <div data-firmware-mismatch-actions className="space-y-2 border-t border-current/10 pt-2">
    <p>{tr('同一路径重新下载的固件不会继承旧包的直刷验收结果。')}</p>
    {fingerprint && <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>{tr('整包指纹（SHA-256）')}</span>
      <code className="select-text font-mono tabular-nums">{`${fingerprint.slice(0, 12)}…`}</code>
      {typeof onCopyFingerprint === 'function' && <button type="button" disabled={disabled} className={style}
        onClick={action(onCopyFingerprint)}>{tr('复制完整指纹')}</button>}
    </div>}
    {typeof onOpenVendor === 'function' && <p className={theme.textMuted}>
      {tr('请在厂商工具中手动选择当前固件并核对板卡和模式；打开工具不会开始刷机。')}
    </p>}
    <div className="flex flex-wrap gap-2 empty:hidden">
      {typeof onCopyPath === 'function' && <button type="button" disabled={disabled} className={style}
        onClick={action(onCopyPath)}>{tr('复制固件路径')}</button>}
      {typeof onOpenVendor === 'function' && <button type="button" disabled={disabled} className={style}
        onClick={action(onOpenVendor)}>{tr('打开厂商工具')}</button>}
    </div>
    {feedback}
  </div>;
}

export default function FirmwareDirectPanel({ active = true, direct, platform, theme, file, blocked, onAcceptance, onFix, onCopyFirmwarePath,
  onOpenVendor, onCopyFirmwareFingerprint, handoffFeedback, handoffDisabled, onReviewFirmware, reviewPending, reviewFeedback }) {
  useLocale();
  const title = useId();
  const [choice, setChoice] = useState(null);
  const { enabled, job: currentJob, busy, running, error, unavailable, toolReady, preparingTool, preparingLocalTool } = direct;
  const modes = (direct.modes || []).filter(mode => Object.hasOwn(modeLabels, mode));
  const defaultMode = defaultModes[platform];
  const [quantity, setQuantity] = useState(null);
  const batch = file?.firmwareId && direct.batch?.firmwareId === file.firmwareId ? direct.batch : null;
  const inBatch = ['running','preparing','ready'].includes(batch?.phase);
  const preferred = inBatch ? batch.mode : choice?.platform === platform ? choice.mode : defaultMode;
  const mode = modes.includes(preferred) ? preferred : modes.includes(defaultMode) ? defaultMode : undefined;
  const fixedMode = modes.length === 1 && modes[0] === defaultMode;
  const ready = file?.ok && typeof file.firmwareId === 'string' && file.firmwareId.length > 0;
  const verification = ready ? file.verification : null;
  const quickPackage = verification?.phase === 'review-required' && verification.quickReview === true;
  const supportsQuickReview = platform === 'rk' ? direct.rkFastReview === true : direct.mtkFastReview === true;
  const quickReview = quickPackage || (supportsQuickReview && verification?.phase !== 'review-required');
  const sessionReview = quickReview || direct.sessionReviewRequired === true || verification?.phase === 'review-required';
  const dismissedReviewJob = sessionReview && currentJob?.phase === 'failed' && typeof currentJob.id === 'string' && sessionReviewExpired(currentJob.code) &&
    verification?.reviewedJobId === currentJob.id;
  const job = running || (ready && currentJob?.firmwareId === file.firmwareId && !dismissedReviewJob) ? currentJob : null;
  const reviewExpired = sessionReview && (sessionReviewExpired(error?.code) ||
    (job?.phase === 'failed' && sessionReviewExpired(job.code)));
  const reviewed = Boolean(sessionReview && !reviewExpired && mode && verification?.phase === 'review-required' &&
    verification.approvedMode === mode && verification.modes.includes(mode));
  const quickChecked = quickPackage && !reviewExpired && verification.modes.includes(mode);
  const contentCode = 'flash-firmware-content-unverified';
  const verificationMismatch = verification?.phase === 'failed' && verification.code === contentCode;
  const contentMismatch = ready && !running && (job ? job.phase === 'failed' && job.code === contentCode : verificationMismatch);
  const fingerprint = verificationMismatch && typeof verification.fingerprint === 'string' && /^[0-9a-f]{64}$/i.test(verification.fingerprint)
    ? verification.fingerprint : '';
  const modeVerified = verification?.phase === 'passed' && verification.modes.includes(mode);
  const preparation = job?.phase === 'preparing' && job.preparation;
  const preparationLabel = quickPackage && platform === 'mtk' && preparation === 'checking-environment' ? phaseLabels.preparing
    : Object.hasOwn(preparationLabels, preparation) ? preparationLabels[preparation] : null;
  const writing = job?.phase === 'writing';
  const failedMtk = platform === 'mtk' && job?.phase === 'failed' && ['formatting', 'writing', 'finalizing'].includes(job.progressStage);
  const formatting = writing && job.progressStage === 'formatting';
  const verifying = job?.phase === 'verifying';
  const writeSucceeded = job?.phase === 'written' && !job.code;
  const writeStage = writing && Object.hasOwn(writeStageLabels, job.progressStage) ? writeStageLabels[job.progressStage]() : '';
  const status = writeSucceeded ? tr('固件写入成功') : writeStage || (preparationLabel ? preparationLabel()
    : Object.hasOwn(phaseLabels, job?.phase) ? phaseLabels[job.phase](job) : '');
  const percent = verifying ? 100 : validPercent(job?.percent);
  const preparationPercent = validPercent(job?.preparationPercent);
  const writeStatus = platform === 'mtk' && writing ? writeDetail(job) : '';
  const stepPercent = writeStatus ? validPercent(job.partPercent) ?? validPercent(job.stagePercent) : undefined;
  const meterPercent = percent ?? stepPercent;
  const formatProgressPending = formatting && meterPercent === undefined;
  const staging = preparation === 'staging-firmware';
  const showMeter = staging || verifying || (writing && !formatProgressPending);
  const localProgress = !staging && percent === undefined && stepPercent !== undefined;
  const board = verification?.board || direct.powerBoard;
  const dark = isDarkTheme(theme);
  const accent = dark ? 'text-amber-300' : 'text-amber-700';
  const button = 'inline-flex min-h-10 min-w-0 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';
  const available = enabled === true && direct.powerOnOnly === true;
  const formatsStorage = mode === 'format-all-download';
  const modeRisk = available && !running && (formatsStorage
    ? tr('格式化后下载会先清除存储，可能影响设备配置和校准数据。')
    : mode === 'firmware-upgrade' ? tr('固件升级可能改写分区并清除数据，请先备份。') : null);
  const modeRiskId = `${title}-mode-risk`;
  const autoJob = available && job?.autoPowerOn === true;
  const powerReady = autoJob && !job.code && (platform === 'rk' ? job.phase === 'waiting' : job.phase === 'armed');
  const targetBlocked = Boolean(busy || blocked || direct.acceptanceBusy);
  const needsTool = toolReady === false;
  const pendingStart = useRef(null);
  const lastMtkStart = useRef(null);
  const firmwareId = file?.firmwareId;
  const counting = !formatsStorage && quantity?.id === firmwareId && !!quantity;
  const count = inBatch ? batch.size : counting ? Number(quantity.value) : undefined;
  const nextId = inBatch && batch.phase === 'ready' ? job?.id : undefined;
  const validBatch = !inBatch && !counting || (Number.isInteger(count) && count >= 2 && count <= 99 &&
    !formatsStorage && (!inBatch || nextId && mode === batch.mode));
  useLayoutEffect(() => () => { pendingStart.current = null; }, [active, platform, firmwareId, mode, available, needsTool, running, count, nextId]);
  // Creating and releasing MTK's protected hard links changes the NTFS file
  // identity. Renew the snapshot on the next explicit start, not after a failure.
  const needsCheck = !inBatch && quickReview && (!quickChecked || (platform === 'mtk' && lastMtkStart.current === firmwareId));
  const canCheck = typeof onReviewFirmware === 'function' && !firmwareCheckFailed(verification?.code) &&
    (!quickPackage || verification.modes.includes(mode));
  const canArm = Boolean(active && validBatch && available && ready && mode && !running && !targetBlocked && !needsTool && !contentMismatch &&
    (inBatch || (needsCheck ? canCheck : sessionReview ? reviewed || quickChecked : !verification || modeVerified)));
  async function start() {
    if (!canArm || pendingStart.current) return;
    const ticket = Symbol();
    pendingStart.current = ticket;
    try {
      if (needsCheck) {
        const checked = await onReviewFirmware(mode, { refresh: reviewExpired, jobId: job?.id, checkOnly: true });
        if (checked !== true || pendingStart.current !== ticket) return;
      }
      if (platform === 'mtk' && quickReview) lastMtkStart.current = firmwareId;
      await direct.arm({ firmwareId, mode, coldStart: true, ...(count && { batchSize: count }),
        ...(nextId && { previousJobId: nextId }) });
      setQuantity(null);
    } finally {
      if (pendingStart.current === ticket) pendingStart.current = null;
    }
  }
  const showReview = !inBatch && sessionReview && ready && !contentMismatch && !quickReview && !reviewed;
  const canReview = Boolean(showReview && !targetBlocked && mode && typeof onReviewFirmware === 'function' &&
    verification?.phase !== 'checking' && (reviewExpired || !verification || verification.phase === 'passed' ||
      (verification.phase === 'review-required' && verification.modes.includes(mode)) ||
      (verification.phase === 'failed' && !firmwareCheckFailed(verification.code))));
  const mismatchActions = contentMismatch ? firmwareMismatchActions({
    button, theme, disabled: targetBlocked || handoffDisabled, fingerprint,
    onCopyPath: typeof file.filePath === 'string' && file.filePath ? onCopyFirmwarePath : undefined, onOpenVendor,
    onCopyFingerprint: onCopyFirmwareFingerprint, feedback: handoffFeedback,
  }) : null;
  const mismatch = (error ? error.code : job?.code) === 'flash-platform-mismatch';
  if (!file && !running && available && !needsTool && !error) return null;
  const failure = error?.code || (job?.phase === 'failed' ? job.code : null) ||
    (verification?.phase === 'failed' ? verification.code : null);
  const fix = failure && diagnoseFlash(failure).action;
  return <section className="fw-direct min-w-0" aria-labelledby={title}>
    <h4 id={title} className="sr-only">{tr('应用内直刷')}</h4>
    {!available && <p className="fw-muted">
      {typeof enabled === 'boolean' || unavailable ? errorText('flash-profile-unverified') : !error && tr('正在检查直刷支持…')}
    </p>}
    {available && !running && <div className="fw-config">
      <div className="fw-inline">
        <span className="fw-muted">{tr('刷机模式')}</span>
        {fixedMode && <span className={`rounded-md px-2 py-1 text-xs ${theme.textMuted}`}>{modeLabels[mode]()}</span>}
        {!fixedMode && modes.length > 0 && <FirmwareModes ariaLabel={tr('刷机模式')} value={mode}
          disabled={targetBlocked || inBatch} options={modes.map(value => ({ value, label: modeLabels[value]() }))}
          onChange={value => { pendingStart.current = null; setQuantity(null); setChoice({ platform, mode: value }); }} />}
      </div>
      {ready && !formatsStorage && !inBatch && <div className="fw-inline">
        <label className="fw-inline"><input type="checkbox" disabled={targetBlocked} checked={counting}
          onChange={e=>setQuantity(e.target.checked ? {id:firmwareId,value:'2'} : null)}/>{tr('连续刷机')}</label>
        {counting && <label className="fw-inline"><input type="number" className="wb-field wb-compact" min="2" max="99"
          aria-label={tr('刷机台数')} value={quantity.value} disabled={targetBlocked} aria-invalid={!validBatch}
          onChange={e=>setQuantity({id:firmwareId,value:e.target.value})}/>{tr('台')}</label>}
      </div>}
    </div>}
    {batch && <div className="fw-head fw-batch" role="status">
      <strong>{tr('连续刷机')} · {batch.completed} / {batch.size}</strong>
      <span>{batch.phase==='preparing'?tr('正在为下一台复核固件…'):batch.phase==='ready'?
        direct.acceptanceBusy?tr('正在验收上一台设备…'):tr('断开上一台设备，再连接下一台断电设备。'):
        batch.phase==='completed'?tr('已完成'):batch.phase==='running'?tr('进行中'):tr('已停止')}</span>
      {batch.code&&batch.code!==job?.code&&<span className="fw-warning">{errorText(batch.code)}</span>}
      {inBatch && <button type="button" className="wb-btn wb-compact" disabled={busy||!job?.id}
        onClick={()=>direct.stopBatch(job.id)}>{tr('结束连续刷机')}</button>}
    </div>}
    {modeRisk && <p id={modeRiskId} role="status" className={`flex items-start gap-2 rounded-md px-2.5 py-2 text-xs leading-5 ${formatsStorage
      ? `bg-red-500/10 ${dark ? 'text-red-300' : 'text-red-800'}` : `bg-amber-500/10 ${accent}`}`}>
      <TriangleAlert size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
      {modeRisk}
    </p>}
    {!running && !inBatch && ((!job && verification) || (sessionReview && ready)) && <div data-firmware-verification={verification?.phase || 'review-pending'}
      role={verification?.phase === 'failed' ? 'alert' : 'status'} className={`space-y-1 break-words rounded-md border border-current/10 px-2.5 py-2 text-xs leading-5 ${verification?.phase === 'failed' ? accent : theme.textMuted}`}>
      {verification?.phase === 'checking' && <p className="flex items-start gap-2">
        <Loader2 size={14} aria-hidden="true" className="mt-0.5 shrink-0 animate-spin text-emerald-500" />
        {quickReview ? (platform === 'rk' ? tr('正在检查固件结构，尚未写入设备。') : tr('正在检查固件及依赖文件，尚未写入设备。'))
          : tr('正在重新校验整包固件，尚未写入设备。')}
      </p>}
      {!sessionReview && verification?.phase === 'passed' && <>
        <p>{tr('当前固件已通过整包校验。开始刷机前还会再次核对。')}</p>
        {mode && !modeVerified && <p className={accent}>{tr('该固件不支持当前选择的直刷模式。请选择已验收的模式。')}</p>}
      </>}
      {sessionReview && verification?.phase !== 'checking' && verification?.phase !== 'failed' && <>
        {reviewExpired && <p className={accent}>{quickReview ? tr('点击准备上电自动刷机时，将自动重新检查当前固件。') : tr('本次核对已失效，请重新核对固件。')}</p>}
        {verification?.phase === 'review-required' && <>
          <p>{quickPackage ? (platform === 'rk' ? tr('结构检查通过，开始后会在复制时校验一次整包。')
            : tr('固件结构及依赖已检查。'))
            : reviewed ? tr('已确认本次固件及刷机模式。开始刷机前还会再次核对。')
              : tr('当前固件已通过整包校验，请核对本次使用的板卡和模式。')}</p>
          <p className={quickPackage ? "sr-only" : "break-all font-medium"}>{tr('目标板卡：{0}', { 0: verification.board })} · {file.fileName}
            {mode && <span> · {modeLabels[mode]()}</span>}</p>
          {!quickPackage && <p><span className="me-2">{tr('整包指纹（SHA-256）')}</span>
            <code className="select-text font-mono tabular-nums">{`${verification.fingerprint.slice(0, 12)}…`}</code>
          </p>}
          {mode && !verification.modes.includes(mode) && <p className={accent}>{quickPackage
            ? tr('所选刷机模式不适用于当前固件。') : tr('该固件不支持当前选择的直刷模式。请选择已验收的模式。')}</p>}
        </>}
        {!quickReview && <p>{tr('核对仅对当前固件和所选模式有效，不会保存为永久验收。')}</p>}
      </>}
      {verification?.phase === 'failed' && <>
        <p className="font-medium">{tr('未开始刷机：固件校验未通过')}</p>
        <p>{errorText(verification.code || 'flash-firmware-read-failed')}</p>
        {mismatchActions}
      </>}
      {sessionReview && reviewFeedback}
    </div>}
    {busy && !preparingTool && !status && <div role="status" className={`space-y-1 text-xs ${theme.textMuted}`}>
      <p>{phaseLabels.preparing()}</p>
      <p className={accent}>{waitForAutoPowerOn()}</p>
    </div>}
    {available && ready && !running && <PostFlashAcceptance onAcceptance={onAcceptance} key={file.firmwareId} platform={platform} firmwareId={file.firmwareId} job={job} theme={theme} />}
    <div className="fw-result" data-problem={!!failure}>
    <div className="fw-outcome">
    {status && <div className="space-y-2">
      {showMeter ? <>
        <ProgressCard title={status} stage={staging || localProgress ? undefined : writeStatus}
          percent={staging ? preparationPercent : meterPercent}
          label={staging ? tr('固件准备进度') : localProgress ? writeStatus : tr('刷机进度')}
          valueText={localProgress ? writeStatus : undefined}
          phase={localProgress ? job.progressStage + ':' + job.part : job.phase}>
          {cancellableDirectPhases.has(job.phase) && <button type="button" className="wb-progress-action"
            disabled={direct.cancelling} onClick={() => void direct.cancel(job.id)}><X aria-hidden="true"/>{tr('取消')}</button>}
        </ProgressCard>
        {job.targetLabel && <p className={`break-words text-xs ${theme.textMuted}`}>{job.targetLabel}</p>}
      </> : <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0" role="status">
          <p className={`flex items-center gap-2 text-sm font-medium ${writeSucceeded ? (dark ? 'text-emerald-300' : 'text-emerald-700') : ''}`}>
            {running && <Loader2 size={15} aria-hidden="true" className="shrink-0 animate-spin text-emerald-500" />}
            {writeSucceeded && <CheckCircle2 size={15} aria-hidden="true" className="shrink-0" />}
            {status}
          </p>
          {job.targetLabel && <p className={`mt-0.5 break-words text-xs ${theme.textMuted}`}>{job.targetLabel}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {cancellableDirectPhases.has(job.phase) && <button type="button" className={`${button} ${theme.button.secondary}`}
            disabled={direct.cancelling} onClick={() => void direct.cancel(job.id)}>{tr('取消')}</button>}
        </div>
      </div>}
      {(autoJob && !powerReady && ['preparing', 'confirming', 'authorizing', 'waiting'].includes(job.phase)) && <p className={`text-xs leading-5 ${accent}`}>
        {waitForAutoPowerOn()}
      </p>}
      {staging && <p className={`text-xs leading-5 ${theme.textMuted}`}>
        {platform === 'rk' && quickReview ? tr('正在复制固件并计算 SHA-256，尚未写入设备。') : tr('正在准备文件，尚未写入设备。')}
      </p>}
      {job.phase === 'authorizing' && <p className={`text-xs leading-5 ${theme.textMuted}`}>{tr('如出现 Windows 管理员授权，请手动确认；工具就绪后再让设备进入刷机模式。')}</p>}
      {powerReady && <div role="status" className={`space-y-1 rounded-md border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-2 text-xs leading-5 ${dark ? 'text-emerald-300' : 'text-emerald-700'}`}>
        <p className="font-semibold">{platform === 'rk'
          ? tr('现在给目标设备上电，按板卡要求进入 Loader / Maskrom；系统将自动核对目标并刷机。')
          : tr('现在给设备上电，工具识别到下载端口后会自动开始刷机。')}</p>
        <p>{tr('只连接这台待刷设备，不要更换 USB 口或连接其他刷机设备。')}</p>
      </div>}
      {(writing || verifying) && <>
        {formatProgressPending && <p className={`text-xs ${theme.textMuted}`}>{tr('工具暂未报告格式化进度。')}</p>}
        {writing && !formatting && meterPercent === undefined &&
          <p className={`text-xs ${theme.textMuted}`}>{tr('工具未报告准确总进度，正在写入…')}</p>}
        <p className={`text-xs ${accent}`}>{formatting ? tr('格式化期间请保持 USB 连接和供电。') : writing ? tr('写入期间请保持 USB 连接和供电。')
          : keepSameDevice()}</p>
      </>}
      {failedMtk && validPercent(job.partPercent) !== undefined &&
        <p className={`text-xs tabular-nums ${theme.textMuted}`}>{writeDetail(job)}</p>}
      {job.code && !(quickReview && sessionReviewExpired(job.code)) && job.code !== 'flash-platform-mismatch' && (job.phase !== 'cancelled' || job.code === 'flash-wait-expired') &&
        <p role={firmwareCheckFailed(job.code) ? 'alert' : undefined}
          className={`break-words text-xs leading-5 ${job.phase === 'failed' ? accent : theme.textMuted}`}>{errorText(job.code)}</p>}
      {failedMtk && job.mode === 'format-all-download' &&
        <p className={`text-xs leading-5 ${accent}`}>{tr('上次操作可能已清空设备存储。请先核对刷机模式，不要重复格式化。')}</p>}
      {mismatchActions}
    </div>}
    {mismatch ? <p role="alert" className={`flex items-start gap-2 rounded-md bg-amber-500/10 px-2.5 py-2 text-xs leading-5 ${accent}`}>
      <TriangleAlert size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
      {errorText('flash-platform-mismatch')}
    </p> : error && !(quickReview && sessionReviewExpired(error.code)) && <p role="alert" className={`text-xs ${accent}`}>{errorText(error.code)}</p>}
    </div>
    {fix && onFix && !running && !inBatch && !(quickReview && sessionReviewExpired(failure)) &&
      <button className="wb-btn wb-compact" type="button" disabled={targetBlocked} onClick={()=>onFix(fix)}>
        {fix==='file'?tr('更换固件'):fix==='detect'?tr('重新检测驱动'):tr('工具、驱动与厂商工具')}</button>}
    </div>
    {available && !running && <div className="fw-launch">
      <div className="fw-guidance">
      {ready && board && verification?.phase !== 'review-required' && <p className="font-medium">{board} · {file.fileName}</p>}
      <p className="font-medium">{tr('单设备上电自动刷机（无需 ADB 或登记）')}</p>
      {ready && !formatsStorage && <p className={accent}>{tr('点击即授权本次刷机。请核对固件来源与板卡，写入可能覆盖系统和数据。')}</p>}
      {showReview && !quickReview && <p>{tr('尚未开始等待上电，请先核对本次固件。')}</p>}
      <p>{platform === 'mtk' ? tr('不需要预先识别 COM 端口。只连接一台待刷设备，并保持断电。')
        : tr('准备前让目标设备保持断电，并断开其他刷机设备。')}</p>
      </div>
      <div className="wb-actions">
        {showReview && <button type="button" disabled={!canReview} aria-busy={Boolean(reviewPending)}
          aria-describedby={modeRisk ? modeRiskId : undefined}
          className={`${button} ${theme.button.secondary}`} onClick={() => {
            if (canReview) void onReviewFirmware(mode, { refresh: reviewExpired, jobId: job?.id });
          }}>
          {reviewPending && <Loader2 size={15} aria-hidden="true" className="shrink-0 animate-spin" />}
          {tr('核对本次固件')}
        </button>}
        {needsTool ? <>
          <button type="button" disabled={targetBlocked || !direct.prepareTool} aria-busy={preparingTool && !preparingLocalTool}
            className={`${button} ${theme.button.primary}`} onClick={() => { if (!targetBlocked) void direct.prepareTool?.(); }}>
            {preparingTool && !preparingLocalTool && <Loader2 size={15} className="shrink-0 animate-spin" aria-hidden="true" />}
            {platform === 'rk' ? tr('下载 RK 直刷工具') : tr('准备刷机工具')}
          </button>
          {platform === 'rk' && direct.prepareTool && <button type="button" disabled={targetBlocked} aria-busy={preparingLocalTool}
            className={`${button} ${theme.button.secondary}`} onClick={() => { if (!targetBlocked) void direct.prepareTool({ local: true }); }}>
            {preparingLocalTool && <Loader2 size={15} className="shrink-0 animate-spin" aria-hidden="true" />}
            {tr('选择本机工具')}
          </button>}
        </> : <button type="button" disabled={!canArm} className={`${button} ${theme.button.primary}`}
          data-firmware-start={platform} data-firmware-id={firmwareId} data-firmware-mode={mode}
          data-firmware-count={count} data-previous-job-id={nextId}
          data-firmware-board={board} data-firmware-file={file?.fileName}
          aria-describedby={modeRisk ? modeRiskId : undefined}
          onClick={start}>
          {busy || (quickReview && reviewPending) ? <Loader2 size={15} className="shrink-0 animate-spin" aria-hidden="true" /> : <Download size={15} className="shrink-0" aria-hidden="true" />}
          {nextId ? tr('已换机，等待上电') : tr('准备上电自动刷机')}
        </button>}
      </div>
    </div>}
  </section>;
}
