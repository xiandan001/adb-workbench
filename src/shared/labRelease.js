// Operate only on the main-process quality report: never count a simulator,
// missing receipt or exclusion as a passing test.
export function assessRelease(report, group) {
  const included = group.runs.map(run => run.taskId);
  const excluded = report.excluded.filter(run =>
    !run.firmware || run.firmware === group.firmware);
  const blockers = group.runs.filter(run => run.decision === 'block');
  const missing = group.runs.filter(run => run.decision === 'review' || run.uncovered || run.cancelled);
  const partial = Boolean(report.command || report.from || report.to || report.model);
  const verdict = blockers.length || group.decision === 'block' ? 'block' :
    !included.length || excluded.length || partial || missing.length || !group.checks?.complete ||
    group.decision !== 'pass' ? 'review' : 'pass';
  return { included, excluded, blockers, missing, partial, verdict };
}

export function crossChecks(report, group) {
  if (!group.failed && !group.uncovered && !group.cancelled && group.decision === 'pass') return [];
  const axis = report.axis;
  const controls = axis === 'date' ? [] : report.groups.filter(other =>
    other.key !== group.key && other.decision === 'pass' && other.checks?.complete && !other.failed &&
    (axis === 'station' ? group.firmware && other.firmware === group.firmware :
      axis === 'firmware' && group.station && other.station === group.station));
  const rows = [];
  if (!group.checks?.complete || group.failed && group.success || !group.checks?.enough) rows.push({ kind:'repeat' });
  if (group.failed) {
    if (controls.length) {
      rows.push({ kind:axis === 'station' ? 'station' : 'firmware', value:controls.at(-1).key, observed:true });
    }
    if (!rows.some(r=>r.kind==='station')) rows.push({kind:'station'});
    rows.push({ kind:'device' });
    if (!rows.some(r=>r.kind==='firmware')) rows.push({kind:'firmware'});
    rows.push({ kind:'transport' });
    rows.push({ kind:'script' });
  }
  return rows;
}
