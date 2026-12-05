import { tr } from './i18n.js';
import catalog from '../../electron/lib/rs232-protocol-catalog.json' with { type: 'json' };
import tcl from '../../electron/lib/rs232-protocol-tcl.json' with { type: 'json' };
import { formatHex } from './serialFormat.js';
import { serialTimeoutKind } from '../../electron/lib/serial-response-observation.mjs';

const commands = new Map([...catalog.commands, ...tcl.commands].map(command => [command.id, command]));
export function serialTransactionRecord(entries, id) {
  let low = 0, high = entries.length;
  while (low < high) { const middle = (low + high) >>> 1; if (entries[middle].id < id) low = middle + 1; else high = middle; }
  return entries[low]?.id === id ? entries[low] : undefined;
}
export function mergeSerialTransactions(current = [], incoming = {}, replace = false) {
  if (!Object.hasOwn(incoming, 'transactions')) return current;
  const first = incoming.firstTransactionId, last = incoming.lastTransactionId;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first) return [];
  const values = new Map((replace ? [] : current).filter(item => item.id >= first && item.id <= last).map(item => [item.id, item]));
  for (const item of incoming.transactions || []) if (Number.isSafeInteger(item.id) && item.id >= first && item.id <= last) values.set(item.id, item);
  return [...values.values()].sort((a, b) => a.id - b.id).slice(-200);
}
export function serialTransactionsComplete(rows, incoming) {
  if (!Object.hasOwn(incoming, 'transactions')) return true;
  const first = incoming.firstTransactionId, last = incoming.lastTransactionId;
  return first === 0 && last === 0 ? rows.length === 0 : rows.length === last - first + 1 && rows[0]?.id === first && rows.at(-1)?.id === last;
}
export const serialTransactionName = (item, locale) => commands.get(item.commandId)?.labels?.[locale] || item.commandName || item.commandId;
export function serialTransactionStatus(item, diagnostics = false) {
  if (diagnostics) {
    if (item.status === 'timeout' && item.writeState === 'written') return serialTxTimeoutLabel(item);
    if (item.status === 'write-failed') return tr('写入失败');
    if (item.status === 'session-ended') return tr('连接已断开');
    if (item.status === 'acknowledged') return tr('已接收（ACK）');
  }
  if (item.protocol === 'tcl') return ({
    waiting: tr('已发送，等待接收回执'),
    accepted: tr('设备已接收，等待结果'),
    acknowledged: tr('设备已接收，最终结果未验证。'),
    completed: tr('设备报告执行完成'),
    result: tr('设备已返回结果'),
    timeout: item.ackRecordId ? tr('等待执行结果超时') : tr('等待接收回执超时'),
    ambiguous: tr('TCL 应答无法唯一关联'),
    rejected: tr('设备拒绝执行'),
    'transport-error': tr('设备报告传输错误（未重发）'),
  })[item.status] || legacyStatus(item);
  return legacyStatus(item);
}

export function serialTxTimeoutLabel(item) {
  if (item.status !== 'timeout' || item.writeState !== 'written') return '';
  return ({
    empty: tr('未收到数据（0 B）'),
    unmatched: tr('收到数据，未匹配回包'),
    final: tr('已接收（ACK），未收到最终回包'),
    unknown: tr('回包超时 · 无接收统计'),
  })[serialTimeoutKind(item)];
}

export function serialTxGuidance(item) {
  if (item.status === 'write-failed') return { label: tr('写入失败'), hint: tr('可能已发送部分数据，请先核对设备状态。'), kind: 'failure' };
  if (item.status === 'session-ended') return { label: tr('连接已断开'), hint: tr('请先核对串口连接，再发起新的查询。'), kind: 'failure' };
  if (item.writeState !== 'written') return null;
  if (item.status === 'unconfigured') return { label: tr('未配置回包校验'), hint: tr('写入不代表设备已执行。'), kind: 'info' };
  if (item.status === 'ambiguous') return { label: tr('回包无法唯一关联'), hint: tr('可能收到迟到回包。请先断开并重新连接串口，再决定是否手动发送。'), kind: 'ambiguous' };
  const label = serialTxTimeoutLabel(item);
  if (label) return { label, hint: ({
    empty: tr('请核对设备 TX 到转接器 RX 的回程；不能确定设备是否发出回包。'),
    unmatched: tr('请查看原始 RX，并核对串口参数和协议。'),
    final: tr('核对设备是否支持此命令的最终回包；收到 ACK 不代表已执行。'),
    unknown: tr('先检查串口线、波特率和设备状态，再决定是否手动发送。'),
  })[serialTimeoutKind(item)], kind: 'timeout' };
  if (item.status === 'acknowledged' || item.status === 'accepted') {
    return { label: tr('已接收（ACK）'), hint: tr('收到 ACK 不表示设备已执行。'), kind: 'info' };
  }
  if (['matched', 'result'].includes(item.status)) {
    if (['pass', 'fail'].includes(item.replyCheck?.status)) {
      return { label: item.replyCheck.status.toUpperCase(), hint: tr('查看回包校验详情'), kind: item.replyCheck.status };
    }
    return { label: tr('未配置回包校验'), hint: tr('收到关联回复'), kind: 'info' };
  }
  if (item.status === 'waiting') return { label: tr('已写入，等待回包'), hint: tr('写入不代表设备已执行。'), kind: 'info' };
  return null;
}

function legacyStatus(item) {
  return ({ writing: tr('正在写入，等待回复'), waiting: tr('等待关联回复'), 'reply-before-write': tr('回复已到，写入结果待确认'), matched: tr('收到关联回复'), timeout: tr('5 秒内未收到唯一关联回复'), ambiguous: tr('同码请求无法唯一关联'), 'write-failed': tr('写入结果不确定'), 'session-ended': tr('会话已结束，回复未确认') })[item.status] || tr('状态未知');
}
export function serialTransactionValue(item) {
  if (item.protocol === 'tcl' && Number.isSafeInteger(item.resultBytes) && typeof item.resultPreview === 'string') {
    return tr('结果 {0} B · {1}', { 0: item.resultBytes, 1: formatHex(item.resultPreview) + (item.resultPreview.length < 2 * item.resultBytes ? ' …' : '') });
  }
  if (!Number.isInteger(item.value)) return '';
  const label = item.valueKind === 'power' ? [tr('待机'), tr('开机'), tr('休眠')][item.value]
    : item.valueKind === 'mute' ? [tr('静音'), tr('非静音')][item.value]
      : item.valueKind === 'volume' && item.value <= 100 ? tr('音量 {0}', { 0: item.value }) : '';
  return label || tr('未识别状态值 0x{0}', { 0: item.value.toString(16).toUpperCase().padStart(2, '0') });
}

export function serialTransactionEvidence(item) {
  if (item.protocol !== 'tcl') return [['TX', item.txRecordId], ['RX', item.rxRecordId]];
  return [['TX', item.txRecordId], ['ACK1', item.ackRecordId], [tr('完成'), item.completionRecordId],
    [item.resultBytes === undefined ? 'RX' : 'ACK2', item.completionRecordId === item.rxRecordId ? 0 : item.rxRecordId]]
    .filter(([label, id]) => label === 'TX' || id);
}
