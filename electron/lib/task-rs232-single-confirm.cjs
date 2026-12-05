const { createHash } = require('node:crypto');
const { tr } = require('./localization.cjs');

async function confirmSingleRs232Commands({ commands, connection, ask, isCurrent }) {
  const protectedCommands = commands.filter(command => command.singleOnly && !command.receiveOnly);
  for (const command of protectedCommands) {
    if (!isCurrent() || command.attempts !== 1 || !/^(?:[a-f0-9]{2}){5,16384}$/i.test(command.hex || '')) return 'changed';
    const bytes = Buffer.from(command.hex, 'hex');
    const prefix = bytes.subarray(0, 48).toString('hex').toUpperCase().match(/../g).join(' ');
    const fingerprint = bytes.length > 48 ? `\nSHA-256: ${createHash('sha256').update(bytes).digest('hex')}` : '';
    const answer = await ask({
      type: 'warning', title: tr('单独确认 RS232 指令'),
      message: tr('确认执行「{0}」？', { 0: command.title }),
      detail: [tr('串口：{0} · {1} 波特', { 0: connection.path, 1: connection.baudRate }),
        tr('此指令可能改变设备状态或数据。本次仅发送一次；取消将不启动任务。'),
        tr('发送内容（{0} 字节）：', { 0: bytes.length }), `TX: ${prefix}${bytes.length > 48 ? ' …' : ''}${fingerprint}`].join('\n'),
      buttons: [tr('取消'), tr('确认单次发送')], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (!isCurrent()) return 'changed';
    if (answer?.response !== 1) return 'cancelled';
  }
  return 'confirmed';
}

module.exports = { confirmSingleRs232Commands };
