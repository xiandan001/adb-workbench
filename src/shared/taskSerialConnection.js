import { tr } from './i18n.js';
import { normalizeConfig } from './serialSettings.js';

export const taskSerialCanConnect = connection => Boolean(connection && !connection.busy && !connection.active &&
  ['disconnected', 'error'].includes(connection.status));
export const taskSerialCanDisconnect = connection => Boolean(connection?.status === 'connected' && connection.sessionId && !connection.busy);

function connectionIdentity(connection) {
  return connection?.status === 'connected' && connection.sessionId ? JSON.stringify([connection.sessionId, connection.path, connection.baudRate]) : '';
}

export function createTaskSerialConnection({ api, onState, onConnectionChange, onBusyChange }) {
  let state = { connection: null, ports: [], statusError: '', listError: '', actionError: '', refreshing: false, pending: '' };
  let stopped = false, ready = false, revision = 0, statusRequest = null, listRequest = null;
  const update = patch => {
    if (stopped) return;
    state = { ...state, ...patch };
    onState(state);
  };

  function readStatus(force = false) {
    if (stopped || (state.pending && !force)) return Promise.resolve();
    if (!force && statusRequest) return statusRequest;
    const at = ++revision;
    const read = Promise.resolve().then(async () => {
      if (stopped) return;
      const result = await api?.taskRs232Connection?.();
      if (stopped || at !== revision) return;
      if (!result?.ok || !result.connection) throw new Error(result?.error || tr('串口服务不可用，请使用桌面版本并重启后重试'));
      const next = result.connection;
      const changed = ready && connectionIdentity(state.connection) !== connectionIdentity(next);
      ready = true;
      update({ connection: next, statusError: '' });
      if (changed) onConnectionChange?.(next);
    }).catch(error => {
      if (at === revision) update({ statusError: error.message });
    }).finally(() => { if (statusRequest === read) statusRequest = null; });
    statusRequest = read;
    return read;
  }

  function listPorts() {
    if (stopped) return Promise.resolve();
    if (listRequest) return listRequest;
    const list = Promise.resolve().then(async () => {
      if (stopped) return;
      const result = await api?.serialListPorts?.();
      if (!result?.success || !Array.isArray(result.ports)) throw new Error(result?.error || tr('无法读取串口，请检查驱动后刷新'));
      const ports = new Map();
      for (const port of result.ports) if (typeof port?.path === 'string' && port.path && !ports.has(port.path)) ports.set(port.path, port);
      update({ ports: [...ports.values()], listError: '' });
    }).catch(error => update({ listError: error.message })).finally(() => {
      listRequest = null;
      update({ refreshing: false });
    });
    listRequest = list;
    update({ refreshing: true });
    return list;
  }

  async function mutate(operation, path, config) {
    if (stopped || state.pending || state.statusError) return false;
    const connection = state.connection;
    if (operation === 'connect' ? !taskSerialCanConnect(connection) || state.refreshing || state.listError || !state.ports.some(port => port.path === path) :
      !taskSerialCanDisconnect(connection)) return false;
    const request = { workspace: 'rs232', taskTarget: true };
    ++revision; // Any earlier poll belongs to the previous connection state.
    update({ pending: operation, actionError: '' });
    onBusyChange?.(true);
    try {
      const result = operation === 'connect' ? await api?.serialConnect?.({ ...request, path, config: normalizeConfig(config) }) :
        await api?.serialDisconnect?.({ ...request, expectedSessionId: connection.sessionId });
      if (!result?.success) throw new Error(result?.error || tr('串口服务不可用，请使用桌面版本并重启后重试'));
      return true;
    } catch (error) {
      update({ actionError: error.message });
      return false;
    } finally {
      if (!stopped) await readStatus(true);
      update({ pending: '' });
      if (!stopped) onBusyChange?.(false);
    }
  }

  return {
    refresh: () => Promise.all([readStatus(), listPorts()]),
    readStatus,
    connect: (path, config) => mutate('connect', path, config),
    disconnect: () => mutate('disconnect'),
    dispose() {
      if (stopped) return;
      stopped = true;
      if (state.pending) onBusyChange?.(false);
    },
  };
}
