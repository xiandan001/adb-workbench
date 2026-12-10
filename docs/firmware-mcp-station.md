# MCP 单机刷机工位

普通安装和更新不会安装或启动特权服务。Windows x64 工位由管理员一次性部署并启动专用执行器；执行器在线后，每轮只需现场断电、上电。不关闭 UAC，不提高卓控台或 AI 客户端的权限。

## 按路径生成固件草案

在「AI 日志助手 → 设置 → 查看 MCP 使用说明」选择「固件刷机」范围。把本机路径告诉 Agent，无需打开刷机页或先部署工位执行器。例如给 MTK 固件包目录：

```json
{"platform":"mtk","path":"D:/Firmware/merged"}
```

用上述参数调用 `firmware_prepare`。也可直接指定 MTK 下载 XML 或 RK IMG 文件。MTK 目录会检查包根目录、`download_agent` 或 `download-agent` 中的 `flash.xml`；RK 目录取唯一的顶层 IMG。发现多个候选时，直接传明确的入口文件路径，不猜测。

路径请求先返回预检摘要。如果还有文件需要校验，返回 `state: "hashing"`。在**同一 MCP 连接**用 `firmware_prepare({ "draftRef": "返回的引用" })` 查询：默认最多等待 15 秒，完成即返回。仍在校验时，只返回当前进度；按已读字节了解大文件进度。只想立即查看时，可额外传入 `waitMs: 0`。无需执行终端等待命令，也不要重复提交固件路径。

同一 MCP 服务运行期间，若近期校验过同一入口且所有成员文件未变化，可以复用草案摘要。重启服务会清空缓存；复用只影响草案，不跳过写入前校验。草案不会成为已批准方案，也不会输出 `profileId` 或开始刷机；`profileDraft` 仅提供平台、入口文件和整包摘要。

草案的 `desktopProfileModes` 是与芯片及项目匹配的桌面配置模式，不代表固件已验收或目标已核对；`unattendedMcpModes` 是其中无人值守 MCP 可登记的模式，旧字段 `allowedModes` 与它含义相同。MTK 的 `format-all-download` 可单独登记。`modeRestrictions` 中的 `requires-explicit-data-erase-approval` 表示需要工位管理员批准擦除，并由用户明确同意本次擦除；这是执行条件，不是固件包本身的限制。不要擅自换成 `firmware-upgrade` 或其他模式。

登记前，请管理员将固件包按原目录结构复制到普通用户不可写的工位目录，核对目标和模式，并用受控副本重新计算整包摘要。更新草案的入口路径与摘要，填齐 `id`、`mode`、`toolRoot`、`targetSerial` 和 `exclusiveUsb` 后，再加入下方的工位方案清单。

## 一次性部署

1. 使用可信的同版本已安装卓控台程序和 app.asar。工位管理员限制执行器、配置、厂商工具、固件、工作目录及执行账户临时目录的写权限；不要从普通用户可写的目录启动管理员进程。部署时建立权限同样受限的 %ProgramData%\Veylo\FirmwareStation，留出足够的固件暂存空间。执行器在这里暂存固件、保存单实例锁和请求记录。同一工位不要同时使用桌面或厂商工具刷机。
2. 建立如下版本 1 的 JSON 方案清单。targetSerial 必须是实际刷机态中可验证的唯一 USB 序列号。exclusiveUsb 表示管理员确保当前工位只有这一台待刷设备，不要求每个任务始终用同一个 USB 口，但任务开始后不能换口。不提供唯一序列号、或仅靠断电上电无法进入预期刷机态的设备，不可登记为验收通过。

```json
{
  "version": 1,
  "profiles": [
    {
      "id": "rk-lab",
      "platform": "rk",
      "mode": "upgrade",
      "firmwarePath": "D:/ProtectedStation/RK/update.img",
      "sha256": "<已批准固件的 SHA-256>",
      "toolRoot": "D:/ProtectedStation/Tools/RK",
      "targetSerial": "<刷机态唯一序列号>",
      "exclusiveUsb": true
    },
    {
      "id": "mtk-lab",
      "platform": "mtk",
      "mode": "download-only",
      "firmwarePath": "D:/ProtectedStation/MTK/download.xml",
      "sha256": "<已批准 XML 及全部依赖的包摘要>",
      "toolRoot": "D:/ProtectedStation/Tools/MTK",
      "targetSerial": "<刷机态唯一序列号>",
      "exclusiveUsb": true
    }
  ]
}
```

无人值守 MCP 工位可登记 RK 整包升级，RK 可登记原始 IMG 的 SHA-256；MTK 可登记仅下载、固件升级或格式化后下载。MTK 必须登记该程序计算的包摘要，不是单独 XML 的哈希。

**格式化后下载会清除设备数据，可能影响配置和校准数据。** 先核对该设备允许擦除，并完成备份。由管理员在受保护的清单中为该设备和固件单独登记一个 MTK 方案，设置 `"mode": "format-all-download"` 和 `"allowDataErase": true`；其余字段仍需填写所批准的目标序列号、固定包摘要及工具路径。其他模式不得填写 `allowDataErase`。更新清单后，按下方步骤用新清单摘要重启同版本执行器；在卓控台选固件不会登记工位。

下面的变量指向可信的已安装程序及其内的 resources\app.asar\electron\lib\firmware-mcp-station.cjs。第一条调用只读取固件并打印包摘要，不接触设备。第二条由工位管理员的受控启动环境执行，传入批准目录及其 SHA-256：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $veyloExe $stationScript '--digest' 'mtk' $approvedFirmwareXml
$stationCatalogDigest = (Get-FileHash -LiteralPath $stationCatalog -Algorithm SHA256).Hash
& $veyloExe $stationScript $stationCatalog $stationCatalogDigest
```

先通过受控启动器向执行器和普通权限卓控台分别提供相同的随机 32 字节密钥（64 位十六进制，环境变量 VEYLO_FIRMWARE_STATION_TOKEN）。不保存到系统全局环境，不写入日志，不发送给 Agent。卓控台本体需要正常启动，不传入 ELECTRON_RUN_AS_NODE。未部署执行器时，MCP 不能发起刷机。

## 每次刷机

选择原 MCP 帮助入口内的「固件刷机」范围。先用 `firmware_status` 查看工位和已登记方案。若 `canRunFromMcp: false`，先由管理员检查执行器是否在线、是否加载了批准的工位清单；不要去桌面选包当作登记。选中已有匹配方案时，不用每次再运行 `firmware_prepare`。用户明确要求写入后，用 `firmware_flash` 提交方案的 `profileId` 和本次 UUID v4 `requestId`。

只有在用户明确同意**本次格式化擦除**时，才可以为已批准的格式化方案额外传入 `"confirmDataErase": true`。泛泛的「刷机」请求不算擦除确认；普通模式不传这个字段。提交后只查询状态，按提示断电、上电，无需回到卓控台或处理逐次 UAC；提交超时先查状态，不换请求 ID 重试。目标不唯一、不匹配或等待超时时会停止，MTK 不回退到自动选口。`written` 表示工具确认写入完成，不代表设备已经开机验证。

若执行器异常退出，运行锁将保留。只有管理员确认执行器和厂商工具已退出、设备不在写入后才能恢复工位，不删除请求记录来重试。每种设备和厂商工具组合首次启用前要用可恢复样机验收：运行时不弹逐次授权，写入前能固定正确设备、接错设备不会写入。模拟验收不代表实机验收。
