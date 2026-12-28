// A plain phrase stays literal. Only standalone uppercase operators are special.
export function compileLogText(input) {
  const raw = input?.trim();
  if (!raw) return null;
  const branches = raw.split(/\s+OR\s+/).map(part =>
    part.split(/\s+AND\s+|\s+(?=NOT\s+)/).filter(Boolean).map(fragment => {
      const not = /^NOT\s+/.test(fragment);
      const term = fragment.replace(/^NOT\s+/, '');
      const field = /^(pkg|tag|pid):/i.exec(term);
      return {not, key:field?.[1].toLowerCase(), text:term.slice(field?.[0].length || 0).replace(/^"(.*)"$/, '$1').toLocaleLowerCase()};
    }));
  return entry => {
    let line;
    return branches.some(branch => branch.every(({not,key,text})=>{
      const value = key ? String(key==='pkg' ? entry.pkg || entry.processName || '' : entry[key] ?? '').toLocaleLowerCase()
        : line ??= String(entry.raw || '').toLocaleLowerCase();
      return not !== (key === 'pid' ? value === text : value.includes(text));
    }));
  };
}

export function highlightParts(message, query) {
  if (!query) return [message];
  const pieces = [], lower = message.toLowerCase(), term = query.toLowerCase();
  let from=0;
  for(let at=lower.indexOf(term);at>=0 && pieces.length<60;at=lower.indexOf(term,from)){
    pieces.push(message.slice(from,at),message.slice(at,at+term.length));from=at+term.length;
  }
  pieces.push(message.slice(from));return pieces;
}
