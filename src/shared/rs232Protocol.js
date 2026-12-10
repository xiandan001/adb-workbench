import catalog from '../../electron/lib/rs232-protocol-catalog.json' with { type: 'json' };
import tcl from '../../electron/lib/rs232-protocol-tcl.json' with { type: 'json' };
import { defaultProtocolPreferences, normalizeProtocolParameterOverrides, normalizeProtocolPreferences } from './rs232ProtocolPreferences.js';
import { tr } from './i18n.js';
import { createProtocolCodec } from '../../electron/lib/rs232-frame-codec.mjs';

const freeze = value => { if (value && typeof value === 'object') { Object.freeze(value); for (const child of Object.values(value)) freeze(child); } return value; };
freeze(catalog);
freeze(tcl);
const catalogCommands = Object.freeze([...catalog.commands, ...tcl.commands.map(command => Object.freeze({ ...command, protocol: 'tcl' }))]);
const builtins = new Map(catalogCommands.map(command => [command.id, command]));
const messages = {
  RS232_COMMAND_INVALID: () => tr('协议指令无效。'),
  RS232_TEMPLATE_INVALID: () => tr('模板须使用空格分隔的 HEX 字节、{XX} 参数和可选长度 LL。'),
  RS232_REVIEW_REQUIRED: () => tr('此指令待核对，请编辑并明确确认后使用。'),
  RS232_REFERENCE_ONLY: () => tr('这是设备上报参考，不能填入主机发送区。'),
  RS232_PARAMETER_INVALID: () => tr('请填写有效的协议参数，不要超出说明范围。'),
  RS232_FRAME_INVALID: () => tr('报文结构或长度不符合 Lango 协议，未生成。'),
  RS232_DATA_TOO_LONG: () => tr('协议数据最多 247 字节，未生成。'),
  RS232_TCL_FRAME_INVALID: () => tr('TCL 报文长度或 CRC 不正确，未生成。'),
};
const fail = code => { throw Object.assign(new Error(messages[code]()), { code }); };

function materialize(base, override) {
  const command = { ...base, ...override };
  command.builtin = Boolean(base); command.modified = Boolean(override);
  command.needsReview = !base || base.needsReview || command.template !== base.template || Boolean(command.parameterOverrides?.length);
  command.referenceOnly = base?.referenceOnly === true; command.reviewed = override?.reviewed === true;
  if (!base && /^AA(?:\s|$)/iu.test(command.template.trim())) command.protocol = 'tcl';
  if (!base || command.name !== base.name) delete command.labels;
  if (!base || command.template !== base.template) delete command.parameters;
  return command;
}

let defaultView;
export const builtinProtocolCommand = id => builtins.get(id);
export function protocolCommandView(preferences = defaultProtocolPreferences()) {
  const current = normalizeProtocolPreferences(preferences);
  // Catalog children are already frozen. Cache only static built-ins, never mutable preferences.
  defaultView ??= Object.freeze(catalogCommands.map(base => Object.freeze(materialize(base))));
  if (!current.overrides.length && !current.removed.length) return defaultView;
  const removed = new Set(current.removed), overrides = new Map(current.overrides.map(entry => [entry.id, entry]));
  return Object.freeze([...defaultView.filter(base => !removed.has(base.id)).map(base => overrides.has(base.id)
    ? freeze(materialize(builtins.get(base.id), overrides.get(base.id))) : base),
  ...current.overrides.filter(entry => !builtins.has(entry.id)).map(entry => freeze(materialize(null, entry)))]);
}

export function listProtocolCommands(preferences) {
  // Older callers own their nested command objects and can safely edit them.
  return structuredClone(protocolCommandView(preferences));
}

export const { getProtocolParameters, buildProtocolCommand } = createProtocolCodec({
  builtins, fail, normalizeProtocolParameterOverrides, signature: catalog.format.signature,
});

export function getProtocolDisplayName(command, locale = 'zh-CN') {
  const base = builtins.get(command?.id);
  return base && command.name === base.name ? base.labels[locale] || base.name : command?.name || '';
}
export function getProtocolCategoryLabel(category, locale = 'zh-CN', command) {
  const base = command && builtins.get(command.id);
  if (command && (!base || category !== base.category)) return category;
  const group = [...catalog.categories, catalog.reportCategory, tcl.category].find(entry => entry.name === category);
  return group?.labels[locale] || category;
}
