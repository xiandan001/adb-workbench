# 卓控台

> 基于 Electron + React 19 + TailwindCSS 构建的 Android、HarmonyOS / OpenHarmony 设备管理桌面工具，封装 `adb`、`hdc`、投屏、日志分析、性能监控、质量自动化、产物管理、会员授权与 OTA 更新能力。

![设备管理与 APK 管理](docs/readme-device-management.png)

## 核心能力

### HarmonyOS / OpenHarmony

- 与 Android 共用设备列表和功能入口，自动区分 ADB / HDC；USB 调试需在设备上授权。
- Windows 安装包自带 `hdc/hdc.exe` 和 USB 依赖，不要求用户安装 Python、DevEco Studio 或配置 PATH。
- 原生应用管理使用 Bundle / Ability，安装文件为 HAP/HSP；不会把 APK、Android 数字按键或历史脚本直接用于鸿蒙设备。
- 支持 HiLog 日志、原生截图、文件传输、系统采样、AI 排障及平台匹配的测试任务；不可读取的指标显示不可用，不推测为正常。
- 原生投屏与录屏需要设备提供兼容的 UITest 扩展和录屏接口，并保留系统授权。系统版本、ROM 权限或接口不兼容时会说明原因；不把截图轮询当作实时投屏。
- ADB 与 HDC 的终端历史和快捷操作分别保存，默认不会改变现有 Android 配置。

### 设备管理与 APK 管理

自动识别 USB / Wi-Fi ADB 设备，并为每台设备提供投屏、截图、录屏、音量、Root、Remount、重启、Loader、Unlock、终端、巡检和 APK 管理入口。

- USB / Wi-Fi 设备列表、连接历史和一键重连
- `scrcpy` 投屏参数统一配置，支持截图与录屏保存路径设置
- APK 安装、推送、包名搜索、系统应用筛选、批量选择、应用详情和快照
- APK 应用列表支持隐藏/显示搜索区，并持久化用户偏好
- 设备文件浏览、拉取、推送和常用目录快捷入口

### RK / MTK 固件刷机

在「设备与诊断 → 固件刷机」选择平台，也可从设备卡片的「设备维护」打开。刷机 USB 设备独立检测，设备无需保持 ADB 在线。

- 首次点击「打开厂商工具」时选择本机工具目录。可选择同时包含 `RK` 和 `MTK` 的目录，也可为各平台分别选择，之后会记住。支持已核对的 RKDevTool 3.28 和 SP Flash Tool V6 6.2444，由用户在本机提供。
- 应用启动后在后台检测一次驱动包及刷机 USB 设备，可手动刷新。安装时可选择本机的签名 `rockusb.inf` 或 `cdc-acm.inf`，并保留配套 CAT、SYS 文件的目录结构。Windows 管理员确认后会自动复查。公开安装包不包含未获分发许可的厂商驱动或工具。
- RK 直刷使用 `upgrade_tool` 2.46，不是 RKDevTool 图形程序。缺工具时可在直刷面板主动下载经 SHA-256 校验的 [ArmSoM 工具包](https://blog.armsom.org/zh/articles/rockchip-tool-upgrade-tool/)，也可选择本机对应目录。MTK 会复用已配置且通过校验的 V6 工具。
- 应用内直刷仅支持已适配的平台与板型：IFPD3576_Pro 的 RK 整包升级，以及 IFPD-G520 的 MTK V6。RK 检查完整镜像，MTK 检查 `flash.xml` 和配套文件。MTK 的「仅下载」「固件升级」「格式化后下载」是写入策略，格式化仍需确认。两平台均以工具确认写入成功为结束，不等待 ADB 重连，也不代表系统启动已验证。其他组合仍可手动使用厂商工具。
- **MTK 和 RK 都只支持上电自动刷机。** 让待刷设备保持断电，只准备一台；选择固件并点击「准备上电自动刷机」，按提示核对固件、板卡和写入策略。等界面提示可以上电后，再给目标设备上电。无需登记、选择已连接的 ADB 设备或在识别后再次点选。若设备提前进入刷机模式、目标不唯一或身份不匹配，请停止并重新准备，不要换线或换设备尝试继续原任务。
- 每个平台单独记住上次通过预检的固件，重开页面时重新检查，不会自动开始刷机。常用操作集中在主卡，工具、驱动和厂商工具可按需展开。进度显示工具报告的总百分比，或注明当前分区／阶段；没有准确数据时用不定进度表示。

### 性能监控、质量与产物

![性能监控](docs/readme-performance.png)

- 实时采样 CPU、内存、存储、温度、前台 FPS 和合成 FPS
- 支持采样间隔、阈值、导出、AI 分析报告和产物目录打开
- 质量中心提供回归基线、验收任务、设备巡检和证据包能力
- 任务中心支持复现脚本、多设备批量执行和运行历史
- 产物中心统一查看问题排查、巡检、性能和任务报告

### AI 日志助手与 MCP 服务

![AI 日志助手与 MCP 服务](docs/readme-ai-log-mcp.png)

- 独立日志分析窗口支持实时 logcat、文件加载、多维过滤和导出
- 内置 Crash / ANR / OOM / Native Crash 自动诊断和规则库
- AI 深度分析支持流式输出、Markdown 渲染、多轮追问和报告导出
- MCP 服务默认运行在 `http://127.0.0.1:49321/mcp`
- 外部 AI 工具可调用设备列表、包列表、性能采样、巡检和日志分析等工具

**统一接入**：先在「AI 日志助手 → 设置」开启 MCP，再打开「查看 MCP 使用说明」复制当前地址或客户端配置。常用问法可直接复制到 Agent。如果客户端仍显示旧说明，刷新工具列表或重新连接。无需逐个授权、配对或生成密钥。服务仅监听本机，沿用会员及应用控制；开启时本机客户端可以读取留存报文和当前打开的证据。外部 Agent 可能使用自己的云模型。

**减少无关调用**：在同一入口选择与问题相符的工具范围，复制相应的精简配置，替换客户端当前配置后重新连接。每个精简连接只列出并接受本场景的工具；不要同时启用完整和精简配置。跨场景使用可切回原完整地址 `/mcp`。面板默认读最近一条，精简日志默认每页最多返回 20 行，可显式指定条数。

| 可以问 Agent | 工具与范围 |
|---|---|
| 这条串口/IP Control 指令收到回包，为什么没判 PASS？ | `protocol_panel_review` 只读面板最近的已关联事务；区分 TX、ACK、完成控制帧、匹配最终数据及超时，不重新发包。 |
| 这次压测哪几轮失败，期望与实际分别是什么？ | `test_run_review` 默认取最近已结束并留存的运行，也可按任务 ID 指定。用返回的 `reviewRef`、事务和证据引用继续调用 `protocol_transaction_review`、`evidence_context`；结果页可定位同一引用。 |
| 设备已寄走，故障前后发生了什么？ | 在产物中心打开卓控台导出的证据包；`evidence_timeline` 提供分段事件，`evidence_event_context` 返回已留存上下文。换包、缺记录、时钟不可对齐都会说明。不接受磁盘路径。 |
| 按参数表生成测试，看看工位还缺什么，先不执行。 | `protocol_catalog_search` 查目录；`test_draft_prepare` 生成暂存草案；`station_preflight` 核对已知目标与参数。需要实际使用时，在任务库的新建菜单载入草案，由人审阅、保存或运行。 |
| 现有日志有多少条错误？挑几条主要的看一下。 | 已知日志来源时直接用 `log_stats`。只有需要原文且有匹配时才用 `log_filter` 取一小页；不启动抓取或 AI 分析。 |
| RK / MTK 刷机准备到哪一步了？什么时候该上电？ | `firmware_status` 查询预检、任务阶段和下一步，不启动任务。 |
| 用这个已登记方案刷一台设备。 | 仅在「固件刷机」精简范围内，`firmware_flash` 可提交已登记的 `profileId` 和单次 `requestId`，再用 `firmware_status` 看进度。提交超时先查状态，不换请求 ID 重发。写入完成不等于已验证开机。 |
| 按我提供的目录准备固件草案。 | 「固件刷机」精简范围的 `firmware_prepare` 自动定位入口、预检依赖并计算整包摘要。仅生成登记草案，不执行刷机或自动批准。 |

**通过 MCP 刷机**：先由管理员一次性配置[单机刷机工位](docs/firmware-mcp-station.md)。未部署执行器时不能提交刷机任务，也不会回退到桌面流程。工位配置后，现场用户只按任务提示断电、上电，不需要在卓控台选包或确认。每轮只接一台待刷设备，任务期间不换 USB 口。RK 支持整包升级；MTK 支持仅下载、固件升级和格式化后下载。格式化会清除设备数据，必须单独批准工位方案，并明确确认本次擦除。

### 偏好设置与 OTA 更新

![偏好设置](docs/readme-settings.png)

- 偏好设置按快捷命令、投屏、保存路径、外观、更新和高危操作分组
- 固定分组导航支持阴影分层和页内快速跳转
- 支持截图、录屏、巡检、性能、任务中心和质量中心保存路径配置
- 内置自动更新检查、下载进度、安装重启和更新说明弹窗
- 高危操作确认支持记忆选择和统一重置

### 会员中心

![会员中心](docs/readme-member-center.png)

- 权益对比默认显示基础版和会员版的差异，也可查看全部
- 基础版可查看最近 5 条设备连接记录，会员版可查看本机保留的最近 20 条
- 基础版提供回归差异报告和本地规则诊断，会员版增加巡检证据包、自定义规则和内置 AI 分析
- 已有激活码可直接粘贴。从功能入口进入会员中心后，激活或取消均会返回原设备和任务并保留输入

## 环境要求

安装版已内置运行环境及设备工具，双击安装即可使用，不要求安装 Node.js 或修改 PATH。源码开发需要 Node.js；Android 调试使用内置 `scrcpy-win64`，鸿蒙调试使用内置 `hdc`：

1. [Node.js](https://nodejs.org/)
2. [ADB (Android Debug Bridge)](https://developer.android.com/studio/releases/platform-tools)
3. [scrcpy](https://github.com/Genymobile/scrcpy)

Windows 用户可直接使用项目内置的 `scrcpy-win64` 目录，或安装官方 scrcpy 并配置环境变量。

## 安装与运行

### 下载安装包

从 [GitHub Releases](https://github.com/xiandan001/adb-workbench/releases) 下载最新版安装包，双击安装即可使用。

### 源码运行

```bash
npm install
npm run electron:dev
```

### 构建安装包

内置 AI 的 Windows x64 原生模块需要 Visual Studio 2022 C++ Build Tools、Python 和与项目 Electron 版本匹配的本地构建头文件及 `node.lib`。构建时可使用已从 Git 排除的 `electron/api-keys.cjs`（参考模板），或由构建环境注入 `AGNES_API_KEYS`。安装包不包含这些输入。仅做本地源码开发时，先运行 `npm run build:builtin-ai` 即可在 `npm run electron:dev` 中使用内置 AI。

```bash
npm run electron:build
```

构建完成后，安装包、`.blockmap` 和 `latest.yml` 会输出到 `release/` 目录，用于桌面安装与 OTA 更新。

## 技术栈

| 类别 | 技术 |
| --- | --- |
| 框架 | Electron + React 19 |
| 构建 | Vite + electron-builder |
| 样式 | TailwindCSS 4 |
| 设备能力 | adb、scrcpy |
| 更新 | electron-updater |
| 协议 | MCP（Model Context Protocol） |

## 项目结构

```text
adb-workbench/
├── electron/              # Electron 主进程、IPC、自动更新、ADB 能力
├── src/                   # React 渲染进程
│   ├── App.jsx            # 主窗口
│   ├── components/        # 设备、日志、性能、质量、任务、会员等模块
│   ├── data/              # 主题、命令、更新日志
│   └── shared/            # 共享工具
├── docs/                  # README 截图与文档资产
├── scrcpy-win64/          # Windows 内置 scrcpy + adb
└── electron-builder.json  # 打包配置
```

## License

MIT
