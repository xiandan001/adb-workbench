import {tr} from './i18n.js';

const errors = {
  'flash-adapter-unavailable': () => tr('未检测到刷机适配器，请检查工具与驱动。'),
  'flash-backend-unavailable': () => tr('未找到可用的直刷工具，请检查厂商工具。'),
  'flash-preflight-not-verified': () => tr('未开始刷机：固件校验未通过'),
  'flash-preflight-failed': () => tr('未开始刷机：固件校验未通过'),
  'flash-transfer-unconfirmed': () => tr('固件传输结果未确认，请检查连接和设备状态。'),
  'flash-verification-unavailable': () => tr('已写入，启动待验证'),
  'flash-preparation-failed': () => tr('未能准备固件，请检查磁盘空间、文件权限和工具状态。'),
  'flash-plan-not-ready': () => tr('设备或固件已变化，请重新核对后开始。'),
  'flash-cancelled': () => tr('已取消'),
  'flash-profile-unverified': () => tr('此平台尚未开放直刷，请使用厂商工具。'),
  'flash-busy': () => tr('已有刷机任务在运行。'),
  'flash-reconcile-required': () => tr('上次刷机待核对。请确认原操作已结束、厂商工具已退出，再点击刷机按钮重新准备。'),
  'flash-firmware-unavailable': () => tr('请重新选择并预检固件。'),
  'flash-tool-unavailable': () => tr('未找到可用的直刷工具，请检查厂商工具。'),
  'flash-usb-unavailable': () => tr('无法读取刷机 USB 状态，请检查设备连接。'),
  'flash-plan-changed': () => tr('设备或固件已变化，请重新核对后开始。'),
  'flash-target-unavailable': () => tr('无法确认原目标，请检查连接并重试。'),
  'flash-no-compatible-target': () => tr('未识别到与固件匹配的刷机设备。'),
  'flash-profile-no-match': () => tr('该固件尚未完成应用内直刷验收，可使用厂商工具。'),
  'flash-firmware-content-unverified': () => tr('固件结构检查通过，但整包内容与已验收的直刷版本不一致。请选择已验收固件，或使用厂商工具。'),
  'flash-firmware-review-required': () => tr('本次核对已失效，请重新核对固件。'),
  'flash-anchor-required': () => tr('无法确认原目标，请检查连接并重试。'),
  'flash-mtk-port-unknown': () => tr('未能确认 MTK 下载端口。请只连接这一台设备，保持同一 USB 口，重试等待上电。'),
  'flash-mtk-receive-timeout': () => tr('MTK 等待设备响应超时或传输中断，写入未完成。请检查 USB 连接和设备供电。'),
  'flash-mtk-write-failed': () => tr('MTK 厂商工具报告写入失败，设备上的固件可能不完整。请检查设备状态和刷机日志。'),
  'flash-mtk-auto-target-present': () => tr('单设备自动直刷要求其他刷机设备先断开，目标设备先断电。'),
  'flash-rk-auto-target-present': () => tr('已检测到刷机设备。请断开其他刷机设备，让目标设备断电后重新准备。'),
  'flash-rk-auto-target-unconfirmed': () => tr('未能唯一确认 RK 刷机设备。请只保留一台目标设备，断电后重新准备。'),
  'flash-rk-storage-unverified': () => tr('未能核实 RK 芯片或存储。请检查驱动和 USB 连接后重试。'),
  'flash-vendor-busy': () => tr('厂商刷机工具仍在运行。请等待现有任务结束并关闭工具。'),
  'flash-mode-mismatch': () => tr('刷机工具执行模式与所选模式不一致，未确认刷写结果。'),
  'flash-loader-request-failed': () => tr('暂时无法进入刷机模式，请检查目标设备的 USB 调试连接。'),
  'flash-firmware-missing-files': () => tr('固件缺少配套文件，请解压完整固件包后重新选择。'),
  'flash-firmware-space': () => tr('准备固件所需的磁盘空间不足，请释放空间后重试。'),
  'flash-firmware-read-failed': () => tr('无法读取固件，请检查文件是否可读，或复制到本机后重试。'),
  'flash-firmware-changed': () => tr('固件文件已变化，请重新选择并预检。'),
  'flash-platform-mismatch': () => tr('当前选择与固件或设备的刷机平台不匹配，未启动写入。'),
  'flash-completion-unconfirmed': () => tr('写入结果未确认，请检查设备和厂商工具。'),
  'flash-boot-unverified': () => tr('请检查设备能否启动，并核对固件版本。'),
  'flash-wait-expired': () => tr('等待刷机设备超时，可再次开始。'),
};

export function diagnoseFlash(code) {
  const known=Object.hasOwn(errors,code);
  const message=known?errors[code]():tr('固件刷机操作未完成，请重试。');
  if(!known)return {message,action:'tools'};
  if(/firmware-(?:changed|unavailable|read-failed|missing-files|content-unverified)|profile-no-match|preflight|platform-mismatch/.test(code))
    return {message,action:'file'};
  if(/usb|storage-unverified|target-|mtk-port|anchor|wait-expired/.test(code))return {message,action:'detect'};
  if(/tool|adapter|backend|vendor|profile-unverified|mode-mismatch|transfer|completion|preparation/.test(code))return {message,action:'tools'};
  return {message};
}
