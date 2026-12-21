// Operations belong to the connection on which they were requested. Even a
// verified reconnect to the same physical board does not inherit a pending action.
export function connectionIsCurrent(binding, devices) {
  return devices.some(row => row.id === binding.id && row.status !== 'unconfirmed' &&
    row.generation === binding.generation && row.transportId === binding.transportId &&
    row.serverSession === binding.serverSession);
}
