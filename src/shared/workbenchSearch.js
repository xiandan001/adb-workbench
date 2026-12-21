import { tr } from './i18n.js';
import { settingsCategories, settingsCategoryForSection } from './settingsNavigation.js';

export function searchDestinations() {
  const categories = Object.fromEntries(settingsCategories().map(({ id, label }) => [id, label]));
  const settings = [
    ['settings-commands', tr('快捷命令')], ['settings-cast', tr('投屏')],
    ['settings-paths', tr('保存路径')], ['settings-appearance', tr('外观')],
    ['settings-agent', tr('AI 与 Agent'), ['MCP', tr('MCP 服务使用说明'), 'Codex', 'Trae', 'Cursor', 'Claude Code']],
    ['settings-data', tr('数据迁移')], ['settings-support', tr('支持与诊断'), [tr('问题反馈'), tr('应用日志')]],
    ['settings-danger', tr('高危操作')], ['settings-legal', tr('法律'), [tr('第三方许可')]],
    ['settings-update', tr('版本与更新'), [tr('检查更新'), tr('更新日志'), tr('当前版本')]],
  ].map(([id, title, keywords]) => ({ id: `setting:${id}`, title, keywords, group: tr('偏好设置'),
    description: [...new Set([tr('偏好设置'), categories[settingsCategoryForSection(id)], title])].join(' → '),
    destination: { kind: 'settings', id } }));
  settings.push({ id: 'setting:cursor', title: tr('鼠标指针'), keywords: [tr('光标'), 'cursor', 'pointer'],
    description: tr('偏好设置') + ' → ' + tr('外观'), group: tr('偏好设置'),
    destination: { kind: 'settings', id: 'settings-appearance', field: 'settings-cursor' } });
  const paths = [
    ['screenshotPath', tr('截图保存位置'), tr('截图路径')],
    ['screenRecordPath', tr('录屏保存位置'), tr('录屏路径')],
    ['inspectionPath', tr('巡检报告保存位置'), tr('巡检路径')],
    ['performancePath', tr('性能报告保存位置'), tr('性能路径')],
    ['taskCenterPath', tr('任务产物保存位置'), tr('任务路径')],
    ['qualityCenterPath', tr('质量报告保存位置'), tr('质量路径')],
  ].map(([field, title, keyword]) => ({ id: `path:${field}`, title, keywords: [keyword], group: tr('偏好设置'),
    description: `${tr('偏好设置')} → ${tr('保存路径')}`, destination: { kind: 'settings', id: 'settings-paths', field } }));
  const tools = [['providers', tr('供应商')], ['projects', tr('项目启动')], ['sessions', tr('会话与本机用量')],
    ['quota', tr('额度与余额')], ['config', tr('配置应用')], ['prompts', tr('提示词')],
    ['skills', 'Skills'], ['backups', tr('配置备份')], ['portable', tr('加密迁移')]]
    .map(([tab, title]) => ({ id: `ai-tool:${tab}`, title, group: tr('AI 工具管理'),
      description: `${tr('AI 工具管理')} → ${title}`, destination: { kind: 'ai-tool', tab } }));
  return [{ id: 'diagnostics:application-log', title: tr('应用诊断记录'), group: tr('全局操作'),
    keywords: [tr('应用日志'), tr('诊断记录')], description: tr('打开卓控台日志控制，不会自动记录或上传。'), destination: { kind: 'diagnostics' } }, ...settings, ...paths, ...tools];
}

export function searchRecords({ artifacts = [], reports = [], cases = [], tasks = [], traces, profiles, worksets, sessions, issues, rk,mtk } = {}) {
  const records = (items, kind, title, group, detail) => (Array.isArray(items) ? items : [])
    .filter(item => typeof item?.id === 'string' && item.id && item.id.length <= 200)
    .map(item => ({ id: `${kind}:${item.id}`, title: String(title(item) || group).slice(0, 240), group,
      description: String(detail(item) || group).slice(0, 500), destination: { kind, id: item.id },
      keywords: ['artifact', 'history'].includes(kind) ? [tr('最近报告'), tr('上次报告')] : kind === 'task' ? [tr('最近运行')] : [],
      createdAt: item.createdAt || item.startedAt || (item.updated?new Date(item.updated).toISOString():'') }));
  const builds=(items,platform)=>(items||[]).filter(item=>item?.sha256).map(item=>({
    id:'firmware:'+platform+':'+item.sha256,title:item.build,group:tr('固件版本库'),
    description:[platform.toUpperCase(),item.product,item.hardware,item.branch].join(' · '),
    keywords:[item.issues,item.packageName,item.source,item.sha256],destination:{kind:'build',id:item.sha256,platform},
  }));
  return [
    ...builds(rk,'rk'),...builds(mtk,'mtk'),
    ...records(artifacts, 'artifact', item => item.title, tr('产物中心'), item => [item.typeLabel, item.deviceId, item.subtitle].filter(Boolean).join(' · ')),
    ...records(reports, 'history', item => item.name, tr('分析报告'), item => item.question),
    ...records(traces, 'trace', item => item.fileName || item.deviceId || 'Perfetto', 'Perfetto',
      item => [item.scene,item.deviceId,item.startedAt,item.status].filter(Boolean).join(' · ')),
    ...records(profiles, 'ssh', item => item.name || item.host, tr('SSH 工作区'), item => [item.host,item.port].filter(Boolean).join(':')),
    ...records(worksets, 'workset', item => item.name, tr('工作集'), item => [item.deviceId,item.packageName,item.page].filter(Boolean).join(' · ')),
    ...records(sessions, 'reproduction', item => item.title, tr('复现采证'), item => item.deviceId),
    ...records(issues, 'issue', item => item.title, tr('问题工作区'),
      item => [item.project,item.deviceId,item.packageName,item.firmware,item.owner,item.observed,item.next].filter(Boolean).join(' · ')),
    ...records(cases, 'casebook', item => item.name, tr('本地验证案例库'), item => [item.packageName, ...(item.tags || [])].join(' · ')),
    ...records(tasks, 'task', item => item.scriptName, tr('任务中心'), item => [item.scriptName, item.createdAt].filter(Boolean).join(' · ')),
  ].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

export function filterSearchItems(items, query, limit = 60) {
  const terms = String(query || '').trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const matches = items.filter(item=>!item.queryOnly||terms.length).map((item, order) => {
    const title = String(item.title || '').toLocaleLowerCase();
    const text = [title, item.description, item.group, ...(item.keywords || [])].join(' ').toLocaleLowerCase();
    return { item, order, matches: terms.every(term => text.includes(term)), score: terms.length && terms.every(term => title.includes(term)) ? 1 : 0 };
  }).filter(item => item.matches);
  return matches.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, limit).map(item => item.item);
}

export function selectedSearchIndex(items, selectedId) {
  return selectedId === null ? (items.length ? 0 : -1) : items.findIndex(item => item.id === selectedId);
}
