import {tr} from './i18n.js';

const interrupted=()=>tr('操作已中断。请先核对远端结果，再决定是否重试。');

export function svnReason(code){
  return ({
    APK_CHANGED:tr('文件已变更'),APK_MISSING:tr('文件不存在'),
    SVN_CONFLICT:tr('目标地址重复，请修改目录或取消勾选重复项。'),
    FSCP_NOTES:tr('未获取到更新说明，请在批量设置里填写。'),
    SVN_TARGET:tr('请检查 SVN 地址和目录名称。'),
    SVN_CLIENT:tr('找不到 SVN 命令行客户端，请安装并将 svn 加入 PATH 后重试。'),
    SVN_AUTH:tr('请先用本机 SVN 客户端登录此仓库，并确认有写入权限。'),
    SVN_NETWORK:interrupted(),STALE:interrupted(),
    SVN_EXISTS:tr('仓库中已有同名文件，内容不同或无法核验。未覆盖原文件。'),
    SVN_FAILED:tr('上传失败，请检查 SVN 地址、网络、证书和写入权限。'),
    FSCP_TARGET:tr('请检查 FSCP 服务地址。'),
    FSCP_NETWORK:tr('无法确认 FSCP 响应，请检查网络及平台发布记录。'),
    FSCP_REJECTED:tr('FSCP 未确认发布，请核对包名、提交号和平台记录。'),
    FSCP_GIT:tr('无法读取项目的 Git 提交号，请检查项目目录和 Git 环境。'),
    FSCP_RESOURCES:tr('无法安全打包项目资源，请检查文件权限和资源大小。'),
    BUSY:tr('有任务正在运行，请稍后再试。'),
    PACKAGE_MISMATCH:tr('缺少有效包名，请重新构建 APK。'),
  })[code]||tr('操作失败，请重试。');
}
