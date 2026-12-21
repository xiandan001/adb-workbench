const {tr} = require('./localization.cjs');
const {resolveDeviceRef} = require('./device-registry.cjs');

// The owning service supplies a closure bound to one live operation. Only a
// display label, device and navigation ID leave the main process.
function createRuntimeActivities(registry) {
  function begin(kind, title, deviceId, cancel, targetId, settings) {
    const page = {mirror:'devices', logs:'logs', performance:'performance', transfer:'ssh'}[kind];
    let id, generation, cancelled = false;
    if (deviceId) {
      try { generation = resolveDeviceRef(deviceId, {requireBinding:true}).generation; }
      catch { /* Still allow stopping the exact resource, but never offer a direct restart. */ }
    }
    try {
      id = registry.begin({kind, title, deviceId, target:{page, deviceId, id:targetId, generation, ...settings},
        cancel:async () => {
          cancelled = true;
          try {
            const result = await cancel();
            if (result?.ok === false) cancelled = false;
            return result;
          } catch (error) { cancelled = false; throw error; }
        }});
    } catch { return null; } // A full activity list must not interrupt an existing stream.
    return {
      update:patch => registry.update(id, patch),
      finish:status => registry.finish(id, {status:cancelled && kind !== 'transfer' ? 'cancelled' : status}),
    };
  }

  const transfers = new Map();
  function transfer(row, files) {
    let task = transfers.get(row.id);
    if (['completed','failed','cancelled','conflict'].includes(row.status)) {
      task?.finish(row.status === 'conflict' ? 'failed' : row.status);
      transfers.delete(row.id);
      return;
    }
    if (!task) {
      const transferId = row.id;
      const title = row.direction === 'upload' ? tr('上传文件') : tr('下载文件');
      task = begin('transfer', title, '', () => files.cancelTransfer({transferId}), transferId);
      if (!task) return;
      transfers.set(row.id, task);
    }
    const progress = row.total > 0 ? Math.floor(100 * row.bytes / row.total) : null;
    if (task.progress === progress) return;
    task.progress = progress;
    task.update({progress});
  }
  return { begin, transfer };
}
module.exports = { createRuntimeActivities };
