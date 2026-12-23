import { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Cpu, Loader2, Search } from 'lucide-react';
import { tr, useLocale } from '../../shared/i18n.js';
import { orderProviders, readProviderOrder } from './aiProviderOrder.js';
import AiToolsDialog from './AiToolsDialog.jsx';
import './AiToolsLayout.css';

export default function AiQuickModel({ theme, onRequest, onClose, showToast }) {
  useLocale();
  const [state, setState] = useState(null);
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const epoch = useRef({revision:0});
  const writing = useRef(false);

  useEffect(() => {
    const current = epoch.current;
    const ticket = ++current.revision;
    async function load() {
      const [snapshot, current] = await Promise.all([onRequest('snapshot'), onRequest('app_model_get')]);
      const can = action => snapshot.capabilities.includes(action);
      const accounts = can('chatgpt_status') && can('chatgpt_apply') && can('chatgpt_models')
        ? await onRequest('chatgpt_status').catch(() => null) : null;
      if (ticket !== epoch.current.revision) return;
      const sources = [];
      if (can('app_model_restore')) sources.push({id:'builtin', name:tr('内置 AI'), builtin:true, selected:current.appModel===null});
      for (const [index,profile] of (accounts?.profiles || []).entries()) {
        if (!profile.connected || !profile.sharing) continue;
        const email = /^([^@])[^@]*(@[^@]+)$/.exec(profile.email || '');
        const selected = current.appModel?.source==='chatgpt' && current.appModel.providerId===profile.id;
        sources.push({id:profile.id, name:email ? 'ChatGPT · '+email[1]+'***'+email[2] : tr('ChatGPT 账户 {0}',{0:index+1}),
          chat:true, selected, model:selected ? current.appModel.model : ''});
      }
      if (can('app_model_apply')) for (const provider of orderProviders(snapshot.providers, readProviderOrder(), current.appModel?.providerId)) {
        if (!provider.hasCredential || !/^https:\/\//i.test(provider.baseUrl)) continue;
        const selected = current.appModel?.source!=='chatgpt' && current.appModel?.providerId===provider.id;
        sources.push({id:provider.id,name:provider.name,selected,model:selected ? current.appModel.model : provider.model});
      }
      setState({ sources, available:!current.appModel?.unavailable, member:snapshot.membership.activated });
    }
    load().catch(failure => { if (ticket === epoch.current.revision) setError(failure.message); });
    return () => { current.revision++; };
  }, [onRequest]);

  async function list(source) {
    if (writing.current) return;
    const ticket = ++epoch.current.revision;
    setQuery(''); setError(''); setCatalog({source,loading:true});
    try {
      const result = source.chat ? await onRequest('chatgpt_models',{profileId:source.id})
        : await onRequest('models_list',{providerId:source.id});
      if (ticket===epoch.current.revision) setCatalog({source, models:result.models || []});
    } catch (failure) {
      if (ticket===epoch.current.revision) { setCatalog({source, models:[]}); setError(failure.message); }
    }
  }
  async function apply(source, model) {
    if (writing.current) return;
    writing.current=true;
    setError(''); setSaving(true);
    try {
      const result = source.builtin ? await onRequest('app_model_restore')
        : source.chat ? await onRequest('chatgpt_apply',{profileId:source.id,model})
        : await onRequest('app_model_apply',{providerId:source.id,model});
      if (!result?.ok || !Object.hasOwn(result,'appModel')) throw Error(tr('本应用模型状态无效，请刷新后重试。'));
      showToast?.(tr('卓控台模型已切换'));
      onClose();
    } catch (failure) { setError(failure.message); }
    finally { writing.current=false; setSaving(false); }
  }

  const needle = query.trim().toLowerCase();
  const source = catalog?.source;
  const sources = state?.sources.filter(item=>[item.name,item.model].some(value=>value?.toLowerCase().includes(needle))) || [];
  const models = catalog?.models?.filter(item=>item.id.toLowerCase().includes(needle) || item.displayName?.toLowerCase().includes(needle)) || [];
  return <AiToolsDialog title={tr('切换卓控台模型')} theme={theme} busy={saving} onClose={onClose}>
    <div className="ai-quick">
      <p>{tr('只影响卓控台的后续 AI 请求，不更改外部工具。')}</p>
      {source && <button type="button" className="wb-btn wb-ghost" disabled={saving} onClick={()=>{
        epoch.current.revision++; setQuery(''); setCatalog(null); setError('');
      }}><ChevronLeft/>{source.name}</button>}
      <label><Search size={15}/><input className="wb-field" autoFocus value={query} onChange={e=>setQuery(e.target.value)}
        placeholder={tr('搜索供应商或模型')} aria-label={tr('搜索供应商或模型')}/></label>
      {error && <p role="alert">{error}</p>}
      {(!state && !error || catalog?.loading || saving) && <Loader2 size={16} className="animate-spin"/>}
      <div className="ai-quick-list">
        {!source && sources.map(item=>{
          const selected=item.selected && state.available;
          const direct=item.builtin || (!item.chat && item.model);
          return <div key={String(item.chat)+item.id} data-selected={selected}>
            <button type="button" disabled={saving || (selected && !!direct)} onClick={()=>direct?apply(item,item.model):list(item)}>
              <Cpu size={16}/><strong>{item.name}</strong>
              <span>{item.builtin && !state.member ? tr('需要会员') : item.model}</span>
              {selected && <Check size={16} aria-label={tr('当前生效')}/>}
            </button>
            {!item.builtin && <button type="button" disabled={saving} className="wb-btn wb-ghost wb-compact"
              onClick={()=>list(item)}>{tr('选择模型')}<ChevronRight/></button>}
          </div>;
        })}
        {models.slice(0,100).map(item=><div key={item.id} data-selected={source.selected && source.model===item.id}>
          <button type="button" disabled={saving || (source.selected && source.model===item.id && state.available)}
            onClick={()=>apply(source,item.id)}><strong>{item.displayName || item.id}</strong>
            {item.displayName && <span>{item.id}</span>}{source.selected && source.model===item.id && <Check size={16}/>}</button>
        </div>)}
        {models.length>100 && <p>{tr('仅显示前 100 项，可搜索更多模型。')}</p>}
        {state && !catalog?.loading && !(source ? models : sources).length && <p>{tr('没有匹配的结果')}</p>}
      </div>
    </div>
  </AiToolsDialog>;
}
