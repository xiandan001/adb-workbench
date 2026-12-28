import { tr } from './i18n.js';

export function explanation(row, errorMessage) {
  const kind = row.problem?.code;
  if (kind === 'SOURCE_ENCODING' || row.code === 'SOURCE_ENCODING') {
    return row.code === 'SOURCE_ENCODING' ? tr('源码预检发现异常，未启动 Gradle。请核对文件编码或读取权限。')
      : tr('编译器读到了空字节或无效字符。请核对 JDK、文件编码和加密文件的读取权限。');
  }
  const labels = {
    JAVA:tr('Java 编译错误'), KOTLIN:tr('Kotlin 编译错误'), RESOURCE:tr('资源编译失败'),
    CONFIG:tr('构建配置错误'), DEPENDENCY:tr('无法解析依赖，请检查仓库、网络或证书。'),
    JDK:errorMessage('JAVA'), SDK:tr('请检查 Android SDK 配置。'), SIGNING:errorMessage('SIGNING'),
  };
  return labels[kind] || errorMessage(row.code || 'BUILD');
}
