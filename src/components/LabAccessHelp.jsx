import { tr, useLocale } from '../shared/i18n.js';

export default function LabAccessHelp() {
  useLocale();
  return <section className="min-w-0 space-y-3 rounded-xl border border-current/10 p-3 text-xs leading-5">
    <p>{tr('管理端汇总工位状态和测试结果。执行端在测试电脑上运行任务，同步结果摘要。')}</p>
    <ol className="list-decimal space-y-2 pl-5 marker:text-emerald-500">
      <li>{tr('管理电脑 A 和测试电脑 B 接入同一局域网。A 点击“创建管理端”，把配对码告诉 B。')}</li>
      <li>{tr('B 点击“加入管理端”，选择 A 和本机工位，输入配对码。找不到 A 时可手动填写 A 显示的地址。双方核对配对标识，一致后由 A 同意。')}</li>
      <li>{tr('B 可在首次加入时勾选自动运行，或在配对后开启。A 下发已授权的普通脚本后，B 预检通过即运行；资源忙时自动排队。')}</li>
      <li>{tr('变更脚本后需在 B 更新授权。未授权或高风险任务请在 B 的“工位预约与队列”中核对。')}</li>
    </ol>
  </section>;
}
