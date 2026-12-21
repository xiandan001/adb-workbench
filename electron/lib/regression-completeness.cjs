'use strict';

const { tr } = require('./localization.cjs');
const keys = ['props', 'packages', 'logcat', 'crash', 'performance'];
const names = () => ({
  props: tr('系统属性'), packages: tr('应用清单'), logcat: tr('设备日志'),
  crash: tr('崩溃日志'), performance: tr('性能快照')
});

function sources(snapshot, indexed = false) {
  const labels = names();
  return keys.map(key => {
    const check = snapshot.checks?.[key];
    let state = ['collected', 'error', 'skipped'].includes(check?.state) ? check.state : 'unknown';
    const required = !(key === 'performance' && snapshot.performanceSkipped === true ||
      key === 'crash' && snapshot.platform === 'harmony');
    if (!required) state = 'skipped';
    else if (state === 'skipped') state = 'unknown';
    if (!indexed && state === 'collected') {
      const invalid = {
        props: !Object.keys(snapshot.props || {}).length || snapshot.propertyErrors?.length,
        packages: !Array.isArray(snapshot.packages) || snapshot.packageError || snapshot.versionMetadataIncomplete,
        logcat: !snapshot.logSamples?.logcat,
        crash: !snapshot.logSamples?.crash,
        performance: !snapshot.performance || snapshot.performanceError
      };
      if (invalid[key]) state = 'error';
    }
    return {key, label:labels[key], required, state, code:check?.code || '',
      from:check?.from || null, to:check?.to || null, ref:check?.ref || ''};
  });
}

function coverage(before, after) {
  const baseline = sources(before);
  return sources(after).map((row,index) => {
    const base = baseline[index];
    const paired = base.state === 'collected' && row.state === 'collected';
    const verdict = !row.required ? 'skipped' : paired ? 'passed' : 'unverified';
    const reasons = [];
    if (verdict === 'unverified') {
      if (base.state !== 'collected') reasons.push(tr('基线证据不足'));
      if (row.state !== 'collected') reasons.push(tr('本次采集不完整'));
    }
    return { ...row, baseline:base.state, current:row.state, verdict, reason:reasons.join(' / '),
      baselineCode:base.code, baselineRef:base.ref, baselineFrom:base.from, baselineTo:base.to };
  });
}

function finalize(diff, rows, current) {
  for (const row of rows) {
    const { key } = row;
    if (row.verdict === 'skipped') continue;
    const failures = [];
    if (key === 'props') {
      for (const item of diff.propDiffs) failures.push(item.severity || 'medium');
    } else if (key === 'packages') {
      const { added, removed, changed } = diff.packageDiff;
      if (removed.some(item => item.system)) failures.push('high');
      else if (removed.length || added.length || changed.length) failures.push('medium');
    } else if (key === 'performance') {
      failures.push(...diff.performanceDiff.warnings.map(item=>item.severity));
    } else {
      failures.push(...(current.logSamples?.[key]?.issues || []).map(item=>item.severity));
    }
    if (failures.includes('high')) row.verdict = 'failed';
    else if (row.verdict === 'passed' && failures.includes('medium')) row.verdict = 'attention';
  }
  const missing = rows.filter(item => item.required && (item.current !== 'collected' || item.baseline !== 'collected'));
  const failed = diff.highCount > 0 || rows.some(r => r.verdict === 'failed');
  const status = failed ? 'failed' : missing.length ? 'unverified' : diff.mediumCount > 0 ? 'attention' : 'passed';
  if (missing.length) {
    const message = tr('证据不足，未验证：{0}', {0:missing.map(row=>row.label).join(' / ')});
    diff.summary = diff.findings.length ? diff.summary + '；' + message : message;
  }
  return { ...diff, status, coverage:rows, coverageMissing:missing.length };
}

module.exports = { sources, coverage, finalize };
