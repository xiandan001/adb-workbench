import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export const DEVICE_OPERATION_ERROR_TTL_MS = 30_000;

export function createDeviceOperationErrorExpiry({ setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const timers = new Map();
  const cancel = deviceId => {
    const pending = timers.get(deviceId);
    if (!pending) return;
    timers.delete(deviceId);
    clearTimer(pending.timer);
  };
  return {
    schedule(deviceId, onExpire) {
      cancel(deviceId);
      const pending = {};
      timers.set(deviceId, pending);
      pending.timer = setTimer(() => {
        // A cancelled callback may already be queued; it must not dismiss its replacement.
        if (timers.get(deviceId) !== pending) return;
        timers.delete(deviceId);
        onExpire(deviceId);
      }, DEVICE_OPERATION_ERROR_TTL_MS);
    },
    cancel,
    clear() { for (const deviceId of timers.keys()) cancel(deviceId); },
  };
}

export default function useDeviceOperationErrors() {
  const [errors, setErrors] = useState({});
  const expiry = useMemo(() => createDeviceOperationErrorExpiry(), []);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; expiry.clear(); };
  }, [expiry]);

  const forget = useCallback(deviceId => setErrors(previous => {
    if (!Object.hasOwn(previous, deviceId)) return previous;
    const next = { ...previous };
    delete next[deviceId];
    return next;
  }), []);
  const showError = useCallback((deviceId, message) => {
    if (!mounted.current) return;
    setErrors(previous => ({ ...previous, [deviceId]: message }));
    expiry.schedule(deviceId, forget);
  }, [expiry, forget]);
  const dismissError = useCallback(deviceId => {
    expiry.cancel(deviceId);
    if (mounted.current) forget(deviceId);
  }, [expiry, forget]);
  return { errors, showError, dismissError };
}
