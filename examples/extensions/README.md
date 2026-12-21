# 诊断扩展示例（API 2）

1. 工作台 → 右上角设置 → 扩展 → 试用内置示例，或者点击「安装或更新」选择 `android-health.signed.json`。
2. 核对发布者、权限和签名公钥 SHA-256：`e05fde7bc3c70975366be6df8eb7e9768c1673499ff9587c23e107157f234425`。示例使用一次性密钥，私钥未保存。验签只能证明签名与内容对应，安装第三方扩展还要独立核对发布者指纹。
3. 选择「排查崩溃与卡顿」，粘贴下列合成内容后点「运行规则」。应命中 3 行；崩溃与无响应 1 次、重复丢帧 2 次。「生成稳定性简报」只统计崩溃/无响应，能复制文本。「打开 Perfetto」仅进入页面。

```text
[mock] ANR in com.demo
FATAL EXCEPTION: main
Skipped 18 frames
Skipped 42 frames
```

## 创建自己的扩展

复制 `android-health.manifest.json`，修改标识（反向域名）、发布者、名称、版本和规则。不要沿用示例身份。使用项目支持的 Node.js，在仓库根执行下列命令；请将 PRIVATE.pem 替换为仓库外只有本人能访问的私有路径。密钥不要提交、共享或随包分发。命令不会覆盖已有文件。

```text
node scripts/extension-pack.mjs keygen PRIVATE.pem
node scripts/extension-pack.mjs sign my.manifest.json PRIVATE.pem my.signed.json
node scripts/extension-pack.mjs verify my.signed.json
```

- API 2 的 `requires.min` 与 `max` 是含端点的三段式应用版本。更新沿用原公钥、发布者和 pluginId，递增版本；新增权限会高亮，更新保持停用状态。
- 权限必须与操作完全匹配。`navigate:perfetto` 指定允许打开的页面，`input:text` 只允许处理用户当次粘贴或选择的 UTF-8 文本，`output:report` 允许按声明的章节生成纯文本，复制由用户点击。没有网络、文件路径、系统命令、设备控制或自定义脚本接口。
- diagnose / report 的规则按行匹配。any 任意一个词命中，all 须全中；两者同时设置时都要满足，exclude 可否决。默认不区分大小写，caseSensitive 可开启精确大小写。minimum 默认 1；计数按命中行，不按出现次数。severity 为 error、warning 或 info，suggestion 仅作建议。
- 最多 24 个操作，每操作最多 20 条规则，各条件最多 6 个字面词。报告章节限 counts、observations、recommendations。按块读取大文件；单行超过 1,048,576 个 UTF-16 单元会报错，不报告部分结果。计数覆盖全部输入，每条规则显示前 4 个样本、每行至多 260 个字符。停用、关闭或取消即终止专属 Worker。
