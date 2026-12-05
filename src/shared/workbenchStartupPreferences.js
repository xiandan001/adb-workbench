import { tr } from './i18n.js';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export function assertSafeValue(value, depth = 0) {
  if (depth > 48) throw new Error(tr("本地偏好层级过深"));
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) throw new Error(tr("本地偏好包含不安全字段"));
    assertSafeValue(item, depth + 1);
  }
}

export const isStartupPreference = key => ['currentTheme', 'deviceNames', 'scrcpySettings'].includes(key);
export function parseStartupPreference(key, raw) {
  if (!isStartupPreference(key) || typeof raw !== 'string') throw new Error(tr("不支持的本地偏好"));
  if (key === 'currentTheme') {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(raw)) throw new Error(tr("主题名称无效"));
    return raw;
  }
  const value = JSON.parse(raw);
  assertSafeValue(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(tr("偏好对象无效"));
  if (key === 'deviceNames' && Object.values(value).some(name => typeof name !== 'string' || !name.trim())) throw new Error(tr("设备别名无效"));
  if (key === 'scrcpySettings' && (typeof value.screenOff !== 'boolean' || typeof value.stayAwake !== 'boolean'
    || !['2 Mbps', '4 Mbps', '8 Mbps', '16 Mbps', '32 Mbps'].includes(value.bitrate)
    || !['0', '1920', '1280', '1024', '720'].includes(value.maxSize))) throw new Error(tr("投屏设置无效"));
  return value;
}

export function readMigratedPreference(key, fallback, storage = globalThis.localStorage) {
  try {
    const raw = storage.getItem(key);
    return raw == null ? fallback : parseStartupPreference(key, raw);
  } catch { return fallback; }
}
