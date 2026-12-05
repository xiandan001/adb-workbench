import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceOperationErrorExpiry, DEVICE_OPERATION_ERROR_TTL_MS } from '../src/shared/useDeviceOperationErrors.js';

function fixture() {
  let clock = 0, timerId = 0;
  const timers = new Map();
  const expired = [];
  const expiry = createDeviceOperationErrorExpiry({
    setTimer(callback, delay) {
      timers.set(++timerId, { callback, fireAt: clock + delay, cancelled: false });
      return timerId;
    },
    clearTimer(id) { timers.get(id).cancelled = true; },
  });
  return {
    expiry, expired, timers,
    show(deviceId) { expiry.schedule(deviceId, id => expired.push(id)); return timerId; },
    advance(ms) {
      clock += ms;
      for (const [id, timer] of timers) if (timer.fireAt <= clock) {
        timers.delete(id);
        if (!timer.cancelled) timer.callback();
      }
    },
  };
}

test('device banners expire independently within 30 seconds; repeating a banner resets only that device', () => {
  const f = fixture();
  assert.equal(DEVICE_OPERATION_ERROR_TTL_MS, 30_000);
  const old = f.show('device-1');
  f.show('device-2');
  f.advance(20_000);
  f.show('device-1');
  // Simulate a replaced timer callback that was already queued before cancel.
  f.timers.get(old).callback();
  f.advance(9_999);
  assert.deepEqual(f.expired, []);
  f.advance(1);
  assert.deepEqual(f.expired, ['device-2']);
  f.advance(19_999);
  assert.deepEqual(f.expired, ['device-2']);
  f.advance(1);
  assert.deepEqual(f.expired, ['device-2', 'device-1']);
});

test('manual close and component cleanup cancel both pending and already queued callbacks', () => {
  const f = fixture();
  const manuallyClosed = f.show('device-1');
  const unmounted = f.show('device-2');
  f.expiry.cancel('device-1');
  f.timers.get(manuallyClosed).callback();
  assert.equal(f.timers.get(manuallyClosed).cancelled, true);
  assert.equal(f.timers.get(unmounted).cancelled, false);
  f.expiry.clear();
  f.timers.get(unmounted).callback();
  assert.equal(f.timers.get(unmounted).cancelled, true);
  f.advance(30_000);
  assert.deepEqual(f.expired, []);
});
