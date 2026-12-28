import { useEffect, useState } from 'react';
import { Clock3, Copy, FileCode2, RotateCcw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { explanation } from '../shared/ideBuildDiagnostics.js';
import './IdeBuildStatus.css';

function phaseLabel(phase) {
  return ({
    queued:tr('排队中'),environment:tr('检查构建环境'),sources:tr('检查源码可读性'),wrapper:tr('启动 Gradle'),
    daemon:tr('启动 Gradle 守护进程'),configure:tr('配置项目'),download:tr('下载依赖'),prepare:tr('准备编译'),
    resources:tr('处理资源'),compile:tr('编译源码'),dex:tr('转换字节码'),package:tr('打包 APK'),inspect:tr('核验 APK'),
    sign:tr('正在签名'),install:tr('正在安装'),launch:tr('正在启动应用'),
  })[phase] || tr('正在编译');
}

function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map(n=>String(n).padStart(2,'0')).join(':');
}

function sourceLabel(key) {
  return key === 'studio' ? tr('Studio 配置') : key === 'fallback' ? tr('备用环境') : tr('系统环境');
}

function daemonLabel(mode) {
  switch (mode) {
    case 'auto': return tr('允许复用守护进程');
    case 'reused': return tr('已复用守护进程');
    case 'started': return tr('新启守护进程');
    case 'isolated': return tr('一次性守护进程');
    default: return '';
  }
}

export function Toolchain({item}) {
  useLocale();
  const env = item?.toolchain;
  if (!env) return null;
  const daemon = daemonLabel(env.daemon);
  return <small className="ide-build-env">
    JDK {env.javaMajor || '—'} · {sourceLabel(env.javaSource)}
    {env.gradleVersion && '  /  Gradle ' + env.gradleVersion}
    {daemon && ' · ' + daemon}
    {'  /  ' + tr('Gradle 用户目录') + ' · ' + sourceLabel(env.gradleSource)}
  </small>;
}

// The elapsed clock is local to this row. Silent Gradle periods never manufacture progress or IPC.
export function BuildProgress({job, active = true}) {
  useLocale();
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!active || job.ended) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job.id, job.ended, active]);
  const item = job.items?.[job.index] || job;
  const start = job.startedAt || job.started;
  const elapsedMs = Math.max(0, (job.ended || now) - start);
  const elapsed = job.ended && elapsedMs < 1000 ? elapsedMs + ' ms' : duration(elapsedMs);
  const waiting = now - (item.lastActivityAt || start);
  const phase = job.stage === 'build' ? item.phase : job.stage;
  return <div className="ide-live-build">
    <div className="ide-build-row">
      {!job.ended && <strong>{phaseLabel(phase)}</strong>}
      <span><Clock3 size={14}/>{tr('已用时 {0}',{0:elapsed})}</span>
      {!job.ended && job.stage !== 'queued' && <small>{tr('阶段估算')} · {job.progress}%</small>}
    </div>
    {!job.ended && job.stage !== 'queued' && <>
      <progress className="wb-meter" max={100} value={job.progress} aria-label={job.planName || job.variant} />
      {item.task && job.stage === 'build' && <code>{item.task}</code>}
      {item.sourceWarning && job.stage === 'build' && <small role="status">{tr('预检提示：部分源码读取异常，已继续构建，以 Gradle 编译结果为准。')}</small>}
      {waiting >= 15000 && job.stage === 'build' && <small role="status">{tr('已等待 {0}，暂无新输出',{0:duration(waiting)})}</small>}
    </>}
    <Toolchain item={item}/>
  </div>;
}

export function BuildFailure({row, job, locked, retry, locate, errorMessage}) {
  useLocale();
  const [notice, setNotice] = useState('');
  const problem = row.problem;
  const at = problem?.file && problem.line ? problem.file + ':' + problem.line : '';
  // Earlier versions could stop at preflight; those entries have no compiler verdict.
  const preflight = row.code === 'SOURCE_ENCODING';
  const source = preflight || problem?.code === 'SOURCE_ENCODING';
  const javac = source && !preflight && /JavaWithJavac$/.test(row.task);
  const reason = source && !preflight
    ? tr('编译器读到空字节或无效字符，可能是编码不匹配或读取加密源码受限。')
    : explanation(row, errorMessage);
  const line = source
    ? tr('若 Android Studio 能编译同一项目和变体，请先核对 Gradle JDK，确认所选 Java 进程有权读取源码，再检查编码设置。')
    : problem?.message;
  const task = row.task || (job.module === ':' ? '' : job.module) + ':assemble' + row.variant[0].toUpperCase() + row.variant.slice(1);
  const copy = async () => {
    // Deliberately exclude the raw console, absolute root, device IDs and signing config.
    try {
      await navigator.clipboard.writeText([task, reason, at, line].filter(Boolean).join('\n'));
      setNotice(tr('已复制脱敏错误'));
    } catch { setNotice(tr('复制失败，请手动复制。')); }
  };
  return <section className="ide-build-failure">
    <strong>{javac && 'javac · '}{source ? tr('源码读取异常') : tr('执行失败')}</strong>
    <p>{reason}</p>
    {row.task && <code>{row.task}</code>}
    {at && <code>{at}</code>}
    {line && <small>{line}</small>}
    <div className="ide-buttons">
      {retry && <button type="button" className="desk-primary" disabled={locked} onClick={retry}>
        <RotateCcw/>{job.deploy ? tr('仅编译') : tr('重新编译')}</button>}
      {at && <button type="button" disabled={locked} onClick={locate}><FileCode2/>{tr('定位源码')}</button>}
      <button type="button" onClick={copy}><Copy/>{tr('复制脱敏错误')}</button>
    </div>
    {notice && <small role="status">{notice}</small>}
  </section>;
}
