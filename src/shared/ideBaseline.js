// Old captures have no project label. Prefer a named match over legacy data;
// never use an unverified app or a known conflicting device/project.
export function matchesIdeBaseline(session, device, application, projectName) {
  const proof = device?.proof;
  const saved = session?.conditions;
  return Boolean(device?.id && session?.deviceId === device.id && application && saved?.packageName === application &&
    !session.automatic && !session.unsaved && ['completed', 'partial'].includes(session.status) &&
    !(proof?.assetKey && saved.assetKey && proof.assetKey !== saved.assetKey) &&
    !(projectName && session.projectName && projectName !== session.projectName));
}

export function preferredIdeBaseline(rows, device, application, projectName, baselineId) {
  const matches = rows.filter(row => matchesIdeBaseline(row, device, application, projectName));
  return matches.find(row => row.id === baselineId) ||
    matches.find(row => projectName && row.projectName === projectName) || matches[0];
}
