export const WIFI_DETAILS_EXPANDED_KEY = 'adb-workbench.wifi-details-expanded.v1';

export function readWifiDetailsExpanded(storage) {
  try { return (storage ?? globalThis.localStorage)?.getItem(WIFI_DETAILS_EXPANDED_KEY) !== 'false'; }
  catch { return true; }
}

export function rememberWifiDetailsExpanded(expanded, storage) {
  if (typeof expanded !== 'boolean') return;
  try { (storage ?? globalThis.localStorage)?.setItem(WIFI_DETAILS_EXPANDED_KEY, String(expanded)); }
  catch { /* The current dialog can still be toggled without storage. */ }
}
