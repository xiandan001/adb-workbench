// The preview and the main process must agree on the exact destination.
function segment(value) {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s || s.length > 255 || s === '.' || s === '..' ||
      /[\\/:*?"<>|#%\p{Cc}\p{Cf}]/u.test(s)) return '';
  try { return encodeURIComponent(s); } catch { return ''; }
}

export function serviceBase(input, svn = false) {
  if (typeof input !== 'string' || input.length > 2048 || /[\\?#\p{Cc}\p{Cf}]/u.test(input)) return '';
  const parts = /^(https?|svn):\/\/([^/]+)(\/.*)?$/i.exec(input.trim());
  if (!parts || parts[2].includes('@') || (!svn && parts[1].toLowerCase()==='svn')) return '';
  try {
    const url = new URL(input.trim());
    if (!url.hostname || url.username || url.password) return '';
    const trail = (parts[3]||'').replace(/\/+$/,'');
    const dirs = trail ? trail.slice(1).split('/').map(v=>segment(decodeURIComponent(v))) : [];
    if (dirs.some(v=>!v)) return '';
    return [url.protocol+'//'+url.host,...dirs].join('/');
  } catch { return ''; }
}

export function svnTarget({repository,parent,subdir},name) {
  const parts = [serviceBase(repository,true),segment(parent),segment(subdir),segment(name)];
  return parts.every(Boolean) && typeof name==='string' && name===name.trim() && /\.apk$/i.test(name)
    ? parts.join('/') : '';
}
