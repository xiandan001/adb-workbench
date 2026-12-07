// Only presentation metadata, never permission, launch, export or mutation authority.
function createPackageInventory({ now = Date.now, maxAge = 15000, maxDevices = 8, maxEntries = 10000 } = {}) {
  const devices = new Map();
  function begin(id, generation) {
    devices.delete(id);
    const token = { generation, started: now(), packages: null };
    devices.set(id, token);
    if (devices.size > maxDevices) devices.delete(devices.keys().next().value);
    return token;
  }
  function finish(id, token, packages) {
    if (devices.get(id) !== token || packages.length > maxEntries) return;
    token.packages = new Map(packages.map(pkg => [pkg.packageName, pkg]));
  }
  function get(id, generation, name) {
    const entry = devices.get(id);
    if (entry && entry.generation === generation && now() - entry.started < maxAge) return entry.packages?.get(name);
    return undefined;
  }
  return { begin, finish, get, invalidate: id => devices.delete(id) };
}

module.exports = { createPackageInventory, inventory: createPackageInventory() };
