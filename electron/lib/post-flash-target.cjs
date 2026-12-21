const { explicitTransport } = require('./firmware-direct-binding.cjs');
const { parseAdbDeviceRows } = require('./adb-device-parser.cjs');
const { deviceComparisonIdentity } = require('./task-run-manifest.cjs');

const serialHash = id => deviceComparisonIdentity({ roSerialno: id }).roSerialno;
const credible = id => typeof id === 'string' && /^[a-z0-9_-]{6,128}$/i.test(id) &&
  Boolean(serialHash(id)) && !/^(.)\1+$/i.test(id);

// A cold MTK download may have no Windows port in its write receipt. In that
// case never choose between new arrivals, even when only one is authorized.
async function verifyBootTarget(receipt, station, inventory, adb, report = () => {}) {
  const reject = reason => { report(reason); return null; };
  if (!inventory?.ok || !Array.isArray(inventory.adb))
    return reject(inventory?.code === 'usb-address-ambiguous' ? 'ambiguous' : 'usb');
  const { profile, location, product, serial, preexisting, preexistingSerials } = receipt;
  if (!product || (station ? !credible(station.deviceId) : !profile)) return reject('mismatch');
  const expected = station?.deviceId || serial;
  if (!location && !expected && (receipt.platform !== 'mtk' || !Array.isArray(preexisting))) return reject('mismatch');
  const fresh = row => !preexisting?.includes(row.location) && !preexistingSerials?.includes(row.serial);
  const candidates = inventory.adb.filter(row => location ? row.location === location :
    expected ? row.serial === expected : fresh(row));
  if (!candidates.length) return reject('no-adb');
  if (candidates.length !== 1) return reject('ambiguous');
  const [row] = candidates;
  if (!row.location || !credible(row.serial) || !fresh(row) || (serial && serial !== row.serial) ||
      (expected && expected !== row.serial) || (profile && !profile.adbVids.includes(row.vid))) return reject('mismatch');
  if (inventory.adb.filter(item => item.serial === row.serial || item.location === row.location).length !== 1 ||
      [...(inventory.rk || []), ...(inventory.mtk || [])].some(item => !location || item.location === row.location))
    return reject('ambiguous');
  const hash = serialHash(row.serial);
  if (receipt.pin && (receipt.pin.hash !== hash || receipt.pin.location !== row.location)) return reject('mismatch');
  // Keep this binding private to the original write, including across rechecks.
  if (profile && !receipt.pin) receipt.pin = { hash, location: row.location };

  const list = await adb(['devices', '-l'], { timeoutMs: 2500 });
  if (!list?.ok) return reject('adb-error');
  const devices = parseAdbDeviceRows(list.stdout);
  const matches = devices.filter(item => item.id === row.serial);
  if (matches.length > 1) return reject('ambiguous');
  if (!matches.length) return reject('no-adb');
  const { status } = matches[0];
  if (status !== 'device') return reject(['unauthorized', 'no permissions'].includes(status) ? 'unauthorized' : 'offline');
  const transport = explicitTransport(list, row.serial);
  if (!transport || devices.filter(item => item.detail.split(/\s+/).includes('transport_id:' + transport.id)).length !== 1)
    return reject('ambiguous');
  const products = transport.detail.split(/\s+/).filter(token => token.startsWith('product:'));
  if (products.length !== 1 || products[0] !== 'product:' + product) return reject('mismatch');
  return { transport: transport.id, location: row.location, hash, identity: row.identity };
}

module.exports = { credible, serialHash, verifyBootTarget };
