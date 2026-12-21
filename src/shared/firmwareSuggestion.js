// Convenience defaults only. Filename hints are never device or flash proofs.
export function firmwareSuggestion(file,items,board){
  const product=file.verification?.board||board||'';
  const family=items.filter(row=>product&&row.product===product);
  const last=family[0];
  const stem=(file.fileName||'').replace(/\.(img|xml)$/i,'');
  const hardware=stem.match(/(?:^|[_-])(?:hw|rev)[._-]?([A-Za-z0-9.]+)(?:_|-|$)/i)?.[1]||
    (last&&family.every(row=>row.hardware===last.hardware)?last.hardware:'');
  const related=family.find(row=>row.hardware===hardware);
  const build=stem.match(/(?:^|[_-])((?:v|build)?\d+[.]\d+(?:[.]\d+){0,3}|(?:v|build)\d{3,})(?:_|-|$)/i)?.[1]||'';
  return {product,hardware,build,order:(related?.order||0)+1,parent:related?.order||0,
    branch:related?.branch||'main',channel:related?.channel||'test'};
}

export function chipLabel(chip) {
  return chip === '0x33353736' ? 'RK3576' : chip;
}
