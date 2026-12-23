// Keep the original single-session bridge untouched. Extra tabs can only
// dispatch the same typed operations and listen for their own stream.
const serialOperations = {
  serialListPorts:'list', serialSnapshot:'snapshot', serialSubscribe:'subscribe',
  serialConnect:'connect', serialDisconnect:'disconnect', serialSend:'send',
  serialSelfCheck:'self-check', serialTerminalRead:'terminal-read', serialTerminalWrite:'terminal-write',
  serialSave:'save', serialClear:'clear', serialConnectionStatusSubscribe:'connection-status-subscribe',
};
const ipOperations = {
  ipControlRead:'read', ipControlConnect:'connect', ipControlSend:'send',
  ipControlDisconnect:'disconnect', ipControlSaveRecords:'save-records', ipControlClearRecords:'clear-records',
  ipControlConnectionStatusSubscribe:'connection-status-subscribe',
};

export function channelApi(base, channelId) {
  if (!channelId) return base;
  const api = { ...base };
  const listen = (type, callback) => base.onSerialChannelEvent((id, key, data) => {
    if (id === channelId && key === type) callback(data);
  });
  for (const [method, action] of Object.entries(serialOperations)) {
    api[method] = args => base.serialChannelRequest(channelId, action, args);
  }
  for (const [method, action] of Object.entries(ipOperations)) {
    api[method] = args => base.ipChannelRequest(channelId, action, args);
  }
  api.onSerialChanged = callback => listen('serial:changed', callback);
  api.onSerialConnectionStatus = callback => listen('serial:connection-status', callback);
  api.onIpControlViewChanged = callback => listen('ip-control:view-changed', callback);
  api.onIpControlConnectionStatus = callback => listen('ip-control:connection-status', callback);
  api.closeChannel = async () => {
    const serial = await base.serialChannelRequest(channelId, 'close');
    if (!serial?.success) return serial;
    const network = await base.ipChannelRequest(channelId, 'close');
    return network?.ok ? { success:true } : { success:false, error:network?.code };
  };
  return api;
}
