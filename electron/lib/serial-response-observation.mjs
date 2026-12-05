export function serialTimeoutKind(item) {
  if (item?.ackRecordId) return 'final';
  const count = item?.observedRxBytes;
  if (!Number.isSafeInteger(count) || count < 0) return 'unknown';
  return count === 0 ? 'empty' : 'unmatched';
}
