import { AlertTriangle, ArrowUpRight, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';

function describePreflightIssue(issue) {
  switch (issue.code) {
    case 'TASK_FLOW_INVALID': return [tr('流程规则无效'),tr('请在流程编排中核对条件来源、循环次数和并行范围。')];
    case 'TASK_IP_LIMIT': case 'TASK_RS232_LIMIT': return [tr('请核对压测轮数、最长时长和轮次间隔。'), tr('请在高级设置中调整压测参数。')];
    case 'TASK_IP_QUERY': return [tr('请选择内置的 IP Control 只读查询。'), tr('返回编辑器核对步骤，再开始运行。')];
    case 'TASK_IP_BUSY': return [tr('IP Control 正忙，请等待当前收发完成。'), tr('查看 IP Control 连接')];
    case 'TASK_IP_UDP_AMBIGUOUS': return [tr('UDP 无法区分同码迟到回包。请更换本地端口，重复压测请使用 TCP。'), tr('查看 IP Control 连接')];
    case 'TASK_IP_CHANGED': case 'TASK_IP_STATION': return [tr('请在 IP Control 核对并连接本次测试对端。'), tr('查看 IP Control 连接')];
    case 'TASK_TARGET_OFFLINE': return [tr('目标设备已离线'), tr('重新连接原设备，或取消勾选这台设备。')];
    case 'TASK_TARGET_UNAUTHORIZED': return [tr('设备尚未授权调试'), tr('在设备屏幕上允许调试，再重新检查。')];
    case 'TASK_TARGET_UNCONFIRMED': return [tr('暂时无法确认设备连接'), tr('等待设备列表刷新，原目标不会自动更换。')];
    case 'TASK_TARGET_BUSY': return [tr('设备正在执行另一项任务'), tr('等待该任务结束，或到运行记录主动取消。')];
    case 'TASK_TARGETS_REQUIRED': return [tr('请至少选择一台在线设备'), tr('从目标列表勾选本次设备。')];
    case 'TASK_SERIAL_SINGLE_DEVICE': return [tr('组合任务只支持一个设备目标'), tr('保留一台设备；串口连接将在下方单独核对。')];
    case 'TASK_SERIAL_DISCONNECTED': return [tr('RS232 尚未连接'), tr('在本页选择串口和波特率并连接，再核对运行目标。')];
    case 'TASK_SERIAL_CHANGED': return [tr('串口连接已变更'), tr('重新检查并核对端口。不会沿用旧连接，也不会自动发送。')];
    case 'TASK_SERIAL_BUSY': return [tr('RS232 正被占用'), tr('等待当前串口操作或压测结束，再重新检查。')];
    case 'TASK_SERIAL_AMBIGUOUS': return [tr('回包无法唯一关联'), tr('回包无法唯一关联；请核对连接并重新连接串口。')];
    case 'TASK_STATION_MISSING': case 'TASK_STATION_READ': return [tr('测试工位不可用'), tr('请重新选择工位，或在工作集中核对档案。')];
    case 'TASK_STATION_PROTOCOL': return [tr('工位协议或验收条件不匹配'), tr('请核对协议、规则版本和动作读回要求。')];
    case 'TASK_STATION_DEVICE': return [tr('ADB 目标与工位不一致'), tr('请选择工位档案中的设备，或在工作集中更新工位。')];
    case 'TASK_STATION_SERIAL_PORT': return [tr('串口与工位不一致'), tr('核对工位保存的串口和当前连接；端口改号后请重新绑定。')];
    case 'TASK_STATION_SERIAL_IDENTITY': return [tr('串口转接器已变化'), tr('核对后在工作集中重新绑定转接器，再连接串口。')];
    case 'TASK_STATION_SERIAL_CONFIG': return [tr('串口参数与工位不一致'), tr('核对后断开串口，再用工位参数连接。')];
    case 'TASK_STATION_SERIAL_CONFIRM': return [tr('无法自动确认转接器身份'), tr('确认实际接线后，在本次工位检查中勾选确认。')];
    case 'TASK_STATION_SERIAL_READ': return [tr('无法核对串口列表'), tr('核对端口后重新检查。')];
    case 'TASK_RS232_QUERY': return [tr('这条 RS232 命令不可用于自动任务，请重新选择并核对参数或回包规则。'), tr('返回编辑器核对步骤，再开始运行。')];
    case 'TASK_RS232_READBACK': return [tr('读回参数表无效，请核对每行的动作、只读查询和期望值。'), tr('返回编辑器核对步骤，再开始运行。')];
    case 'TASK_RS232_SINGLE_ONLY': return [tr('此 RS232 步骤只能单次运行'),
      issue.section==='steps' ? tr('请将该步骤移出循环，再重新检查。') : tr('在高级设置关闭自动化压测，再重新检查。')];
    case 'TASK_RS232_LOOP_WRITE': return [tr('RS232 写入和读回循环必须限定次数，不能自动重试。'), tr('返回编辑器核对步骤，再开始运行。')];
    case 'TASK_PROTOCOL_LOOP_LIMIT': return [tr('单条协议命令最多执行 10,000 次，请减少循环或重试次数。'), tr('返回编辑器核对步骤，再开始运行。')];
    case 'TASK_RS232_STEP_IDS': return [tr('RS232 步骤标识重复，请删除重复步骤后重新添加。'), tr('返回编辑器核对步骤，再开始运行。')];
    case 'TASK_FILE_REQUIRED': return [tr('缺少输入文件'), tr('打开该步骤，选择本次要用的文件。')];
    case 'TASK_FILE_LOCAL': return [tr('不是可核对的本地文件路径'), tr('打开该步骤，重新选择本机文件。')];
    case 'TASK_FILE_MISSING': return [tr('输入文件不存在'), tr('恢复原文件，或在该步骤中选择替代文件。')];
    case 'TASK_FILE_UNREADABLE': return [tr('输入文件无法安全读取'), tr('检查权限及文件类型，或重新选择本机文件。')];
    case 'TASK_PREVIEW_INPUT_LIMIT': return [tr('输入文件过多，无法预检'), tr('将任务拆为输入文件更少的独立任务。')];
    default: return [tr('请先添加测试步骤。'), tr('返回编辑器核对步骤，再开始运行。')];
  }
}

export default function TaskRunPreflight({ check, serial, theme, busy, onRetry, onFix }) {
  useLocale();
  return <section data-task-preflight tabIndex={-1} aria-label={tr('运行前检查')} className={`space-y-2 rounded-xl border p-3 ${theme.input}`}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-sm font-semibold">{tr('运行前检查')}</h4>
      <button type="button" disabled={busy || check.pending} onClick={onRetry} className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs disabled:opacity-40 ${theme.button.secondary}`}><RefreshCw size={13} />{tr('重新检查')}</button>
    </header>
    {serial?.path && <p className={`break-all text-xs ${theme.textMuted}`}>{tr('本次串口：{0}', { 0: serial.path })}</p>}
    {check.pending ? <p className="flex items-center gap-2 text-xs" role="status"><Loader2 className="animate-spin" size={14} />{tr('正在检查目标和输入文件，尚未运行。')}</p>
      : check.error ? <p role="alert" className="text-xs text-amber-600 dark:text-amber-300">{check.error}</p>
        : check.result?.ok ? <p className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300" role="status"><CheckCircle2 size={14} />{tr('检查通过：{0} 台设备 · {1} 份输入文件', { 0: check.result.checked.devices, 1: check.result.checked.files })}</p>
          : check.result?.issues?.length > 0 && <ul className="divide-y divide-current/10 text-xs" role="list">
            {check.result.issues.map((issue, index) => {
              const [reason, next] = describePreflightIssue(issue);
              const scope = issue.deviceId || (Number.isInteger(issue.stepIndex) ? tr('步骤 {0}', { 0: issue.stepIndex + 1 }) : '');
              const fixable = ['steps', 'serial', 'ip', 'stress', 'station'].includes(issue.section);
              return <li key={index} tabIndex={-1} data-preflight-section={issue.section} data-preflight-step={issue.stepIndex ?? ''} className="flex flex-wrap items-start gap-2 py-2.5">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-500" />
                {issue.section === 'targets' && onFix && <button type="button" disabled={busy} className={`order-last rounded-lg px-2 py-1 ${theme.button.secondary}`}
                  onClick={() => onFix(issue)}>{tr('查看设备连接')}</button>}
                <div className="min-w-0 flex-1"><p className="break-words font-medium">{[scope, reason, issue.fileName].filter(Boolean).join(' · ')}</p><p className={`mt-1 leading-5 ${theme.textMuted}`}>{next}</p></div>
                {fixable && onFix && <button type="button" disabled={busy} onClick={() => onFix(issue)} className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 ${theme.button.secondary}`}><ArrowUpRight size={12} />{issue.section === 'ip' ? tr('查看 IP Control 连接') : issue.section === 'serial' ? tr('定位串口连接') : issue.section === 'station' ? tr('定位工位') : issue.section === 'stress' ? tr('高级设置') : tr('定位步骤')}</button>}
              </li>;
            })}
          </ul>}
  </section>;
}
