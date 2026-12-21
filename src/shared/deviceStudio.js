import { tr } from './i18n.js';
import { connectionTarget } from './deviceDiscovery.js';

export const STUDIO_EVENT = 'workbench:device-studio';
export const targetKey = row => JSON.stringify(connectionTarget(row));
export const isReadable = row => row?.status === 'device' && Number.isSafeInteger(row.generation)
  && (row.transport === 'hdc' || Boolean(row.transportId && row.serverSession)) && row.linkState !== 'checking';
export const labelFor = (row, names) => row.assetName || names?.[row.id] || row.model || row.id;
export const stableKey = row => row?.linkState !== 'conflict' && /^asset:[a-f0-9]{64}$/.test(row?.proof?.assetKey) ? row.proof.assetKey : '';
export const openStudio = (deviceId, section) => window.dispatchEvent(new CustomEvent(STUDIO_EVENT, { detail: { deviceId, section } }));

// The panel owns these references. A new transport cannot inherit a baseline
// just because its model, IP address or display name matches.
export function sessionSample(previous, row, sample, pin = false) {
  const key = targetKey(row);
  const baseline = !pin && previous?.key === key && previous.baseline || sample;
  return { key, baseline, latest: sample };
}

export function studioError(code) {
  if (code === 'CHANGED') return tr('设备连接已变化，请重新核对目标后重试。');
  if (code === 'BUSY') return tr('设备忙，请稍后重试。');
  if (code === 'MEMBERSHIP') return tr('请先在会员中心激活。');
  if (code === 'UNSUPPORTED') return tr('该操作不支持当前目标平台。');
  return tr('未能核验结果，请检查设备连接和权限。');
}

export const keyLabels = () => ({
  brand: tr('厂商'), model: tr('型号'), board: tr('主板平台'), chip: tr('芯片'), product: tr('产品'),
  hardware: tr('硬件'), abi: 'ABI', build: tr('固件版本'), os: tr('系统版本'), api: 'API',
  patch: tr('安全补丁'), locale: tr('语言'), bootReason: tr('启动原因'), resolution: tr('分辨率'),
  density: 'DPI', displayMode: tr('显示模式'), screen_brightness: tr('亮度'), screen_brightness_mode: tr('自动亮度'),
  screen_off_timeout: tr('息屏时间（毫秒）'), accelerometer_rotation: tr('自动旋转'), font_scale: tr('字体缩放'),
  cpu: 'CPU %', memory: tr('内存占用 (%)'), storage: tr('存储占用 (%)'), temperature: tr('电池温度 (°C)'),
  thermal: tr('热区温度 (°C)'), ramMiB: tr('内存总量 (MiB)'), uptime: tr('已运行（秒）'), zone: tr('热区名称'),
});

export function describeHealth(samples, disconnects = 0) {
  const sample = samples.at(-1);
  if (!sample) return [];
  const result = [], metrics = sample.metrics;
  if (metrics.storage >= 90) result.push(tr('数据分区占用达到 {0}%', { 0: metrics.storage }));
  if (metrics.temperature >= 45) result.push(tr('电池温度达到 {0}°C', { 0: metrics.temperature }));
  if (metrics.thermal >= 85) result.push(tr('热区 {0} 达到 {1}°C', { 0: metrics.zone || '0', 1: metrics.thermal }));
  if (metrics.memory >= 90) result.push(tr('内存占用达到 {0}%', { 0: metrics.memory }));
  if (sample.wifiDbm != null && sample.wifiDbm <= -75) result.push(tr('无线信号较弱：{0} dBm', { 0: sample.wifiDbm }));
  if (sample.incidents?.crash || sample.incidents?.anr) result.push(tr('近期事件：崩溃 {0} 次，ANR {1} 次', { 0: sample.incidents.crash, 1: sample.incidents.anr }));
  if (disconnects >= 3) result.push(tr('近一小时断开 {0} 次', { 0: disconnects }));
  if (samples.length >= 4) {
    const rows = samples.slice(-4);
    if (sample.at - rows[0].at >= 30000 && sample.at - rows[0].at <= 180000) {
      if (rows.every(row => row.metrics.cpu > 85)) result.push(tr('连续四次采样 CPU 均超过 85%'));
      if (rows.every((row, i) => Number.isFinite(row.metrics.memory) && (!i || row.metrics.memory > rows[i - 1].metrics.memory))
        && metrics.memory - rows[0].metrics.memory >= 8) result.push(tr('内存持续增长，累计增加至少 8 个百分点'));
    }
  }
  return result;
}

export function diffSnapshots(a, b) {
  const rows = [], labels = keyLabels();
  for (const [group, key] of [['system','info'], ['system','settings'], ['metrics','metrics']]) {
    for (const id of new Set([...Object.keys(a[key] || {}), ...Object.keys(b[key] || {})])) {
      const before = a[key]?.[id], after = b[key]?.[id];
      if (before !== after) rows.push({ group, label: labels[id] || id, before, after, unknown: [before, after].some(v => v == null || v === '') });
    }
  }
  for (const key of ['packages', 'services']) {
    const source = row => new Map((row[key] || []).map(v => Array.isArray(v) ? v : [v, tr('已注册')]));
    const first = source(a), last = source(b);
    if (!first.size || !last.size) {
      rows.push({ group: key, label: key === 'packages' ? tr('应用列表') : tr('系统服务'), unknown: true });
      continue;
    }
    for (const name of new Set([...first.keys(), ...last.keys()])) {
      const before = first.get(name), after = last.get(name);
      if (before === after && before !== '') continue;
      rows.push({ group: key, label: name, before: !first.has(name) ? tr('未发现') : before,
        after: !last.has(name) ? tr('未发现') : after, unknown: before === '' || after === '' });
    }
  }
  return rows;
}

export function environmentFields(snapshot) {
  const info=Object.fromEntries(['model','product','board'].filter(key=>snapshot.info[key]).map(key=>[key,snapshot.info[key]]));
  const keys=['font_scale','screen_brightness','screen_brightness_mode','screen_off_timeout','accelerometer_rotation'];
  const settings=Object.fromEntries(keys.filter(key=>Number.isFinite(snapshot.settings[key])).map(key=>[key,snapshot.settings[key]]));
  const packages=(snapshot.packages||[]).map(([id,version])=>[id,version]);
  return {platform:snapshot.platform,info,settings,packages};
}

export function profileDiff(template, snapshot) {
  const matches = ['product','model','board'].every(key => !template.info[key] || template.info[key] === snapshot.info[key]);
  const compatible = snapshot.platform === 'android' && template.platform === snapshot.platform && matches
    && Boolean(template.info.product || template.info.model);
  const fields = Object.entries(template.settings).filter(([key, value]) => Number.isFinite(value) && snapshot.settings[key] !== value)
    .map(([key, value]) => ({ key, value, current: snapshot.settings[key], writable: compatible && Number.isFinite(snapshot.settings[key]) }));
  return { compatible, fields };
}

// One in-flight read per binding/operation. Stagger visible-card probes;
// user-initiated reads take precedence over deferred dashboard telemetry.
const running = new Map();
const queue = [];
let jobs = 0;
function drain() {
  while (jobs < 3 && queue.length) {
    const run = queue.shift();
    jobs++;
    void run().finally(() => { jobs--; drain(); });
  }
}
export function requestReading(row, kind, visible = () => true) {
  const binding = connectionTarget(row);
  const key = kind + targetKey(row);
  if (!isReadable(row)) return Promise.resolve({ ok: false, code: 'CHANGED' });
  if (running.has(key)) return running.get(key);
  const promise = new Promise(resolve => {
    const run = async () => {
      try {
        if (!visible()) return resolve({ cancelled: true });
        const api = window.electronAPI;
        const response = kind === 'frame' ? await api.studioFrame({ binding }) : await api.studioProbe({ binding, detailed: kind === 'snapshot' });
        resolve(response || { ok: false });
      } catch { resolve({ ok: false }); }
    };
    if (kind === 'snapshot') queue.unshift(run);
    else queue.push(run);
    drain();
  }).finally(() => running.delete(key));
  running.set(key, promise);
  return promise;
}
