'use strict';
const { tr } = require('./localization.cjs');
const { preferences } = require('./device-studio-probe.cjs');

const keys = { home: '3', back: '4', menu: '82', enter: '66', volumeUp: '24', volumeDown: '25' };
const names = {
  home: () => tr('回到桌面'), back: () => tr('返回'), menu: () => tr('菜单'), enter: () => tr('回车'),
  volumeUp: () => tr('音量加'), volumeDown: () => tr('音量减'),
  launch: () => tr('启动应用'), tap: () => tr('点击'), swipe: () => tr('滑动'), text: () => tr('输入文本'),
  control: () => tr('按控件标识点击'), environment: () => tr('应用设备模板'),
  install: () => tr('安装 APK'), push: () => tr('分发测试文件'),
};
function reject() { throw Object.assign(new Error(),{code:'INPUT'}); }
function validateAction(input) {
  if (typeof input?.type !== 'string' || !Object.hasOwn(names, input.type)) reject();
  const type = input.type;
  const base = { type, label: names[type]() };
  if (Object.hasOwn(keys, type)) return { ...base, key: keys[type] };
  if (type === 'launch') {
    if (typeof input.packageName !== 'string' || !/^[A-Za-z][\w]*(?:\.[A-Za-z0-9_]+)+$/.test(input.packageName) || input.packageName.length > 220) reject();
    return { ...base, packageName: input.packageName, description: input.packageName };
  }
  if (type === 'text') {
    if (typeof input.text !== 'string' || !/^[a-zA-Z0-9_.@+ -]{1,120}$/.test(input.text)) reject();
    return { ...base, text: input.text, description: tr('输入 {0} 个字符，请核对每台设备的焦点。', { 0: input.text.length }) };
  }
  if (type === 'control') {
    if (typeof input.resourceId !== 'string' || !/^[\w.:/-]{1,240}$/.test(input.resourceId)) reject();
    return { ...base, resourceId: input.resourceId, description: input.resourceId };
  }
  if (type === 'tap' || type === 'swipe') {
    if (!Array.isArray(input.points) || input.points.length !== (type === 'tap' ? 2 : 4)
      || !input.points.every(n => Number.isFinite(n) && n >= 0 && n <= 1)) reject();
    return { ...base, points: [...input.points], description: tr('按各屏幕相对位置执行：{0}', { 0: input.points.map(n => Math.round(n * 100) + '%').join(', ') }) };
  }
  if (type === 'environment') {
    const values = Object.entries(input.settings || {});
    if (!values.length || values.some(([name, value]) => !Object.hasOwn(preferences, name) ||
      !Number.isFinite(value) || value < preferences[name][0] || value > preferences[name][1] ||
      (name === 'font_scale' ? !/^\d(?:\.\d{1,3})?$/.test(String(value)) : !Number.isInteger(value)))) reject();
    const product = Object.entries(input.product || {});
    if (!product.some(([key])=>key==='product'||key==='model') || product.some(([key,value])=>
      !['product','board','model'].includes(key) || typeof value!=='string' || !value || value.length>200)) reject();
    return { ...base, values, product, description: values.map(([k, v]) => k + ' → ' + v).join('\n') };
  }
  return base;
}

function mapPoints(points, width, height) {
  if (![width, height].every(v => Number.isSafeInteger(v) && v > 1 && v <= 32768)) reject();
  return points.map((n, i) => Math.round(n * ((i % 2 ? height : width) - 1)));
}

function matchControl(xml, id) {
  const matches = [];
  for (const node of xml.matchAll(/<node\s+([^>]{1,16000})>/g)) {
    const attrs = node[1];
    if (/\bresource-id="([^"]*)"/.exec(attrs)?.[1] !== id || /\benabled="false"/.test(attrs)) continue;
    const bounds = /\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(attrs);
    if (!bounds) reject();
    const [x, y, right, bottom] = bounds.slice(1).map(Number);
    if (x >= right || y >= bottom || right > 32768 || bottom > 32768) reject();
    matches.push([Math.floor((x + right) / 2), Math.floor((y + bottom) / 2)]);
    if (matches.length > 1) reject();
  }
  if (matches.length !== 1) reject();
  return matches[0];
}

function requireSuccess(result) {
  if (!result?.ok || /(?:^|\n)\s*(?:failure|error|exception|permission denied|securityexception)|No activities found/i.test(result.stdout || result.stderr || '')) {
    throw Object.assign(new Error(),{code:'UNVERIFIED'});
  }
  return result;
}
async function execute(ref, action, { runAdb, assertCurrent, frame, launch, install, executeHarmony }) {
  const opts = { deviceRef: ref, assertCurrent, timeoutMs: 9000, maxBuffer: 2 * 1024 * 1024 };
  const run = async (...args) => {
    assertCurrent();
    const result = await runAdb(['-s', ref.id, ...args], opts);
    assertCurrent();
    return requireSuccess(result).stdout;
  };
  assertCurrent();
  if (action.type === 'launch') return requireSuccess(await launch(ref.id, action.packageName, opts));
  if (action.type === 'install') {
    const applied = [];
    for (const [index, file] of action.files.entries()) {
      try {
        await file.verify();
        assertCurrent();
        requireSuccess(await install(ref.id, file.path, { ...opts, timeoutMs: 120000 }));
        assertCurrent();
        applied.push(index);
      } catch (error) {
        return { ok:false, code:error.code==='CHANGED'?'CHANGED':'UNVERIFIED', applied };
      }
    }
    return { ok:true, applied };
  }
  if (action.type === 'push') {
    await action.files[0].verify();
    return run('push', action.file, action.remote);
  }
  const harmony = ref.transport === 'hdc';
  if (action.type === 'environment') {
    if (harmony) reject();
    const fields = { product:'ro.product.device', model:'ro.product.model', board:'ro.board.platform' };
    for (const [key, expected] of action.product) {
      if ((await run('shell', 'getprop', fields[key])).trim() !== expected) reject();
    }
    const applied = [];
    for (const [key, value] of action.values) {
      try {
        await run('shell', 'settings', 'put', 'system', key, String(value));
        const reading = await run('shell', 'settings', 'get', 'system', key);
        if (!reading.trim() || Number(reading.trim()) !== value) throw new Error();
        applied.push(key);
      } catch {
        return { ok: false, code: 'UNVERIFIED', applied };
      }
    }
    return { ok: true, applied };
  }
  let points;
  if (action.points) {
    const size = await frame(ref);
    assertCurrent();
    points = mapPoints(action.points, size.width, size.height);
  }
  if (action.type === 'control') {
    if (harmony) reject();
    points = matchControl(await run('exec-out', 'uiautomator', 'dump', '/dev/tty'), action.resourceId);
  }
  if (harmony) {
    const step = action.key ? { type: 'keyevent', keyCode: action.key } :
      action.type === 'text' ? { type: 'input', text: action.text } :
        { type: action.type, endX: points[2], endY: points[3], durationMs: 350 };
    return requireSuccess(await executeHarmony(ref.id, step, points && { x: points[0], y: points[1] }, opts));
  }
  const input = action.key ? ['keyevent', action.key] : action.type === 'text' ? ['text', action.text.replaceAll(' ', '%s')] :
    [action.type === 'swipe' ? 'swipe' : 'tap', ...points.map(String), ...(points.length === 4 ? ['350'] : [])];
  await run('shell', 'input', ...input);
  return { ok: true };
}
module.exports = { validateAction, mapPoints, matchControl, execute, requireSuccess };
