// Match every word, independently of the order in a Gradle variant name.
export function filterVariants(variants, query, kind = '') {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length && !kind) return variants;
  return variants.filter(row => {
    const name = row.name.toLowerCase();
    if (kind && (row.buildType ? row.buildType.toLowerCase() !== kind : !name.endsWith(kind))) return false;
    return words.every(word => name.includes(word));
  });
}

export function toggleVariants(selected, rows, checked) {
  const next = new Set(selected);
  for (const { name } of rows) {
    if (checked) next.add(name);
    else next.delete(name);
  }
  return next;
}

export function batchItems(variants, selected, overrides) {
  return variants.filter(row => selected.has(row.name)).map(({name,packageName}) => ({
    variant:name, packageName:packageName||'', signingConfig:overrides.get(name)?.signingConfig||'',
  }));
}
