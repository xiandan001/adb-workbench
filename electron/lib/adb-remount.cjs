const { tr } = require('./localization.cjs');

// ADB's first remount can prepare overlayfs without remounting partitions
// yet. Neither the word "remount" nor an isolated setup step proves success.
function remountResult(result, output) {
  const text = String(output || '').trim();
  const failed = /\b(?:failed|failure|unsuccessful(?:ly)?|cannot|can't|unable|denied|unsupported|error|partial(?:ly)?|aborted|skipp(?:ed|ing)|refused)\b|\b(?:could|did|can)\s+not\b|\b(?:not supported|not permitted|not remounted|read-only file system|no space left|must be root|requires? root)\b/i;
  const done = /(?:^|\n)\s*(?:remount(?:ing)?\s+(?:succeeded|success(?:ful(?:ly)?)?|completed|done)|successfully remounted(?:\s+all partitions)?|success(?:ful(?:ly)?)?|succeeded)[.!]?\s*$/im;
  const prepared = /\b(?:successfully disabled (?:dm-)?verity|(?:dm-)?verity (?:is )?(?:already )?disabled|overlays? enabled|using overlayfs for \S+)\b/i;
  const reboot = /\b(?:now\s+|please\s+)?reboot (?:your |the )?device (?:for (?:the )?(?:settings|changes) to take effect|to (?:apply|enable|finish))\b|\breboot (?:is )?required\b/i;
  if (result?.ok && !result.timedOut && !result.cancelled && !failed.test(text)) {
    if (reboot.test(text) && (prepared.test(text) || done.test(text))) {
      return {
        success:true, rebootRequired:true,
        message:tr('Remount 设置成功，重启设备后生效。'),
      };
    }
    if (done.test(text)) return { success:true, message:text || tr('Remount 成功') };
  }
  return { success:false, error:text || result?.error || tr('Remount 失败，可能需要先执行 root') };
}

module.exports = { remountResult };
