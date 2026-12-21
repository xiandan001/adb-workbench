import limits from '../../electron/lib/membership-limits.json' with { type: 'json' };
import { isHarmonyDevice, platformLabel } from './devicePlatform.js';
import { historyConnectionAddress } from './wirelessConnection.js';
import { canUseMembershipFeature } from './membershipEntitlements.js';

export function connectionHistoryView(entries, membership, names = {}, query = '') {
  const stored = entries.slice(0, limits.storedConnectionHistoryLimit);
  const visible = canUseMembershipFeature(membership, 'connection-history')
    ? stored : stored.slice(0, limits.freeConnectionHistoryLimit);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = [];
  for (const item of visible) {
    const address = historyConnectionAddress(item);
    const identifier = address || item.deviceId.replace(/^hdc:/, '');
    const platform = platformLabel(item.deviceId);
    const name = String(item.assetKey && names[item.assetKey] || names[item.deviceId] || item.deviceName || '').trim();
    const title = name && name !== item.deviceId && name !== identifier ? name : '';
    if (terms.length) {
      const keywords = [name, item.deviceName, item.deviceId, identifier, platform, item.assetKey,
        isHarmonyDevice(item.deviceId) ? 'hdc' : 'adb', item.type, item.type === 'wifi' ? 'wi-fi' : ''].join(' ').toLowerCase();
      if (!terms.every(term => keywords.includes(term))) continue;
    }
    matches.push({ item, address, identifier, platform, title });
  }
  return { matches, visibleCount: visible.length, lockedCount: stored.length - visible.length, filtering: terms.length > 0 };
}
