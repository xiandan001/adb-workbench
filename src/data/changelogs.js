import { tr } from '../shared/i18n.js';
// 版本更新说明（changelog）- 每次发版时在这里添加对应版本的更新内容
// 格式：{ title, date, items: [{ type: 'feature'|'fix'|'improve', text }] }
// type 对应不同颜色标签：feature(绿色新增) fix(红色修复) improve(蓝色优化)
const CHANGELOGS = {
  '6.1.3': {
    title: 'v6.1.3',
    date: '2026-12-28',
    items: [
      { type: 'feature', get text() { return tr('AI 日志助手新增日志库和问题时间线，单击日志即可查看原文与上下文，支持按场景筛选和对比复测结果。'); } },
      { type: 'feature', get text() { return tr('开发调试支持切换 Git 分支、手动拉取代码，并可在批量编译方案中设置构建前拉取一次。'); } },
      { type: 'feature', get text() { return tr('产物中心支持批量上传 APK 到 SVN 并发布到 FSCP，可清理构建历史和本地产物。'); } },
      { type: 'improve', get text() { return tr('构建时可查看当前任务和耗时，失败后可复制脱敏错误、定位源码并重试。'); } },
      { type: 'improve', get text() { return tr('Wi-Fi ADB 支持在应用重启或连接中断后尝试恢复近期在线的设备，手动断开的设备不会自动重连。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '6.1.2': {
    title: 'v6.1.2',
    date: '2026-12-23',
    items: [
      { type: 'feature', get text() { return tr('新增更新后自动恢复 Wi-Fi ADB 连接，支持多台设备和自定义端口。恢复成功后，设备列表会自动刷新。'); } },
      { type: 'improve', get text() { return tr('只尝试恢复更新前在线的设备，不会重连已手动断开的设备，也不会自动续跑投屏或测试任务。'); } },
      { type: 'improve', get text() { return tr('首次从旧版升级到 6.1.2 时，可能仍需手动连接一次。从 6.1.2 开始，更新前的连接记录会在本机加密保存，有效期为 30 分钟。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '6.1.1': {
    title: 'v6.1.1',
    date: '2026-12-23',
    items: [
      { type: 'feature', get text() { return tr('Android 投屏失败后，可在设备卡片上一键检查设备连接、文件传输和临时目录权限，按提示处理后直接重试。'); } },
      { type: 'improve', get text() { return tr('投屏前自动检查 ADB 文件传输。遇到可恢复的传输中断时，仅对当前设备自动重试一次，并保留已知可用的无声模式。'); } },
      { type: 'improve', get text() { return tr('更换 RK 或 MTK 固件后，首次点击“准备上电自动刷机”即可自动复核失效的文件信息。检测到固件被替换或依赖变化时仍会停止准备。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '6.1.0': {
    title: 'v6.1.0',
    date: '2026-12-23',
    items: [
      { type: 'feature', get text() { return tr('测试中心新增流程画布，支持拖动连线、框选、复制粘贴节点和整个循环，以及撤销和重做。'); } },
      { type: 'feature', get text() { return tr('新增可视化循环节点，可按次数、时长或条件执行，支持 RS232 和 IP Control，可查看循环进度并定位失败步骤。'); } },
      { type: 'feature', get text() { return tr('可直接在设备画面上录制点击、长按、直线和曲线滑动，并在任务中回放。'); } },
      { type: 'feature', get text() { return tr('串口调试、串口终端和 IP Control 支持多会话切换、自动重连和定时发送。'); } },
      { type: 'feature', get text() { return tr('可按 HEX、文本或命令查找收发记录，查看关联响应，并将支持的记录转为复测任务草稿。'); } },
      { type: 'feature', get text() { return tr('性能监控可同步保留最近 15 分钟的设备日志，选择采样点即可查看附近的日志。'); } },
      { type: 'feature', get text() { return tr('AI 工具支持收藏和排序供应商、快速切换本应用模型及低额度提醒。'); } },
      { type: 'feature', get text() { return tr('可拖入项目目录自动识别项目信息，为不同项目单独配置启动工具和模型。'); } },
      { type: 'feature', get text() { return tr('支持全文搜索本机会话，在支持的命令行工具中继续会话，按日期或模型查看用量并估算费用。'); } },
      { type: 'improve', get text() { return tr('固件刷机支持清除当前选择、逐条移除或一键清空最近记录，不会删除本地固件文件。'); } },
      { type: 'improve', get text() { return tr('MTK 刷机失败后可查看最后的分区进度；上次结果不明确时，可在刷机页核对后重新准备。'); } },
      { type: 'improve', get text() { return tr('调整质量中心、任务库、运行记录、问题排查和 Perfetto 的布局。'); } },
      { type: 'improve', get text() { return tr('移除串口调试和 IP Control 的设备模拟功能。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '6.0.0': {
    title: 'v6.0.0',
    date: '2026-12-21',
    items: [
      { type: 'feature', get text() { return tr('新增工作台，可按项目管理问题，关联复现记录、追踪和 AI 对话，记录复测结果并导出交接卡。'); } },
      { type: 'feature', get text() { return tr('工作台支持恢复问题草稿、查看应用性能和安装已签名的本地扩展。'); } },
      { type: 'feature', get text() { return tr('新增独立的开发调试页，可识别 Android 项目、模块和构建变体，从错误堆栈跳转到 IDE 中的源码。'); } },
      { type: 'feature', get text() { return tr('支持搜索并批量编译多个渠道的 APK，逐渠道设置签名，保存编译方案，并可在本机加密记住签名密码。'); } },
      { type: 'feature', get text() { return tr('可后台排队构建、单独重试失败渠道，查看构建历史，对比 APK 版本、签名、权限和资源。'); } },
      { type: 'feature', get text() { return tr('Perfetto 独立页面支持采集、导入和分析大型追踪文件，可查看全部异常及判定原因。'); } },
      { type: 'feature', get text() { return tr('可在时间线上缩放、框选和搜索，结合火焰图与只读 SQL 排查启动、掉帧、ANR、线程阻塞和内存问题。'); } },
      { type: 'feature', get text() { return tr('新增 Android 大屏专项分析，支持排查白板书写和触摸响应，联合采集录屏、日志与性能数据。'); } },
      { type: 'feature', get text() { return tr('Perfetto 支持对比两次追踪、查看版本趋势，按选区追问 AI 或分批分析全部异常。'); } },
      { type: 'improve', get text() { return tr('AI 中心支持对话式排障和生成测试，兼容模型可流式显示回答。最近 50 个对话保存在本机，可搜索、定位和继续追问。'); } },
      { type: 'improve', get text() { return tr('大量材料可一次确认后自动分批分析并汇总，切换页面后可从后台活动查看进度并返回。'); } },
      { type: 'feature', get text() { return tr('新增设备工具，可查看设备健康状态与履历、对比快照、管理环境模板，并在投屏墙查看多台设备。'); } },
      { type: 'improve', get text() { return tr('日志助手支持管理采集会话、添加标记和按选区分析，可在复现记录中对照日志与性能变化。'); } },
      { type: 'improve', get text() { return tr('复现采证支持同步记录日志、录屏和性能，长测黑匣子可保留异常前后的现场。'); } },
      { type: 'feature', get text() { return tr('可通过相机、采集卡和系统截图对照排查黑屏、花屏和画面冻结。'); } },
      { type: 'improve', get text() { return tr('测试中心支持编排和复用步骤、管理工位队列、回放失败轮次，并查看质量趋势和待补测项。'); } },
      { type: 'feature', get text() { return tr('可对比多版固件的测试结果，查看疑似引入问题的版本区间和推荐复测的构建。'); } },
      { type: 'feature', get text() { return tr('局域网内可配对多台测试工位，批量派发任务、跟踪进度，并按授权共享画面和协作排障。'); } },
      { type: 'feature', get text() { return tr('现场助手支持离线导入现场材料；团队可在授权后共享已验证的排障案例。'); } },
      { type: 'improve', get text() { return tr('固件刷机支持自动识别 RK、MTK 固件，按板卡推荐最近使用的文件。设备断电、未列入设备列表时也可准备上电刷机。'); } },
      { type: 'feature', get text() { return tr('可按台数连续刷机，换机后确认再上电；支持刷后检查启动、ADB 和系统版本，查看刷机历史与失败原因。'); } },
      { type: 'improve', get text() { return tr('设备列表可合并同一设备的 USB 和 Wi-Fi 连接。投屏自动记住可用配置，启动失败时会尝试全局设置。'); } },
      { type: 'improve', get text() { return tr('统一页面页签、表单和进度条样式，调整主题配色与侧边栏。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '5.0.17': {
    title: 'v5.0.17',
    date: '2026-12-15',
    items: [
      { type: 'feature', get text() { return tr('偏好设置新增 12 款应用内鼠标指针，可预览普通、点击、文本输入和禁用样式，也可恢复电脑默认指针。'); } },
      { type: 'feature', get text() { return tr('SSH 工作区支持单独显示或隐藏文件、编辑器和终端面板，并可收藏常用目录和历史命令。'); } },
      { type: 'feature', get text() { return tr('SSH 终端支持回滚和搜索最近 50,000 行，查找时显示当前匹配位置和匹配总数。'); } },
      { type: 'feature', get text() { return tr('SFTP 支持预览 UTF-16、GB18030 等编码的文本，Markdown 文件可切换源码、分屏和预览视图。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '5.0.16': {
    title: 'v5.0.16',
    date: '2026-12-11',
    items: [
      { type: 'feature', get text() { return tr('连接历史支持按设备名称、IP、端口和序列号搜索，会员可查看本机最近 50 条记录。'); } },
      { type: 'feature', get text() { return tr('测试中心支持定位压测失败轮次，查看 RS232 和 IP Control 的指令、期望值与实际回包，并可按失败项复测。'); } },
      { type: 'feature', get text() { return tr('支持将压测明细导出为 Excel，对比两次压测的成功率、失败类型和响应时间。'); } },
      { type: 'feature', get text() { return tr('MCP 支持按轮次复核已保存的压测结果，无需重新操作设备。'); } },
      { type: 'feature', get text() { return tr('AI 中心支持连接 ChatGPT 账户、选择应用使用的模型，并按账户或模型搜索。'); } },
      { type: 'improve', get text() { return tr('Wi-Fi 连接失败时可直接修改密码重试，连接网络 ADB 时会核对目标设备。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '5.0.15': {
    title: 'v5.0.15',
    date: '2026-12-10',
    items: [
      { type: 'feature', get text() { return tr('AI 日志助手中的 MCP 支持复核测试失败轮次和 RS232 / IP Control 回包、查看离线证据时间线，并准备测试草案与工位预检。'); } },
      { type: 'feature', get text() { return tr('MCP 支持指定 RK 和 MTK 固件路径；预检通过后，可准备设备上电自动刷机。'); } },
      { type: 'feature', get text() { return tr('串口支持检测 FTDI 驱动状态，并可安装或重新安装。'); } },
      { type: 'improve', get text() { return tr('串口终端支持查找和匹配计数、Ctrl+A 全选，最多可回滚 50,000 行。'); } },
      { type: 'improve', get text() { return tr('Wi-Fi 管理中的网络 ADB 连接结果改为页内提示，不再弹出确认窗口。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '5.0.14': {
    title: 'v5.0.14',
    date: '2026-12-07',
    items: [
      { type: 'improve', get text() { return tr('AI 日志助手分批显示设备日志，达到显示上限后仍会继续抓取。'); } },
      { type: 'improve', get text() { return tr('日志清理合并为一个按钮，确认后同时清理当前设备的日志缓存和页面显示，可先保存会话。'); } },
      { type: 'improve', get text() { return tr('设备文件支持逐级跳转、刷新和按名称筛选；Wi-Fi 管理会在短暂读取失败后自动重试一次。'); } },
      { type: 'improve', get text() { return tr('RK 更换固件时不再重复校验整包；工具确认写入成功后即显示结果，不再等待设备重启。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
    ],
  },
  '5.0.13': {
    title: 'v5.0.13',
    date: '2026-12-05',
    items: [
      { type: 'feature', get text() { return tr('新增异常前后自动留证和离线故障时间线，可打开证据包定位异常并查看原始记录。'); } },
      { type: 'feature', get text() { return tr('测试中心支持 RS232 协议步骤、动作后读回验收、参数表和 IP Control 只读查询。'); } },
      { type: 'feature', get text() { return tr('新增测试工位档案、运行前目标核对和一键串口自检；回包提示区分未接收、未匹配与最终结果。'); } },
      { type: 'improve', get text() { return tr('长测按全部轮次统计，中断后可查看和导出已记录结果；内置验收保留设备原有日志。'); } },
      { type: 'improve', get text() { return tr('修复连接后可返回原任务逐行核对写入；Wi-Fi 密码错误在输入框下提示。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
    ],
  },
  '5.0.12': {
    title: 'v5.0.12',
    date: '2026-12-02',
    items: [
      { type: 'feature', get text() { return tr('RS232 内置命令支持按回包格式、回显和值域校验；原始收发可查看 PASS / FAIL 和对应 TX 的回包超时。'); } },
      { type: 'feature', get text() { return tr('TCL 和 XBHCMD 自定义命令可配置回包校验；TCL 接收回执与最终结果分开显示。'); } },
      { type: 'improve', get text() { return tr('优化 RS232 和 IP Control 的收发界面；协议面板保留搜索词，常用协议工具直接可用。'); } },
      { type: 'improve', get text() { return tr('简化 AI 工作区和 AI 日志助手布局，优化从诊断证据进入分析、核对发送和失败重试的流程。'); } },
      { type: 'improve', get text() { return tr('Windows 主窗口采用自定义窗口按钮，保留拖动操作和 Windows 11 悬停分屏菜单。'); } },
      { type: 'improve', get text() { return tr('Wi-Fi 管理支持搜索网络；网络 ADB 连接成功提示自动消失，设备卡片移除单独的设备日志入口。'); } },
      { type: 'improve', get text() { return tr('优化刷机初始化和格式化阶段的进度提示，刷机流程不变。'); } },
    ],
  },
  '5.0.11': {
    title: 'v5.0.11',
    date: '2026-11-30',
    items: [
      { type: 'feature', get text() { return tr('设备卡片新增 Wi-Fi 管理：查看附近网络和信号强度，USB ADB 支持开关、扫描和连接 Wi-Fi。'); } },
      { type: 'feature', get text() { return tr('可复用设备上已保存的 Wi-Fi 配置，无需再次输入密码；无线 ADB 可查看 Wi-Fi 信息。'); } },
      { type: 'feature', get text() { return tr('已连接的 Wi-Fi 可查看 IP、网关、DNS 和链路速率；IPv4 支持一键连接网络 ADB，并弹窗显示结果。'); } },
    ],
  },
  '5.0.10': {
    title: 'v5.0.10',
    date: '2026-11-30',
    items: [
      { type: 'improve', get text() { return tr('IP Control 采用左发右收布局，可切换协议应答台、原始收发和命令响应。'); } },
      { type: 'feature', get text() { return tr('IP Control 支持 TCP Client、TCP Server 和 UDP 的已识别 TCL 命令应答匹配，可定位对应的原始记录。'); } },
      { type: 'improve', get text() { return tr('优化安装器自定义安装页的按钮和勾选说明，提升黑色背景下的可读性。'); } },
    ],
  },
  '5.0.9': {
    title: 'v5.0.9',
    date: '2026-11-30',
    items: [
      { type: 'improve', get text() { return tr('后台设备探测失败时静默重试并保留原设备选择；手动刷新失败时仍会提供环境自检入口。'); } },
    ],
  },
  '5.0.8': {
    title: 'v5.0.8',
    date: '2026-11-30',
    items: [
      { type: 'improve', get text() { return tr('Windows 主窗口标题栏跟随界面主题，保留原生窗口按钮和拖动操作。'); } },
      { type: 'fix', get text() { return tr('修复开启「减少动态效果」后标题栏颜色无法及时跟随主题切换的问题。'); } },
    ],
  },
  '5.0.7': {
    title: 'v5.0.7',
    date: '2026-11-27',
    items: [
      { type: 'improve', get text() { return tr('任务中心分为任务库和运行记录，支持快捷运行、就地编辑录制步骤和定位失败步骤。'); } },
      { type: 'improve', get text() { return tr('AI 工作区支持定位缺项，并明确证据材料和应用专项检查的填写要求。'); } },
      { type: 'improve', get text() { return tr('优化质量中心和 AI 工具管理的必填提示，明确应用选择和密钥更换条件。'); } },
    ],
  },
  '5.0.6': {
    title: 'v5.0.6',
    date: '2026-11-27',
    items: [
      { type: 'improve', get text() { return tr('偏好设置不再显示设备探测提示，顶部分类栏不再遮挡其他提示。'); } },
      { type: 'improve', get text() { return tr('优化折叠侧栏的顶部按钮和底部间距，后台活动空闲时只显示图标。'); } },
    ],
  },
  '5.0.5': {
    title: 'v5.0.5',
    date: '2026-11-27',
    items: [
      { type: 'improve', get text() { return tr('恢复展开侧栏的字号和间距，并统一展开与折叠时的图标大小、导航行高和行间距。'); } },
    ],
  },
  '5.0.4': {
    title: 'v5.0.4',
    date: '2026-11-27',
    items: [
      { type: 'feature', get text() { return tr('新增测试中心、诊断中心和 AI 中心，通过顶部标签切换功能，并记住各中心上次打开的标签。'); } },
      { type: 'improve', get text() { return tr('左侧导航支持紧凑和图标两种模式，重启后恢复上次状态。'); } },
    ],
  },
  '5.0.3': {
    title: 'v5.0.3',
    date: '2026-11-26',
    items: [
      { type: 'feature', get text() { return tr('性能监控新增异常时间线，可从 CPU、FPS 和告警查看同设备附近日志；日志支持临时查看被筛选隐藏的证据。'); } },
      { type: 'feature', get text() { return tr('RS232 新增协议应答台，同页查看原始收发与 TCL 应答状态，并可定位原始字节。'); } },
      { type: 'feature', get text() { return tr('任务中心新增多设备结果矩阵，支持仅看异常，并查看对应步骤的截图、错误和日志。'); } },
      { type: 'improve', get text() { return tr('设备卡片移除固件刷机快捷入口，独立刷机页面保留。'); } },
    ],
  },
  '5.0.2': {
    title: 'v5.0.2',
    date: '2026-11-26',
    items: [
      { type: 'feature', get text() { return tr('MTK 支持单设备上电自动刷机，无需预先识别端口或登记设备。'); } },
      { type: 'improve', get text() { return tr('MTK 选择 XML 后可快速完成预检，应用内确认一次即可准备刷机。'); } },
      { type: 'feature', get text() { return tr('RK 未登记设备可在上电识别后，直接在应用内选择并刷机。'); } },
      { type: 'improve', get text() { return tr('更换 RK 或 MTK 固件后会重新检查，不沿用上一次的核对结果。'); } },
      { type: 'improve', get text() { return tr('优化安装器的语言选择界面。'); } },
    ],
  },
  '5.0.1': {
    title: 'v5.0.1',
    date: '2026-11-25',
    items: [
      { type: 'feature', get text() { return tr('RS232 命令支持为单字节参数添加、编辑和删除下拉选项，可自定义名称及 HEX 值。'); } },
      { type: 'improve', get text() { return tr('RS232 协议搜索支持一键清空，并优化长帧 HEX 数据输入布局。'); } },
    ],
  },
  '5.0.0': {
    title: 'v5.0.0',
    date: '2026-11-25',
    items: [
      { type: 'feature', get text() { return tr('偏好设置新增「软件」「法律」「版本」顶部分类。'); } },
    ],
  },
  '4.9.9': {
    title: 'v4.9.9',
    date: '2026-11-25',
    items: [
      { type: 'improve', get text() { return tr('AI 日志依据可定位到原始日志。'); } },
      { type: 'improve', get text() { return tr('Android 任务录制支持长按、直线滑动和曲线滑动。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.9.8': {
    title: 'v4.9.8',
    date: '2026-11-25',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.9.7': {
    title: 'v4.9.7',
    date: '2026-11-25',
    items: [
      { type: 'feature', get text() { return tr('新增 TCL 厂测协议：支持生成 HEX 和查看设备应答示例。'); } },
      { type: 'feature', get text() { return tr('手动输入 TCL 短帧时可自动补齐 CRC。'); } },
    ],
  },
  '4.9.6': {
    title: 'v4.9.6',
    date: '2026-11-25',
    items: [
      { type: 'improve', get text() { return tr('刷机页可恢复上次固件，并显示写入进度。'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.9.5': {
    title: 'v4.9.5',
    date: '2026-11-25',
    items: [
      { type: 'improve', get text() { return tr('MTK 写入固件后立即显示成功。'); } },
      { type: 'improve', get text() { return tr('RK 可在应用内准备直刷工具。'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.9.4': {
    title: 'v4.9.4',
    date: '2026-11-24',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.9.3': {
    title: 'v4.9.3',
    date: '2026-11-24',
    items: [
      { type: 'improve', get text() { return tr('刷机提前检查设备和工具，并显示固件准备进度。'); } },
      { type: 'feature', get text() { return tr('MTK 和 RK 可登记 USB 目标后按冷启动流程刷机。'); } },
      { type: 'improve', get text() { return tr('固件或设备与所选刷机平台不匹配时阻止写入。'); } },
    ],
  },
  '4.9.2': {
    title: 'v4.9.2',
    date: '2026-11-24',
    items: [
      { type: 'feature', get text() { return tr('MTK 应用内直刷支持仅下载、固件升级和格式化后下载。'); } },
      { type: 'improve', get text() { return tr('MTK 可使用已保存的 USB 目标先等待，再接 Touch 线并给设备重新上电。'); } },
      { type: 'improve', get text() { return tr('固件升级和格式化后下载已完成软件回归，尚未进行真机写入验收。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.9.1': {
    title: 'v4.9.1',
    date: '2026-11-24',
    items: [
      { type: 'feature', get text() { return tr('新增应用内固件刷机，支持已验证的 RK 整包升级和 MTK 仅下载。'); } },
      { type: 'improve', get text() { return tr('固件刷机支持重新安装驱动，并分别显示写入结果和开机验证。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.9.0': {
    title: 'v4.9.0',
    date: '2026-11-24',
    items: [
      { type: 'improve', get text() { return tr('固件刷机支持启动时检测驱动、选择已签名的本机驱动包和按需打开厂商工具。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.8.8': {
    title: 'v4.8.8',
    date: '2026-11-24',
    items: [
      { type: 'feature', get text() { return tr('新增固件刷机工作区，支持 RK 和 MTK 驱动检测与安装、固件预检及厂商工具启动。'); } },
    ],
  },
  '4.8.7': {
    title: 'v4.8.7',
    date: '2026-11-24',
    items: [
      { type: 'feature', get text() { return tr('旧排查报告可复用本机已有证据生成或重试 AI 总结，支持仅有 Markdown 的报告。'); } },
      { type: 'improve', get text() { return tr('优化 AI 工作区布局，常用输入、发送预览与结果更容易找到。'); } },
    ],
  },
  '4.8.6': {
    title: 'v4.8.6',
    date: '2026-11-24',
    items: [
      { type: 'improve', get text() { return tr('会员激活按当前功能核对权限，并保留原有授权权益。'); } },
      { type: 'improve', get text() { return tr('设备探测超时时保留当前设备，避免误判离线和自动切换。'); } },
      { type: 'feature', get text() { return tr('排查报告先保存，之后可单独生成或重试 AI 总结，无需重新采集。'); } },
    ],
  },
  '4.8.5': {
    title: 'v4.8.5',
    date: '2026-11-20',
    items: [
      { type: 'improve', get text() { return tr('会员中心支持直接粘贴激活码，权益对比默认显示差异。'); } },
      { type: 'improve', get text() { return tr('从功能入口进入会员中心后，激活或取消均可返回原设备和任务，并保留已填内容。'); } },
    ],
  },
  '4.8.4': {
    title: 'v4.8.4',
    date: '2026-11-18',
    items: [
      { type: 'feature', get text() { return tr('IP Control 支持保存和清空当前网络会话的收发记录。'); } },
    ],
  },
  '4.8.3': {
    title: 'v4.8.3',
    date: '2026-11-18',
    items: [
      { type: 'feature', get text() { return tr('IP Control 支持准备 AI 分析，点击收发记录可查看并复制完整 HEX。'); } },
      { type: 'improve', get text() { return tr('后台活动显示网络连接，点击连接状态可进入对应工作区。'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.8.2': {
    title: 'v4.8.2',
    date: '2026-11-18',
    items: [
      { type: 'feature', get text() { return tr('RS232 新增 IP Control：支持 TCP 客户端、TCP 服务端和 UDP，记住各模式地址，以十六进制收发数据。'); } },
      { type: 'feature', get text() { return tr('从连接历史可按原网络模式再次连接。'); } },
      { type: 'feature', get text() { return tr('IP Control 支持独立的常用命令与发送历史。'); } },
      { type: 'improve', get text() { return tr('设备列表的连接历史支持单条删除，点击连接会返回设备主页。'); } },
    ],
  },
  '4.8.1': {
    title: 'v4.8.1',
    date: '2026-11-18',
    items: [
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.8.0': {
    title: 'v4.8.0',
    date: '2026-11-18',
    items: [
      { type: 'feature', get text() { return tr('新增全局诊断记录入口，可跨页面查看记录状态并停止导出。'); } },
      { type: 'improve', get text() { return tr('连接和投屏状态支持就地查看、重试及安全配置记忆。'); } },
      { type: 'feature', get text() { return tr('RS232 协议支持操作记忆和常用查询响应关联，保留完整原始收发记录。'); } },
      { type: 'feature', get text() { return tr('AI 材料预算更直观，验证案例可带入可靠采集信息，减少重复填写。'); } },
      { type: 'feature', get text() { return tr('新增日志专注模式，退出后恢复原布局。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.31': {
    title: 'v4.7.31',
    date: '2026-11-17',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('AI 上下文本地准备和预览支持 20 MiB，大内容按请求能力分批确认发送，保留完整原文。'); } },
      { type: 'improve', get text() { return tr('日志信息和连接方案支持折叠记忆，RS232 命令分类支持选择及新增，协议入口更醒目。'); } },
      { type: 'feature', get text() { return tr('后台活动支持移除单条或全部已结束记录，返回设备列表时自动刷新。'); } },
      { type: 'feature', get text() { return tr('包含代码消息、错误堆栈、操作结果和允许的工具文本输出；不记录画面、输入值、二进制流或完整 AI 请求。'); } },
      { type: 'improve', get text() { return tr('随安装包更新 scrcpy 至 5.0.1。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.30': {
    title: 'v4.7.30',
    date: '2026-11-17',
    items: [
      { type: 'feature', get text() { return tr('新增 RS232 协议面板，支持参数生成、命令编辑及本机保存，填入后仍需手动发送。'); } },
      { type: 'fix', get text() { return tr('修复普通退出应用时意外关闭共享 ADB 服务并断开网络连接的问题。'); } },
      { type: 'improve', get text() { return tr('优化日志对话的范围摘要、分析状态和输入交互，取消或失败时保留补充要求。'); } },
      { type: 'improve', get text() { return tr('移除科技未来主题，旧内置主题设置兼容中性深色，不覆盖自定义主题。'); } },
    ],
  },
  '4.7.29': {
    title: 'v4.7.29',
    date: '2026-11-17',
    items: [
      { type: 'feature', get text() { return tr('新增中性深色主题，可在外观设置中切换。'); } },
      { type: 'improve', get text() { return tr('日志分析范围说明和 AI 发送用量支持折叠并记住状态。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.28': {
    title: 'v4.7.28',
    date: '2026-11-17',
    items: [
      { type: 'feature', get text() { return tr('日志支持渐进导入、可选本机归档和采集中保存快照。'); } },
      { type: 'feature', get text() { return tr('新增日志问题聚合、时间窗口、会话对比与问题包导出。'); } },
      { type: 'improve', get text() { return tr('日志筛选、阅读与内置 AI 分析可在当前窗口连贯完成。'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.27': {
    title: 'v4.7.27',
    date: '2026-11-16',
    items: [
      { type: 'feature', get text() { return tr('新增跨页面设备与应用选择、最近工作集快速恢复和已保存测试直接运行。'); } },
      { type: 'feature', get text() { return tr('应用选择、AI 检查选项和产物筛选支持本机记忆及备份恢复。'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.26': {
    title: 'v4.7.26',
    date: '2026-11-13',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.25': {
    title: 'v4.7.25',
    date: '2026-11-13',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.24': {
    title: 'v4.7.24',
    date: '2026-11-13',
    items: [
      { type: 'improve', get text() { return tr('已下载更新后仍可检查并自动下载更新版本。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.23': {
    title: 'v4.7.23',
    date: '2026-11-13',
    items: [
      { type: 'improve', get text() { return tr('安装期间新增自定义等待提示，安装完成后可重新打开应用。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.22': {
    title: 'v4.7.22',
    date: '2026-11-13',
    items: [
      { type: 'improve', get text() { return tr('设备列表的常用设备提示和视图切换统一靠右显示。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.21': {
    title: 'v4.7.21',
    date: '2026-11-13',
    items: [
      { type: 'feature', get text() { return tr('新增调试工作集和跨页证据篮，配置与脱敏材料可在本机持久保存。'); } },
      { type: 'improve', get text() { return tr('AI 测试草案支持原地编辑，常用连接、采证配置和结果交付操作更连贯。'); } },
      { type: 'improve', get text() { return tr('设备终端切页保留现场，新增可选紧凑视图与统一活动入口。'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.20': {
    title: 'v4.7.20',
    date: '2026-11-12',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
    ],
  },
  '4.7.19': {
    title: 'v4.7.19',
    date: '2026-11-11',
    items: [
      { type: 'feature', get text() { return tr('快捷操作支持仅保存当前设备、恢复共用配置，并随备份持久保存。'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.18': {
    title: 'v4.7.18',
    date: '2026-11-11',
    items: [
      { type: 'feature', get text() { return tr('Android 默认快捷操作新增童锁解锁，音量和白板可在系统操作中选择。'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.17': {
    title: 'v4.7.17',
    date: '2026-11-11',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.16': {
    title: 'v4.7.16',
    date: '2026-11-11',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.15': {
    title: 'v4.7.15',
    date: '2026-11-10',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('应用日志支持记录投屏控制阶段、结果与失败原因'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.14': {
    title: 'v4.7.14',
    date: '2026-11-10',
    items: [
      { type: 'feature', get text() { return tr('新增全局应用日志，支持开始记录、停止并导出，单次上限 20 MiB'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.13': {
    title: 'v4.7.13',
    date: '2026-11-10',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('鸿蒙终端提供原生快捷命令，默认以应用管理替代电源切换。'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.12': {
    title: 'v4.7.12',
    date: '2026-11-09',
    items: [
      { type: 'feature', get text() { return tr('新增鸿蒙 / OpenHarmony 设备接入，自动识别 ADB 与 HDC，安装包内置 HDC 工具'); } },
      { type: 'feature', get text() { return tr('鸿蒙设备支持 HiLog、应用管理、HAP/HSP 安装、截图与文件传输'); } },
      { type: 'feature', get text() { return tr('AI 排障、测试任务与性能采样支持鸿蒙设备，按系统能力显示可用操作'); } },
      { type: 'improve', get text() { return tr('设备连接、终端历史及测试记录按设备平台分别保存'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.11': {
    title: 'v4.7.11',
    date: '2026-11-06',
    items: [
      { type: 'improve', get text() { return tr('AI 工作区简化操作，支持上下文复用、结果优先展示及下一步验证'); } },
      { type: 'feature', get text() { return tr('新增统一搜索，可直达功能、设置、报告和运行记录'); } },
      { type: 'feature', get text() { return tr('新增串口连接方案与 SSH 会话就地重连'); } },
      { type: 'feature', get text() { return tr('复现采证支持查看问题标记附近的日志与性能'); } },
      { type: 'improve', get text() { return tr('失败设备复跑支持与原运行对比，报告可返回对应记录'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.10': {
    title: 'v4.7.10',
    date: '2026-10-28',
    items: [
      { type: 'feature', get text() { return tr('设备卡片新增设备日志快捷入口'); } },
      { type: 'improve', get text() { return tr('精简常用工具，移除固定音量按钮，音量操作可通过自定义快捷操作配置'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.9': {
    title: 'v4.7.9',
    date: '2026-10-28',
    items: [
      { type: 'feature', get text() { return tr('新增复现采证会话，统一保存录屏、日志、性能及选定终端证据'); } },
      { type: 'feature', get text() { return tr('支持在日志、终端、错误和运行结果旁直接准备 AI 分析'); } },
      { type: 'feature', get text() { return tr('新增应用专项排障与本地已验证案例库'); } },
      { type: 'feature', get text() { return tr('AI 测试可引用已选控件，支持失败设备安全复跑与结果回流'); } },
      { type: 'improve', get text() { return tr('统一内置 AI 发送预览、脱敏、取消及用量提示'); } },
      { type: 'improve', get text() { return tr('质量验证草稿按设备保留，后台活动集中查看'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
    ],
  },
  '4.7.8': {
    title: 'v4.7.8',
    date: '2026-10-26',
    items: [
      { type: 'feature', get text() { return tr('新增与安装器一致的自定义卸载界面，支持五种语言'); } },
      { type: 'feature', get text() { return tr('AI 工作区支持证据筛选、分析历史与报告导出'); } },
      { type: 'feature', get text() { return tr('支持连续追问、基于分析结论生成回归测试任务'); } },
      { type: 'feature', get text() { return tr('新增日志行级引用与修复前后对比分析'); } },
      { type: 'improve', get text() { return tr('近期设备日志采集提升至 2,000 行，完善证据容量提示'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.7': {
    title: 'v4.7.7',
    date: '2026-10-26',
    items: [
      { type: 'improve', get text() { return tr('设备日志支持保留 50,000 条，串口记录与终端回滚支持 10,000 条/行'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化应用性能'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.6': {
    title: 'v4.7.6',
    date: '2026-10-26',
    items: [
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.5': {
    title: 'v4.7.5',
    date: '2026-10-26',
    items: [
      { type: 'improve', get text() { return tr('全新黑底翠绿 V 品牌图标，统一应用与安装器视觉'); } },
      { type: 'feature', get text() { return tr('新增紧凑黑色安装界面，支持行星环绕动画与自定义安装路径'); } },
      { type: 'feature', get text() { return tr('安装器支持五种语言，首次默认英语；所选语言自动应用于首次启动'); } },
      { type: 'improve', get text() { return tr('AI 工具管理新增配置范围说明：仅用于外部 AI 工具，不影响应用内置 AI'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.4': {
    title: 'v4.7.4',
    date: '2026-10-26',
    items: [
      { type: 'feature', get text() { return tr('新增 AI 排障助手：根据问题推荐只读检查，预览证据后生成分析结论'); } },
      { type: 'feature', get text() { return tr('新增 AI 多源联合分析：关联设备日志、串口和 SSH 终端证据'); } },
      { type: 'feature', get text() { return tr('新增 AI 生成测试任务：将测试目标生成可审阅步骤，保存到任务中心后执行'); } },
      { type: 'improve', get text() { return tr('新增 AI 功能沿用内置 AI 和会员权益，支持脱敏预览、独立取消与五种语言'); } },
      { type: 'fix', get text() { return tr('修复部分错误'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.3': {
    title: 'v4.7.3',
    date: '2026-10-24',
    items: [
      { type: 'feature', get text() { return tr('新增繁体中文、日语和韩语，支持五种界面语言'); } },
      { type: 'feature', get text() { return tr('首次安装可选择应用语言，更新说明随所选语言显示'); } },
      { type: 'improve', get text() { return tr('应用品牌名称随界面语言显示，优化多语言启动与窗口体验'); } },
      { type: 'improve', get text() { return tr('优化用户体验'); } },
    ],
  },
  '4.7.2': {
    title: 'v4.7.2',
    date: '2026-10-24',
    items: [
      { type: 'feature', get text() { return tr('自动更新支持启动后每两小时定时检查新版本'); } },
      { type: 'feature', get text() { return tr("新增简体中文与 English 语言切换，支持保存选择并同步应用窗口"); } },
      { type: 'improve', get text() { return tr("优化多语言界面与提示信息的展示体验"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '4.7.1': {
    title: 'v4.7.1',
    date: '2026-10-23',
    items: [
      { type: 'feature', get text() { return tr("新增问题反馈：首次通过浏览器授权 GitHub 后，可在软件内预览并提交问题到项目 Issues"); } },
      { type: 'feature', get text() { return tr("问题反馈自动整理电脑、系统和软件环境信息，可按需取消附带"); } },
      { type: 'feature', get text() { return tr("支持勾选后自动附带最近的卓控台诊断日志，无需手动寻找文件，提交前可预览公开内容"); } },
      { type: 'feature', get text() { return tr("侧边栏新增问题反馈快捷入口，无需切换页面即可反馈"); } },
      { type: 'improve', get text() { return tr("顶部菜单默认收起，按 Alt 可唤出，原有快捷键保持可用"); } },
      { type: 'improve', get text() { return tr("设备断开后自动清空当前设备；有其他在线设备时自动切换，保留连接历史"); } },
      { type: 'improve', get text() { return tr("粒子启动期间提前准备主界面，动画结束后渐入工作区"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '4.7.0': {
    title: 'v4.7.0',
    date: '2026-10-23',
    items: [
      { type: 'feature', get text() { return tr("新增全屏透明粒子启动动画，标识化为粒子聚合成主界面轮廓，播放约 4.4 秒后进入工作区"); } },
      { type: 'feature', get text() { return tr("偏好设置新增减少动态效果、启动动画和开机自启开关，支持保存个人选择"); } },
      { type: 'improve', get text() { return tr("串口终端样式在重启后保留，数据迁移包含终端样式及动效偏好"); } },
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '4.6.5': {
    title: 'v4.6.5',
    date: '2026-10-23',
    items: [
      { type: 'improve', get text() { return tr("当前设备断开时自动选用在线设备并刷新，返回窗口即时更新；进行中的操作仍绑定原设备"); } },
      { type: 'improve', get text() { return tr("统一新增确认弹窗的明暗主题和操作样式，连接测试保留短暂结果提示，不再常驻显示结果详情"); } },
      { type: 'feature', get text() { return tr("新增 AI 工具管理，沿用软件现有会员机制，支持供应商配置、模型列表和服务商额度查询"); } },
      { type: 'feature', get text() { return tr("支持多种 AI 工具配置应用，以及 MCP、Skills 和提示词管理，修改前可预览并保留恢复备份"); } },
      { type: 'feature', get text() { return tr("新增 AI 会话查看、本机用量统计、项目入口和 CLI 启动预览"); } },
      { type: 'feature', get text() { return tr("新增本地路由，支持同协议供应商、流式转发和可选故障切换"); } },
      { type: 'feature', get text() { return tr("偏好设置支持统一密码加密迁移，包含 AI 供应商及密钥、MCP、提示词、Skills、项目、路由和可选会话归档，兼容旧版备份"); } },
      { type: 'improve', get text() { return tr("侧边栏偏好设置移至会员中心下方"); } },
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '4.6.1': {
    title: 'v4.6.1',
    date: '2026-10-22',
    items: [
      { type: 'feature', get text() { return tr("SSH 传输完成后可打开所在目录：下载打开本地文件夹，上传定位对应主机的远端目录"); } },
      { type: 'feature', get text() { return tr("SSH 传输队列支持单条清除和一键清除已结束记录，仅移除记录，不删除文件、不影响正在传输的任务"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '4.6.0': {
    title: 'v4.6.0',
    date: '2026-10-22',
    items: [
      { type: 'feature', get text() { return tr("新增 SSH 工作区，支持保存连接、密码或私钥登录、多主机连接及每台主机多个独立终端"); } },
      { type: 'feature', get text() { return tr("远端文件树、文件编辑器与终端同屏显示，支持分区调整和经典深色主题"); } },
      { type: 'feature', get text() { return tr("支持 SFTP 文件和文件夹上传下载、拖拽上传、进度查看、取消和重试"); } },
      { type: 'feature', get text() { return tr("支持远端文件查看、编辑保存及冲突保护，文件区新增常用右键操作"); } },
      { type: 'feature', get text() { return tr("SSH 命令记忆默认开启，支持按主机关闭记忆、本机加密保存、搜索、删除和清空历史"); } },
      { type: 'feature', get text() { return tr("支持终端选区复制、快捷键粘贴和右键操作，多行粘贴前可预览确认"); } },
      { type: 'improve', get text() { return tr("新建 Bash 4.4+ 终端自动准备命令识别与历史候选；Tab 仅补入，Enter 执行"); } },
      { type: 'improve', get text() { return tr("主动断开 SSH 后退出当前会话，保留未保存内容提示；切换页面不影响其他连接"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '4.5.2': {
    title: 'v4.5.2',
    date: '2026-10-22',
    items: [
      { type: 'feature', get text() { return tr("串口终端与 RS232 调试使用独立连接和参数，可同时连接不同 COM，切换界面不影响后台接收"); } },
      { type: 'feature', get text() { return tr("串口终端支持逐键输入、Tab、方向键、Ctrl+C 等控制键，以及终端回显、复制粘贴和清屏"); } },
      { type: 'feature', get text() { return tr("终端支持当前主题与经典黑底样式切换，默认保持当前样式"); } },
      { type: 'improve', get text() { return tr("串口 AB 与 FE / XBHCMD 报文按完整内容分行，支持连续多包分别显示与分段接收补齐"); } },
      { type: 'improve', get text() { return tr("发送数据区域新增清空输入按钮，不影响收发记录、常用命令及发送历史"); } },
      { type: 'improve', get text() { return tr("两侧收发记录、统计和保存互相独立，终端按键不再出现在 RS232 记录中"); } }
    ]
  },
  '4.5.1': {
    title: 'v4.5.1',
    date: '2026-10-22',
    items: [
      { type: 'improve', get text() { return tr("串口 HEX 收发记录统一为大写、字节间空格，列表、详情、复制及导出显示一致"); } },
      { type: 'improve', get text() { return tr("串口连续接收片段每行最多合并两段，后续片段另起一行，保留毫秒时间和中文收发标识"); } },
      { type: 'feature', get text() { return tr("新增独立 ASCII 收发模式，支持不可见字节显示及非 ASCII 输入校验"); } },
      { type: 'improve', get text() { return tr("新增 HEX 整理、发送字节预览与连接步骤提示，优化串口上手体验"); } },
      { type: 'improve', get text() { return tr("点击常用命令或发送历史后高亮提示并定位发送框，明确显示已填入但尚未发送"); } }
    ]
  },
  '4.5.0': {
    title: 'v4.5.0',
    date: '2026-10-21',
    items: [
      { type: 'feature', get text() { return tr("侧边栏新增独立的串口 / RS232 页面，动态发现电脑串口，支持含 921600 在内的常用波特率与热插拔提示"); } },
      { type: 'feature', get text() { return tr("支持文本和 HEX 数据收发、时间戳与字节统计，以及收发记录保存"); } },
      { type: 'feature', get text() { return tr("新增串口常用命令与发送历史，连接参数和常用命令可随数据迁移保存"); } },
      { type: 'improve', get text() { return tr("串口切换页面不断连，断线保留当前记录，退出前提示保存未保存的数据"); } }
    ]
  },
  '4.3.6': {
    title: 'v4.3.6',
    date: '2026-10-21',
    items: [
      { type: 'improve', get text() { return tr("录屏日志选项更名为“录屏同时抓取日志”"); } },
      { type: 'improve', get text() { return tr("最近文件自动移除已删除的截图和录屏，关联日志删除后不再显示无效入口"); } },
      { type: 'feature', get text() { return tr("设备快捷操作提前检查支持情况，不可用时说明原因并支持编辑替换"); } },
      { type: 'feature', get text() { return tr("设备列表支持按名称、型号、序列号或 IP 搜索，常用设备可置顶并保存"); } }
    ]
  },
  '4.3.5': {
    title: 'v4.3.5',
    date: '2026-10-21',
    items: [
      { type: 'improve', get text() { return tr("设备录屏支持计时、跨页面状态同步、自动结束保存及失败后重新保存"); } },
      { type: 'feature', get text() { return tr("设备第一排四个快捷按钮支持替换、排序和改名，可选择系统操作、应用及需确认的 ADB 命令"); } },
      { type: 'feature', get text() { return tr("设备卡片新增最近截图和录屏，可快速打开文件、目录或复制截图"); } },
      { type: 'feature', get text() { return tr("录屏可选择同时抓取日志，视频与日志关联保存，不自动调用 AI"); } },
      { type: 'improve', get text() { return tr("统一剩余下拉菜单样式，支持键盘操作和深色主题"); } },
      { type: 'improve', get text() { return tr("退出前提示保存录屏，快捷按钮配置支持本地保存和数据迁移"); } }
    ]
  },
  '4.3.2': {
    title: 'v4.3.2',
    date: '2026-10-21',
    items: [
      { type: 'feature', get text() { return tr("偏好设置新增数据导出与导入，方便在不同电脑间迁移使用数据"); } },
      { type: 'feature', get text() { return tr("导入前可预览备份内容，确认后保留恢复备份并重启生效"); } },
      { type: 'improve', get text() { return tr("设备别名、当前主题和投屏偏好支持本地保存与迁移"); } }
    ]
  },
  '4.3.1': {
    title: 'v4.3.1',
    date: '2026-10-21',
    items: [
      { type: 'fix', get text() { return tr("修复 AI 日志助手开始抓取和长时间抓取时卡顿、无响应的问题"); } },
      { type: 'improve', get text() { return tr("合并高频日志刷新，优化日志缓存、过滤和自动诊断，保持停止抓取等操作及时响应"); } },
      { type: 'improve', get text() { return tr("历史 Wi-Fi 连接成功后自动进入设备页面并选中该设备，连接失败时保留错误提示"); } }
    ]
  },
  '4.3.0': {
    title: 'v4.3.0',
    date: '2026-10-21',
    items: [
      { type: 'improve', get text() { return tr("截图后可直接预览、复制图片和打开保存位置，预览 10 秒后自动关闭"); } },
      { type: 'improve', get text() { return tr("精简已连接状态下的首页布局，历史设备支持直接重连并显示连接结果"); } },
      { type: 'feature', get text() { return tr("新增最近使用的 APK 和常用应用收藏，方便重复安装和日常调试"); } },
      { type: 'improve', get text() { return tr("日志历史会话支持搜索、日期筛选、重命名和回收站删除，提升历史记录加载效率"); } },
      { type: 'feature', get text() { return tr("日志新增问题标记，可添加备注、查看当时上下文并随会话保存"); } },
      { type: 'feature', get text() { return tr("任务中心新增两次回放对比，核对脚本和设备后查看失败变化、耗时和证据"); } },
      { type: 'improve', get text() { return tr("产物中心支持查询更早记录、按日期或容量排序、查看所选容量及直接预览报告、数据和图片"); } },
      { type: 'fix', get text() { return tr("修复弹窗内自定义下拉菜单的显示和点击问题"); } }
    ]
  },
  '4.2.5': {
    title: 'v4.2.5',
    date: '2026-10-20',
    items: [
      { type: 'improve', get text() { return tr("日志过滤预设与设备选择统一为自定义下拉菜单"); } },
      { type: 'feature', get text() { return tr("新增日志过滤预设与分析会话保存、恢复，方便继续排查同一问题"); } },
      { type: 'feature', get text() { return tr("产物中心新增证据包导出，集中打包报告、日志和截图"); } },
      { type: 'improve', get text() { return tr("任务中心支持恢复未保存草稿、查看运行详情和定位失败步骤"); } },
      { type: 'improve', get text() { return tr("优化设备连接状态更新与跨页面操作，应用可直接进入日志和问题排查"); } },
      { type: 'improve', get text() { return tr("AI 分析支持查看关联日志依据，批量应用操作保留失败明细"); } },
      { type: 'improve', get text() { return tr("优化界面布局、深色主题、回归验收流程和性能图表"); } }
    ]
  },
  '4.2.1': {
    title: 'v4.2.1',
    date: '2026-09-12',
    items: [
      { type: 'improve', get text() { return tr("优化 AI 部分"); } }
    ]
  },
  '4.2.0': {
    title: 'v4.2.0',
    date: '2026-09-11',
    items: [
      { type: 'feature', get text() { return tr("设备卡片新增回到桌面、打开侧边栏、打开系统设置、打开白板四个快捷按钮"); } },
      { type: 'improve', get text() { return tr("设备操作按导航、常用工具和设备维护分组，统一按钮布局并适配不同卡片宽度"); } }
    ]
  },
  '4.1.9': {
    title: 'v4.1.9',
    date: '2026-08-03',
    items: [
      { type: 'feature', get text() { return tr("任务中心新增点击式新手教程，引导选择设备、读取真实界面、录制点击并完成一次回放"); } },
      { type: 'improve', get text() { return tr("任务中心首页简化为“录制操作”和“导入脚本”两个主要入口"); } },
      { type: 'improve', get text() { return tr("录制操作新增简化页面，复杂设置收纳到更多录制方式和高级编排"); } }
    ]
  },
  '4.1.8': {
    title: 'v4.1.8',
    date: '2026-07-23',
    items: [
      { type: 'feature', get text() { return tr("任务中心支持直接导入 Python 和 Shell 外部脚本，并可按脚本要求填写执行参数"); } },
      { type: 'improve', get text() { return tr("Python 和 Shell 外部脚本执行不受任务超时限制，可随时手动取消"); } }
    ]
  },
  '4.1.7': {
    title: 'v4.1.7',
    date: '2026-07-21',
    items: [
      { type: 'improve', get text() { return tr("APK 安装和文件推送完成后，在各自操作区域下方持续显示成功或失败结果"); } }
    ]
  },
  '4.1.6': {
    title: 'v4.1.6',
    date: '2026-07-20',
    items: [
      { type: 'feature', get text() { return tr("设备 Unlock 解锁新增 RK/MTK 芯片平台兼容，适配 RK 双重启流程"); } }
    ]
  },
  '4.1.5': {
    title: 'v4.1.5',
    date: '2026-07-13',
    items: [
      { type: 'improve', get text() { return tr("优化自动化压测：设备重启后自动识别新的设备 ID"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '4.1.4': {
    title: 'v4.1.4',
    date: '2026-07-11',
    items: [
      { type: 'fix', get text() { return tr("修复设备重启、进入 Loader 模式或 Unlock 解锁后设备列表未自动刷新的问题"); } },
      { type: 'improve', get text() { return tr("优化 OTA 更新检测，修复部分设备无法获取更新信息的问题"); } }
    ]
  },
  '4.1.3': {
    title: 'v4.1.3',
    date: '2026-07-10',
    items: [
      { type: 'feature', get text() { return tr("AI 日志助手新增思考模式：支持查看 AI 推理过程，每轮对话独立展示思考面板"); } },
      { type: 'feature', get text() { return tr("新增快速/思考模式切换，快速模式响应更快，思考模式分析更深入"); } },
      { type: 'improve', get text() { return tr("优化流式输出体验：渲染更流畅，文字逐字平滑显示"); } },
      { type: 'improve', get text() { return tr("优化上下文管理：追问时日志未变化不再重复发送，减少 token 消耗"); } },
      { type: 'improve', get text() { return tr("上下文使用量实时显示，自动压缩历史对话防止超限"); } },
      { type: 'fix', get text() { return tr("修复上下文超限时报错的问题，现在会自动截断并重试"); } }
    ]
  },
  '4.1.2': {
    title: 'v4.1.2',
    date: '2026-07-10',
    items: [
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '4.1.1': {
    title: 'v4.1.1',
    date: '2026-07-09',
    items: [
      { type: 'feature', get text() { return tr("产物中心新增单个删除、多选删除和一键清理"); } },
      { type: 'improve', get text() { return tr("产物删除改为移入系统回收站"); } },
      { type: 'improve', get text() { return tr("优化产物列表删除按钮布局"); } }
    ]
  },
  '4.1.0': {
    title: 'v4.1.0',
    date: '2026-07-09',
    items: [
      { type: 'feature', get text() { return tr("APK 管理新增应用列表隐藏开关"); } },
      { type: 'improve', get text() { return tr("优化偏好设置分组导航与固定导航展示"); } },
      { type: 'improve', get text() { return tr("优化会员中心页面布局与权益对比展示"); } },
      { type: 'improve', get text() { return tr("优化性能监控顶部工具栏布局"); } },
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '4.0.1': {
    title: 'v4.0.1',
    date: '2026-07-08',
    items: [
      { type: 'feature', get text() { return tr("新增质量中心保存路径设置"); } },
      { type: 'improve', get text() { return tr("优化会员中心功能对比展示"); } },
      { type: 'improve', get text() { return tr("优化质量中心刷新体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '4.0.0': {
    title: 'v4.0.0',
    date: '2026-07-08',
    items: [
      { type: 'feature', get text() { return tr("新增质量中心：支持回归差异报告、一键验收套餐和设备守护"); } },
      { type: 'improve', get text() { return tr("连接历史入口调整到设备列表，并支持从历史页返回设备列表"); } },
      { type: 'improve', get text() { return tr("应用更名为“卓控台”，安装包和更新包更名为 adb-workbench"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.8.7': {
    title: 'v3.8.7',
    date: '2026-07-07',
    items: [
      { type: 'improve', get text() { return tr("优化投屏启动体验：音频不兼容设备会自动使用无音频模式启动"); } },
      { type: 'improve', get text() { return tr("开始投屏按钮新增启动中状态，避免重复点击"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.8.6': {
    title: 'v3.8.6',
    date: '2026-07-06',
    items: [
      { type: 'feature', get text() { return tr("新增设备解锁 Unlock：在设备列表中支持 OEM 解锁确认后执行设备解锁流程"); } },
      { type: 'improve', get text() { return tr("优化 Unlock 解锁流程：按设备完成状态推进并自动重启"); } }
    ]
  },
  '3.8.5': {
    title: 'v3.8.5',
    date: '2026-07-02',
    items: [
      { type: 'improve', get text() { return tr("优化自动化压测录制回放：设备画面点击、长按和刷新状态响应更及时"); } },
      { type: 'improve', get text() { return tr("终端与 APK 管理同时打开时，会按照打开顺序排列"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.8.4': {
    title: 'v3.8.4',
    date: '2026-07-02',
    items: [
      { type: 'improve', get text() { return tr("优化设备操作确认流程：Root、Remount、安装 APK 和推送文件改为直接执行"); } },
      { type: 'feature', get text() { return tr("确认弹窗新增独立记忆：可为每个弹窗单独勾选下次不再提示，并可在偏好设置中重置"); } }
    ]
  },
  '3.8.3': {
    title: 'v3.8.3',
    date: '2026-07-02',
    items: [
      { type: 'feature', get text() { return tr("自动化压测新增长按操作：支持控件选择器、手动坐标和脚本编排执行"); } },
      { type: 'improve', get text() { return tr("优化录制回放：设备画面支持按住生成长按步骤"); } }
    ]
  },
  '3.8.2': {
    title: 'v3.8.2',
    date: '2026-07-01',
    items: [
      { type: 'feature', get text() { return tr("问题排查报告新增可选 AI 总结，勾选后会在报告末尾追加分析结论"); } },
      { type: 'improve', get text() { return tr("优化问题排查执行进度：AI 总结和巡检证据包会根据勾选状态动态显示"); } }
    ]
  },
  '3.8.1': {
    title: 'v3.8.1',
    date: '2026-06-29',
    items: [
      { type: 'feature', get text() { return tr("终端新增 ROOT 模式开关：自动检测设备提权方式（su/adb root），命令自动以 root 身份执行"); } },
      { type: 'fix', get text() { return tr("修复终端执行交互式命令（如 su）一直\"执行中\"无法中断的问题"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '2.0.0': {
    get title() { return tr("v2.0.0 重大更新"); },
    date: '2026-06-18',
    items: [
      { type: 'feature', get text() { return tr("AI 日志助手：支持自然语言智能搜索、自动诊断异常、多缓冲区日志抓取"); } },
      { type: 'feature', get text() { return tr("MCP 服务集成：支持 Trae / Claude / Codex 等 AI 客户端调用日志分析工具"); } },
      { type: 'feature', get text() { return tr("OTA 自动更新：支持差分增量更新，无需重复下载完整安装包"); } },
      { type: 'feature', get text() { return tr("终端全屏模式：Ctrl+滚轮缩放字体，结构化输出排版"); } },
      { type: 'improve', get text() { return tr("全新深色系配色方案（#202124），统一边框/阴影/点击反馈"); } },
      { type: 'improve', get text() { return tr("版本号统一管理，修改 package.json 一处即可同步全局"); } },
      { type: 'fix', get text() { return tr("修复自动诊断状态丢失、智能搜索事件污染等多个问题"); } }
    ]
  },
  '2.0.1': {
    title: 'v2.0.1',
    date: '2026-06-18',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '2.0.2': {
    title: 'v2.0.2',
    date: '2026-06-18',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '2.0.3': {
    title: 'v2.0.3',
    date: '2026-06-18',
    items: [
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '2.0.4': {
    title: 'v2.0.4',
    date: '2026-06-18',
    items: [
      { type: 'feature', get text() { return tr("新增侧边栏快捷安装更新入口，更新下载完成后左下角提示一键安装重启"); } }
    ]
  },
  '2.0.5': {
    title: 'v2.0.5',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '2.0.6': {
    title: 'v2.0.6',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复更新说明弹窗未弹出的问题"); } },
      { type: 'fix', get text() { return tr("修复检查更新未提示\"当前已是最新版本\"的问题"); } },
      { type: 'feature', get text() { return tr("开启自动更新后，检测到新版本将自动下载并在左下角显示安装入口"); } }
    ]
  },
  '2.0.7': {
    title: 'v2.0.7',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '2.0.8': {
    title: 'v2.0.8',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复更新说明弹窗未弹出的问题（改用拉取模式，渲染进程主动查询）"); } },
      { type: 'fix', get text() { return tr("修复检查更新未提示\"当前已是最新版本\"的问题（直接使用 checkForUpdates 返回值）"); } },
      { type: 'fix', get text() { return tr("修复自动更新下载后左下角安装入口未显示的问题（增强下载链路日志）"); } },
      { type: 'improve', get text() { return tr("优化版本号语义比较，避免误判"); } }
    ]
  },
  '2.0.9': {
    title: 'v2.0.9',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复更新说明弹窗未弹出的问题（弹窗原在设置页条件块内，现移至组件顶层）"); } },
      { type: 'fix', get text() { return tr("修复检查更新误显示\"发现新版本\"的问题（事件回调中加入版本号校验，防止事件覆盖）"); } },
      { type: 'fix', get text() { return tr("修复自动下载链路状态同步问题，增强下载失败错误处理"); } }
    ]
  },
  '2.0.10': {
    title: 'v2.0.10',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复更新说明弹窗未弹出的问题（main 进程先设置标志再创建窗口，并增加 localStorage fallback）"); } },
      { type: 'fix', get text() { return tr("修复检查更新后无提示的问题（检查状态由 IPC 返回值直接管理，避免事件覆盖）"); } },
      { type: 'fix', get text() { return tr("修复自动检查更新完成后不显示\"当前已是最新版本\"的问题"); } }
    ]
  },
  '2.0.11': {
    title: 'v2.0.11',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '2.0.12': {
    title: 'v2.0.12',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '2.0.13': {
    title: 'v2.0.13',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } }
    ]
  },
  '2.1.0': {
    get title() { return tr("v2.1.0 架构升级"); },
    date: '2026-06-22',
    items: [
      { type: 'improve', get text() { return tr("架构重构：后端 main.cjs 按领域拆分为 14 个独立模块，前端 App.jsx 拆分为 data/hooks/components，大幅提升可维护性"); } },
      { type: 'improve', get text() { return tr("代码解耦：主题配置、更新日志、设备管理、ADB 操作、APK 管理、终端逻辑分离为独立模块"); } }
    ]
  },
  '3.0.0': {
    get title() { return tr("v3.0.0 会员体系"); },
    date: '2026-06-22',
    items: [
      { type: 'feature', get text() { return tr("新增会员中心：基础版 / 会员版双档位，Ed25519 离线签名激活码激活"); } },
      { type: 'feature', get text() { return tr("机器码绑定激活（CPU+主板+磁盘+MachineGuid 四源融合），防伪造防分享"); } },
      { type: 'feature', get text() { return tr("基础版限额：设备列表最多 1 台、连接历史最多 5 条、仅保留自动诊断"); } },
      { type: 'feature', get text() { return tr("会员版解锁：不限设备/历史、AI 分析、自然语言搜索、MCP 服务"); } },
      { type: 'improve', get text() { return tr("多点 fail-closed 校验，永不信任单独布尔标志，提升防破解强度"); } }
    ]
  },
  '3.0.1': {
    title: 'v3.0.1',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复已激活会员仍显示\"完成支付后解锁机器码\"的问题"); } },
      { type: 'improve', get text() { return tr("会员状态异步加载时自动同步机器码解锁状态"); } }
    ]
  },
  '3.0.2': {
    title: 'v3.0.2',
    date: '2026-06-22',
    items: [
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.0.3': {
    title: 'v3.0.3',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复会员中心首次打开闪现基础版的问题（增加 loading 骨架屏）"); } },
      { type: 'fix', get text() { return tr("修复 OTA 更新安装时提示\"应用未关闭\"的问题（退出时清理 MCP 服务和子窗口）"); } },
      { type: 'improve', get text() { return tr("机器码采集优化：4 个 PowerShell 合并为 1 个进程，启动耗时从 12 秒降至 4 秒"); } },
      { type: 'improve', get text() { return tr("设备列表和连接历史在会员状态加载期间不应用限制，避免闪现锁定"); } }
    ]
  },
  '3.0.4': {
    title: 'v3.0.4',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复会员中心一直显示\"正在加载会员信息\"无法进入的问题"); } }
    ]
  },
  '3.0.5': {
    title: 'v3.0.5',
    date: '2026-06-22',
    items: [
      { type: 'fix', get text() { return tr("修复终端执行含管道符的 adb shell 命令时报错乱码的问题（如 dumpsys window | grep）"); } }
    ]
  },
  '3.1.0': {
    title: 'v3.1.0',
    date: '2026-06-23',
    items: [
      { type: 'feature', get text() { return tr("新增设备巡检：支持巡检报告与证据包导出"); } },
      { type: 'feature', get text() { return tr("新增巡检保存路径设置，可自定义报告和证据包导出目录"); } },
      { type: 'improve', get text() { return tr("优化设备巡检会员状态加载体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  // v3.5.0 发版更新说明：仅保留用户可感知变化和泛化修复措辞。
  '3.5.0': {
    title: 'v3.5.0',
    date: '2026-06-23',
    items: [
      { type: 'feature', get text() { return tr("新增 App 包管理增强：支持应用检索、详情查看和常用管理操作"); } },
      { type: 'feature', get text() { return tr("新增日志诊断规则库：支持自动诊断规则管理、测试与重置"); } },
      { type: 'feature', get text() { return tr("新增性能监控面板：支持设备资源采样、阈值设置与数据导出"); } },
      { type: 'feature', get text() { return tr("新增激活码管理增强：支持激活记录、备注和复制历史"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  // v3.5.1 发版更新说明：同步会员中心功能对比并保留泛化优化措辞。
  '3.5.1': {
    title: 'v3.5.1',
    date: '2026-06-23',
    items: [
      { type: 'improve', get text() { return tr("优化会员中心功能对比展示"); } },
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  // v3.5.2 发版更新说明：同步性能监控体验优化，保留泛化措辞。
  '3.5.2': {
    title: 'v3.5.2',
    date: '2026-06-24',
    items: [
      { type: 'improve', get text() { return tr("优化性能监控体验"); } },
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  // v3.5.3 发版更新说明：APK 管理修复按规范使用泛化措辞。
  '3.5.3': {
    title: 'v3.5.3',
    date: '2026-06-24',
    items: [
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.8.0': {
    title: 'v3.8.0',
    date: '2026-06-27',
    items: [
      { type: 'feature', get text() { return tr("新增问题排查：支持按场景采集诊断证据并搜索选择目标包名"); } },
      { type: 'feature', get text() { return tr("新增环境自检弹窗：集中检查 ADB、scrcpy 和设备授权状态"); } },
      { type: 'feature', get text() { return tr("新增产物中心：集中查看问题排查、任务和分析产物"); } },
      { type: 'improve', get text() { return tr("优化偏好设置：支持自定义全局命令按键"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.7.1': {
    title: 'v3.7.1',
    date: '2026-06-25',
    items: [
      { type: 'feature', get text() { return tr("新增任务中心普通模式：支持场景模板、录制流程和简化运行设置"); } },
      { type: 'improve', get text() { return tr("优化任务中心步骤展示，使用自然语言摘要降低脚本编排门槛"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.7.0': {
    title: 'v3.7.0',
    date: '2026-06-25',
    items: [
      { type: 'feature', get text() { return tr("新增自动化压测：支持录制回放、截图比对和外部脚本步骤"); } },
      { type: 'improve', get text() { return tr("优化自动化压测：增强控件选择器、坐标回放和曲线滑动支持"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.6.2': {
    title: 'v3.6.2',
    date: '2026-06-24',
    items: [
      { type: 'feature', get text() { return tr("新增任务中心保存路径设置，支持自定义任务产物目录"); } },
      { type: 'improve', get text() { return tr("优化任务中心运行历史展示和目录打开体验"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.6.1': {
    title: 'v3.6.1',
    date: '2026-06-24',
    items: [
      { type: 'improve', get text() { return tr("优化应用更新稳定性"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  },
  '3.6.0': {
    title: 'v3.6.0',
    date: '2026-06-24',
    items: [
      { type: 'feature', get text() { return tr("新增任务中心：支持复现步骤编排与后台执行进度展示"); } },
      { type: 'feature', get text() { return tr("新增设备巡检和性能报告 AI 分析，可按需勾选生成"); } },
      { type: 'feature', get text() { return tr("新增巡检报告和性能报告保存路径设置与打开入口"); } },
      { type: 'feature', get text() { return tr("新增 MCP 服务工具：支持应用包查询、性能采样和设备巡检"); } },
      { type: 'improve', get text() { return tr("优化性能监控体验"); } },
      { type: 'improve', get text() { return tr("优化应用性能"); } },
      { type: 'improve', get text() { return tr("优化用户体验"); } },
      { type: 'fix', get text() { return tr("修复部分错误"); } }
    ]
  }
};

function getChangelog(version) {
  return CHANGELOGS[version] || null;
}

// 语义化版本比较：v1 > v2 返回 1，v1 < v2 返回 -1，相等返回 0
function compareVersions(v1, v2) {
  const parts1 = String(v1 || '').split('.').map(n => parseInt(n, 10) || 0);
  const parts2 = String(v2 || '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
    const a = parts1[i] || 0;
    const b = parts2[i] || 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

export { CHANGELOGS, getChangelog, compareVersions };
