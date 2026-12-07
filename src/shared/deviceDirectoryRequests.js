const emptyListing = Object.freeze({});

export function directoryListing(entries, device) {
  const record = entries[device.id];
  return record?.generation === (device.generation ?? 0) ? record : emptyListing;
}

export function createDirectoryLoader(read, publish) {
  const pending = new Map();
  return function browse(device, path) {
    const id = device.id, generation = device.generation ?? 0;
    const prior = pending.get(id);
    if (prior?.path === path && prior.generation === generation) return prior.promise;
    const request = { generation, path };
    pending.set(id, request);
    publish(device, { loading: true, error: '' });
    request.promise = (async () => {
      try {
        const result = await read(id, path);
        if (pending.get(id) === request) {
          publish(device, { path: result.currentPath, items: result.items, loaded: true, loading: false, error: '' });
        }
      } catch (error) {
        if (pending.get(id) === request) publish(device, { loading: false, error: error.message });
      } finally {
        if (pending.get(id) === request) pending.delete(id);
      }
    })();
    return request.promise;
  };
}
