// A session ID changes on reconnect; the verified remote identity does not.
// Keep names and endpoints out of the preference key itself.
export function folderIdentity({profileId,host,port,username,fingerprint}) {
  return profileId && host && Number.isInteger(port) && username && fingerprint
    ? JSON.stringify([profileId,host,port,username,fingerprint]) : null;
}

export async function favoriteKey(identity) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
  return 'adb-workbench.ssh-folder-stars.v1:'+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
}

export function readFavorites(key,storage) {
  if (!key) return [];
  const saved = JSON.parse((storage || globalThis.localStorage).getItem(key) || '[]');
  if (!Array.isArray(saved) || saved.some(item=>typeof item!=='string' || !item.startsWith('/') ||
      item.includes('\0') || item.split('/').includes('..') || item.length>8192)) throw Error('INVALID_SSH_FAVORITES');
  return [...new Set(saved)].slice(0,12);
}

export function changeFavorite(key,path,remove,cached,storage) {
  // Always merge against the latest saved list, not a possibly hidden tab's view.
  const latest=(key ? readFavorites(key,storage) : cached).filter(item=>item!==path);
  const next=remove ? latest : [path,...latest].slice(0,12);
  if (key) (storage || globalThis.localStorage).setItem(key,JSON.stringify(next));
  return next;
}
