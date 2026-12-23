import { createElement, memo, useEffect, useRef, useState } from 'react';
import { ArrowRight, Cable, ChevronDown, FilePenLine, Layers3, Pencil, Play, Plus, Search, Smartphone, Upload, Workflow, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { isDarkTheme } from '../shared/theme';
import { getTaskStatusLabel } from '../shared/taskCenterWorkspace';
import { protocolTargetLabel } from '../shared/taskQuickRun.js';
import './TaskCenterQuickStart.css';

// Presentation only: keep all distinct target IDs for selection, readiness and run checks.
function targetSummary(ids, devices) {
  const names = new Map(devices.map(device => [device.id, device.model || device.name || device.id]));
  const groups = new Map(), lines = [];
  for (const id of new Set(ids)) {
    const name = names.get(id) || id;
    groups.set(name, (groups.get(name) || 0) + 1);
    lines.push(name === id ? id : name + ' · ' + id);
  }
  const label = [...groups].map(([name,count]) => count > 1 ? name + ' × ' + count : name).join(' · ');
  return { label: label || tr('未指定'), title: lines.join('\n') || tr('未指定') };
}

export default function TaskCenterQuickStart({
  theme, navigation, queue, queuePanel, targetPicker, scripts, readiness, devices, targetIds, history, draft, templates,
  onRecord, recordingGuide, onImport, onPreparedDraft, onCreate, onTemplate, onOpenScript, onRunScript, onResume, running
}) {
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const newMenuRef = useRef(null);
  const dark = isDarkTheme(theme);
  const targetsRef = useRef(null);
  const searchRef = useRef(null);
  const search = query.trim().toLocaleLowerCase();
  const targets = targetSummary(targetIds, devices);
  const rows = scripts.filter(script => !search || [scriptLabel(script), script.description].some(value => String(value || '').toLocaleLowerCase().includes(search)));
  const latestById = new Map();
  for (const run of history) if (run.scriptId && !latestById.has(run.scriptId)) latestById.set(run.scriptId, run);

  useEffect(() => {
    const close = event => {
      for (const menu of [newMenuRef.current, targetsRef.current]) {
        if (menu?.open && ((event.type === 'pointerdown' && !menu.contains(event.target)) || event.key === 'Escape')) {
          menu.open = false;
          if (event.key === 'Escape') menu.querySelector('summary')?.focus();
        }
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);

  const newActions = [
    [Smartphone, tr('录制操作'), onRecord],
    [Layers3, tr('从模板新建'), () => setTemplatesOpen(open => !open)],
    [Upload, tr('导入脚本'), onImport],
    [FilePenLine, tr('载入最近的 Agent 草案'), onPreparedDraft],
  ];
  return <div className="tql" data-task-library="" data-dark={dark}>
    <div className="tql-bar">
      {navigation}
      <div className="wb-actions tql-actions">
        {queue}
        {recordingGuide && <button type="button" data-task-center-guide="recording-entry" onClick={onRecord} className="wb-btn">
          <Smartphone/>{tr('录制操作')}
        </button>}
        <div className="tql-create">
          <button type="button" className="wb-btn wb-primary" onClick={onCreate}><Plus/>{tr('新建任务')}</button>
          <details ref={newMenuRef}>
            <summary className="wb-icon-btn wb-primary" title={tr('更多操作')} aria-label={tr('更多操作')}><ChevronDown/></summary>
            <div className="tql-pop tql-choices">
              {newActions.map(([Icon, label, action]) => <button key={label} type="button" onClick={() => {
                newMenuRef.current.open = false; action();
              }}>{createElement(Icon, {size:16})}{label}</button>)}
            </div>
          </details>
        </div>
      </div>
    </div>
    {queuePanel}
    {templatesOpen && <section className="tql-box tql-templates">
      <div className="tql-bar">
        <h3>{tr('选择场景')}</h3>
        <button type="button" className="wb-icon-btn wb-compact wb-ghost" onClick={() => setTemplatesOpen(false)} aria-label={tr('关闭')}><X/></button>
      </div>
      <div className="tql-tile-grid">
        {templates.map(({ id, icon: Icon, title, description }) => <button type="button" key={id} onClick={() => onTemplate(id)}>
          {createElement(Icon, { size: 17 })}<span><strong>{title}</strong><small>{description}</small></span>
        </button>)}
      </div>
    </section>}
    {draft && <button type="button" className="tql-draft" onClick={onResume}>
      <FilePenLine size={16}/><strong>{tr('未保存草稿：{0}', { 0: draft.name })}</strong>
      <small>{tr('{0} 个步骤', { 0: draft.steps?.length || 0 })}</small>
      <span>{tr('继续编辑')}</span><ArrowRight size={15}/>
    </button>}
    <section className="tql-box" aria-label={tr('任务库')}>
      <div className="tql-filters">
        <div className="wb-input-group tql-search">
          <Search/>
          <input ref={searchRef} value={query} maxLength={200} onChange={event => setQuery(event.target.value)}
            aria-label={tr('搜索任务名称')} placeholder={tr('搜索任务名称')}
            onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) setQuery(''); }}/>
          {query && <button type="button" onClick={() => { setQuery(''); searchRef.current.focus(); }}
            className="wb-icon-btn wb-ghost wb-compact" aria-label={tr('清空搜索')}><X/></button>}
        </div>
        <span className="tql-count">{tr('共 {0} 个任务', { 0: rows.length })}</span>
        <details className="tql-targets" ref={targetsRef}>
          <summary className="wb-btn" data-task-library-target="" title={targets.title}>
            <Smartphone/><small>{tr('运行目标')}</small><span>{targets.label}</span><ChevronDown/>
          </summary>
          <div className="tql-pop tql-target-body">{targetPicker}</div>
        </details>
      </div>
      {rows.length ? <>
        <div className="tql-columns tql-grid">
          <span>{tr('任务')}</span><span>{tr('运行目标')}</span><span>{tr('最近结果')}</span><span>{tr('操作')}</span>
        </div>
        <ul>
          {rows.map(script => <ScriptRow key={script.id} script={script} readiness={readiness.get(script.id)}
            last={latestById.get(script.id)} targetLabel={targets.label} targetTitle={targets.title} locale={locale}
            running={running} onRunScript={onRunScript} onOpenScript={onOpenScript} />)}
        </ul>
      </> : <p className="tql-empty">{search ? tr('没有符合条件的任务') : tr('暂无已保存测试')}</p>}
    </section>
  </div>;
}

const ScriptRow = memo(function ScriptRow({ script, readiness, last, targetLabel, targetTitle, locale, running, onRunScript, onOpenScript }) {
  const { ready, issue } = readiness;
  const lastDate = last && formatDate(last.endedAt || last.createdAt, locale);
  const protocol = protocolTargetLabel(script);
  const stress = script.mode === 'stress';
  const label = scriptLabel(script);
  return <li className="tql-row tql-grid">
    <div className="tql-info">
      <span className="tql-icon" data-stress={stress}>{stress ? <Layers3 size={18}/> : <Workflow size={18}/>}</span>
      <div>
        <button type="button" className="tql-name" onClick={() => onOpenScript(script)}
          title={label+' · '+tr('点击任务名称可查看或编辑步骤')}>{label}</button>
        <small title={issue?.label || script.description}>
          {stress ? tr('自动化压测') : tr('普通回放')} · {tr('{0} 个步骤', { 0: script.steps?.length || 0 })}
          {issue?.name && ' · '+issue.label}
        </small>
      </div>
    </div>
    <div className="tql-target" title={protocol || targetTitle}>
      {protocol ? <Cable size={15}/> : <Smartphone size={15}/>}<span>{protocol || targetLabel}</span>
    </div>
    <div className="tql-outcome">
      <span data-status={last?.status}>{last ? getTaskStatusLabel(last.status) : tr('未执行')}</span>
      {lastDate && <small>{lastDate}</small>}
    </div>
    <div className="tql-row-actions">
      <button type="button" className="tql-edit wb-icon-btn wb-ghost" onClick={() => onOpenScript(script)}
        title={tr('编辑步骤')} aria-label={tr('编辑')+' · '+label}><Pencil/></button>
      {ready ? <button type="button" disabled={running} className="tql-run wb-btn" onClick={() => onRunScript(script)}>
        <Play/>{tr('运行')}
      </button> : <button type="button" className="wb-btn" onClick={() => onOpenScript(script, issue)} title={issue?.label}>
        {tr('去配置')}
      </button>}
    </div>
  </li>;
});

function scriptLabel(script) {
  return script.id === 'default-smoke-test' && script.createdAt === 'builtin' && script.updatedAt === 'builtin' ? tr(script.name) : script.name;
}

function formatDate(value, locale) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
