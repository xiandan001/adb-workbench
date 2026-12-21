import requirements from '../../electron/lib/membership-entitlements.json' with { type: 'json' };

// Access still requires a verified grant. A pending/failed check is not a
// verdict that the user is on the free plan.
export function membershipReadState(status) {
  if (!status || status.reason === 'loading') return 'loading';
  if (typeof status.activated !== 'boolean' ||
      ['vip_status_failed', 'machine_id_failed', 'status_unavailable', 'not_ready'].includes(status.reason)) return 'unavailable';
  return 'ready';
}

export function canUseMembershipFeature(status, feature) {
  const requirement = Object.hasOwn(requirements, feature) ? requirements[feature] : null;
  if (requirement === 'available') return true;
  return status?.activated === true &&
    (requirement === 'activated' || requirement === 'vip' && status.scope === 'vip');
}
