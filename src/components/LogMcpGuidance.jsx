import { useId, useState } from 'react';
import { Copy } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import SelectMenu from './SelectMenu.jsx';
import './WorkbenchTabs.css';

const configFor = (tab, url) => {
  if (tab === 'claude') return `claude mcp add --transport http android-log-analyzer ${url}`;
  if (tab === 'codex') return `[mcp_servers.android-log-analyzer]\nurl = "${url}"`;
  return JSON.stringify({ mcpServers: { 'Android Log Analyzer MCP': { url } } }, null, 2);
};

export default function LogMcpGuidance({ port, running, isDark, configTab, onConfigTab, scopes, tools }) {
  useLocale();
  const [copyStatus, setCopyStatus] = useState(null);
  const [scope, setScope] = useState('review');
  const scopeId = useId();
  const url = `http://127.0.0.1:${port}/mcp?scope=${scope}`;
  const config = configFor(configTab, url);
  const configTabs = [{ id: 'trae', label: tr('Trae / Cursor 配置') }, { id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }];
  const accent = isDark ? 'text-cyan-300' : 'text-cyan-700';
  function copyButton(key, value, label, accessibleLabel = label) {
    const copyText = copyStatus?.key === key ? (copyStatus.ok ? tr('已复制') : tr('复制失败')) : label;
    return <button type="button" className="wb-btn wb-compact" aria-label={accessibleLabel} onClick={async () => {
      try {
        await navigator.clipboard.writeText(value);
        setCopyStatus({ key, ok: true });
      } catch { setCopyStatus({ key, ok: false }); }
    }}>
      <Copy size={12} aria-hidden="true" />{copyText}
    </button>;
  }
  const topics = [
    ['panel', tr('协议应答复核'), 'protocol_panel_review', tr('RS232 或 IP Control 面板中需保留已关联的事务。'),
      tr('只调用一次 protocol_panel_review({"medium":"rs232","limit":1})。根据该条面板记录解释 TX、ACK、最终回包、期望、实测和判定；无记录或证据不足就直接说明并停止。不查询压测、日志、证据包或协议目录，不重新发指令。')],
    ['runs', tr('压测结果与失败轮次'), 'test_run_review → protocol_transaction_review → evidence_context', tr('需要已结束并保存的运行；默认取最近一次，也可通过 taskId 指定。'),
      tr('从 test_run_review({"limit":5}) 开始，概括最近一次压测的总轮次、失败和中断。只在确需核对时，用返回的引用查看一条关键失败步骤。无报告就停止；不查面板或日志、不重跑。')],
    ['evidence', tr('离线故障时间线'), 'evidence_timeline → evidence_event_context', tr('先在产物中心打开证据包并保持打开。'),
      tr('先调用 evidence_timeline({"limit":5})。若有首个异常，用返回的 packageRef 和 firstAnomalyRef（作为 eventRef）调用一次 evidence_event_context。标明缺失或未对齐的材料；没有包或异常就停止，不查其他来源。')],
    ['draft', tr('测试草案与工位预检'), 'protocol_catalog_search → test_draft_prepare → station_preflight', tr('补充参数表后发给 Agent；准备好的草案在任务库的新建菜单中载入。'),
      tr('先用 protocol_catalog_search 按我的参数表搜索具体命令，limit 设为 5。匹配明确后调用 test_draft_prepare，再用 draftRef 调用 station_preflight。缺参数就询问，不猜测、不发送指令、不运行测试。')],
    ['logs', tr('日志查询（只读）'), 'log_stats → log_filter', tr('使用日志助手已加载的日志，不启动抓取。'),
      tr('先调用 log_stats({"source":"realtime","filter":{"minLevel":"E"}})。有匹配时按同一来源和条件用 log_filter 取最多 20 条，概括主要问题。无匹配就停止；不启动抓取或 AI 分析，不查询其他来源。')],
    ['firmware', tr('固件刷机'), 'firmware_status', tr('读取 RK、MTK 的预检和进度，以及工位上可用的刷机方案。不启动任务；完整工具范围仅支持查询刷机状态。'),
      tr('只调用一次 firmware_status({})，说明 RK 和 MTK 各自的准备情况、当前阶段和下一步。只读状态，不轮询、不开始刷机；写入完成不等于已验证开机。')],
  ];
  const visibleTopics = topics.filter(([id]) => scope === 'full' || id === scope);
  if (scope === 'review' || scope === 'full') visibleTopics.unshift([
    'review', tr('一次复核本次问题'), 'workbench_review',
    tr('只读留存的测试、面板、离线证据或日志摘要。指定来源与轮次；有多个候选时先澄清。'),
    tr('只调用一次 workbench_review({"area":"run","round":37})，解释失败步骤、期望与实测。ACK 不当作最终回包。缺证或多个候选就停下询问，不查其他来源，不操作设备。'),
  ]);
  const visibleTools = tools.filter(tool => scopes[scope]?.includes(tool.name));
  if (scope === 'firmware') visibleTopics.push(
    ['firmware-prepare', tr('按路径准备固件草案'), 'firmware_prepare',
      tr('支持本机固件目录或入口文件；只预检和计算摘要，不登记、不刷机。按已读字节显示进度，未变化的固件可复用本次服务近期生成的草案摘要。MTK 格式化后下载会清除设备数据，需管理员批准并逐次确认。'),
      tr('用我提供的本机路径和平台调用 firmware_prepare，参数为 path 和 platform。有多个入口时先问我。如果返回 hashing，直接在同一连接用 draftRef 查询；默认最多等 15 秒，完成即返回。仍在校验就继续用同一引用，不要执行终端等待命令或重复提交路径。按已读字节说明进度；就绪后展示 profileDraft，区分 desktopProfileModes 和 unattendedMcpModes。modeRestrictions 是执行条件，不是固件限制；不要自行改用其他模式、登记或调用 firmware_flash。若失败，请说明原因。')],
    ['firmware-start', tr('发起单机刷机'), 'firmware_status → firmware_flash → firmware_status',
      tr('需由管理员一次性配置工位执行器、可信固件、目标设备和模式；桌面选包不能代替工位登记。MTK 格式化方案须设置 allowDataErase: true，每次提交须明确确认擦除。每轮只接一台设备，按提示断电、上电，不换 USB 口。'),
      tr('仅在我明确要求刷机时，调用 firmware_status({}) 获取工位已登记的刷机方案。工位未就绪或无法唯一确定匹配方案时停止并说明原因，不要让我到桌面选包。找到匹配方案后，无需再生成草案。仅当我明确同意本次格式化擦除时，才可向已批准的 format-all-download 方案传入 confirmDataErase: true；其他模式不传此字段，也不要代我换模式。用 profileId 和本次 UUID requestId 调用 firmware_flash 一次，之后用 firmware_status 查询断电、上电提示。提交超时先查状态，不要换 requestId 重发。写入完成不等于已验证开机。')],
  );
  return <>
    <section className="space-y-3 rounded-xl border border-current/15 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold">{tr('本机 MCP 服务')}</h3>
        <span className={`rounded-full px-2 py-1 text-xs ${running ? 'bg-emerald-500/15 ' + (isDark ? 'text-emerald-300' : 'text-emerald-700') : 'bg-current/10'}`}>
          {running ? tr('服务运行中') : tr('未启用')}
        </span>
      </div>
      {!running && <p className="text-xs leading-5">{tr('服务未启用。查看或复制配置不会启动服务。')}</p>}
      <p className="text-xs leading-5 opacity-80">{tr('客户端只配置这个本机地址，无需密钥或配对。开启服务后，本机客户端可读取留存的测试报文或当前打开的证据；外部 Agent 可能使用云模型。')}</p>
      <div className="space-y-2 border-t border-current/10 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
          <label htmlFor={scopeId}>{tr('工具范围')}</label>
          <SelectMenu compact id={scopeId} ariaLabel={tr('工具范围')} accent="cyan" isDark={isDark} className="w-52 max-w-full"
            value={scope} onChange={value => { setScope(value); setCopyStatus(null); }}
            options={[{value:'review', label:tr('只读复核（推荐）')}, ...topics.map(([value, label]) => ({ value, label })), {value:'full', label:tr('完整工具')}]} />
        </div>
        <p className="text-xs leading-5 opacity-80">{tr('只做一类任务时，选择对应范围以减少 Agent 看到的工具。替换客户端原有地址，不要同时保留完整配置；修改后重新连接。')}</p>
        <p className="text-xs leading-5 text-amber-600">{tr('旧地址 /mcp 仍使用完整工具。范围仅限制对应地址与会话，不是本机访问凭据。刷机需要单独的固件范围。')}</p>
        <details className="rounded-lg bg-current/[.04] px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium">{tr('可见数据与工具（{0}）',{0:visibleTools.length})}</summary>
          <dl className="mt-2 max-h-64 space-y-2 overflow-auto break-words leading-5">
            {visibleTools.map(tool => <div key={tool.name}><dt className={'font-mono '+accent}>{tool.name}</dt><dd>{tool.description}</dd></div>)}
          </dl>
        </details>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <code className={`select-all break-all text-sm ${accent}`}>{url}</code>
          {copyButton('url', url, tr('复制地址'))}
        </div>
      </div>
      <div className="space-y-2 border-t border-current/10 pt-3">
        <h4 className="text-xs font-semibold">{tr('配置方法')}</h4>
        <div className="workbench-tabs" data-dark={isDark} role="group" aria-label={tr('配置方法')}>
          {configTabs.map(tab => <button type="button" key={tab.id} aria-pressed={configTab === tab.id}
            onClick={() => { onConfigTab(tab.id); setCopyStatus(null); }}>{tab.label}</button>)}
        </div>
        <p className="text-xs leading-5 opacity-80">{configTab === 'codex' ? tr('配置文件：~/.codex/config.toml')
          : configTab === 'claude' ? tr('在终端执行下面的命令。') : tr('把下面的条目加到客户端的 MCP 配置。')}</p>
        <pre className="select-text whitespace-pre-wrap break-all rounded-lg bg-slate-900 p-3 text-xs text-emerald-300">{config}</pre>
        {copyButton('config', config, tr('复制配置'))}
      </div>
    </section>
    <section aria-label={tr('Agent 工作流')} className="space-y-3">
      <h3 className="text-sm font-bold">{tr('Agent 工作流')}</h3>
      <p className="text-xs leading-5 opacity-80">{tr('客户端接入后，把下面的示例发给 Agent。')}</p>
      {visibleTopics.map(([id, title, tools, note, example]) => <article key={id} className="space-y-2 rounded-xl border border-current/15 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold">{title}</h4>{copyButton(tools, example, tr('复制示例'), tr('复制示例：{0}', { 0: title }))}
        </div>
        <p className="text-xs leading-5 opacity-80">{note}</p>
        <p className="select-text rounded-lg bg-current/[.04] px-3 py-2 text-xs leading-5">{example}</p>
        <code className="block select-text break-words text-[11px] opacity-75">{tools}</code>
      </article>)}
    </section>
    <span role="status" className="sr-only">{copyStatus && (copyStatus.ok ? tr('已复制') : tr('复制失败，请手动选择内容复制'))}</span>
  </>;
}
