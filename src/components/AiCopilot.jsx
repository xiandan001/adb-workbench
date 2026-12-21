import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Loader2, Pin, PinOff, Send, Sparkles, Square, X } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n';
import { bringAiContext } from '../shared/aiHandoff';
import { createWorkspaceStream } from '../shared/aiWorkspaceStream';
import AiWorkspaceLive from './AiWorkspaceLive';
import './AiCopilot.css';

const privateArea = 'input,[contenteditable="true"],[data-private],dialog,[data-ai-copilot],[data-ai-invite]';
function selection(read = true) {
  if (document.querySelector('dialog[open]')) return;
  const focused = document.activeElement;
  if (focused?.closest(privateArea)) return;
  if (focused?.tagName === 'TEXTAREA') {
    const { selectionStart, selectionEnd } = focused;
    if (selectionEnd <= selectionStart || /key|password|secret|token|密钥|密码/i.test([focused.name, focused.id, focused.getAttribute('aria-label')].join(' '))) return;
    return read ? { text: focused.value.slice(selectionStart, selectionEnd).trim() } : { rect: focused.getBoundingClientRect() };
  }
  const range = document.getSelection();
  if (!range?.rangeCount || range.isCollapsed) return;
  const node = range.getRangeAt(0);
  const container = node.commonAncestorContainer;
  if ((container.nodeType === 1 ? container : container.parentElement)?.closest(privateArea)) return;
  return read ? { text: range.toString().trim() } : { rect: node.getBoundingClientRect() };
}

export default function AiCopilot({ theme, activeTab, onOpenWorkspace }) {
  useLocale();
  const [invite, setInvite] = useState(null);
  const [materials, setMaterials] = useState([]);
  const [pinned, setPinned] = useState(false);
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState(null);
  const [error, setError] = useState('');
  const [live, setLive] = useState(null);
  const active = useRef(null), input = useRef(null), session = useRef(null);
  const open = materials.length > 0;
  useEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open, materials]);
  useEffect(() => {
    if (!invite) return;
    const hide = () => setInvite(null);
    window.addEventListener('scroll', hide, { passive:true, capture:true });
    return () => window.removeEventListener('scroll', hide, true);
  }, [invite]);
  useEffect(() => {
    const dismiss = () => setInvite(null);
    const offer = event => {
      if (active.current || event.target?.closest?.('[data-ai-copilot],[data-ai-invite]')) return;
      if (event.type === 'keydown') {
        const pick = selection();
        if (!pick?.text) return dismiss();
        event.preventDefault();
        setMaterials([pick.text]); setReply(null); setError(''); setQuestion(''); dismiss();
        return;
      }
      if (event.button !== 0) return;
      const pick = selection(false);
      if (!pick) return dismiss();
      setInvite({ page: activeTab, left: Math.max(8, Math.min(window.innerWidth - 138, pick.rect.right - 64)),
        top: Math.max(42, Math.min(window.innerHeight - 44, pick.rect.bottom + 6)) });
    };
    const key = event => {
      if (event.key === 'Escape') dismiss();
      if (event.altKey && event.shiftKey && event.code === 'KeyA' && !event.repeat) offer(event);
    };
    const down = event => { if (!event.target?.closest?.('[data-ai-invite]')) dismiss(); };
    window.addEventListener('pointerup', offer);
    window.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('pointerup', offer); window.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key); window.removeEventListener('resize', dismiss);
    };
  }, [activeTab]);
  useEffect(() => () => {
    active.current?.close();
    if (session.current) void window.electronAPI.aiWorkspaceClose({ caseId: session.current });
  }, []);

  const close = () => {
    setInvite(null); setLive(null); setError(''); setQuestion(''); setReply(null); setMaterials([]);
    active.current?.close(); active.current = null;
    if (session.current) void window.electronAPI.aiWorkspaceClose({ caseId: session.current });
    session.current = null;
  };
  const capture = () => {
    const pick = selection(); setInvite(null);
    if (!pick?.text || active.current) return;
    setReply(null); setQuestion(''); setError('');
    setMaterials(values => values.length ? [values[0], pick.text] : [pick.text]);
  };
  const selectedText = () => materials.join('\n\n---\n\n');
  const prompt = question.trim() || (reply ? '' : materials.length > 1
    ? tr('对比两段选中内容，列出关键差异与验证建议。')
    : tr('解释所选内容，指出异常、依据与下一步排查方法。'));
  const api = window.electronAPI;
  async function ask() {
    if (!materials.length || !prompt || active.current) return;
    const caseId = session.current ??= crypto.randomUUID();
    const stream = createWorkspaceStream(api, caseId, 'analyze');
    active.current = stream; setLive(stream); setError('');
    try {
      const frozen = await api.aiWorkspaceCollect({ caseId, mode: 'analysis', question: prompt,
        ...(reply ? { contextRef: reply.ref } : { text: selectedText() }) });
      if (active.current !== stream || frozen.cancelled) return;
      if (!frozen.ok) throw Error(frozen.error);
      const result = await api.aiWorkspaceAnalyze({ caseId, previewId: frozen.preview.id, streamId: stream.id, consent: true });
      if (active.current !== stream || result.cancelled) return;
      if (!result.ok) throw Error(result.error);
      setReply({ ...result.turn, ref: { caseId, turnId: result.turn.id }, historyId: result.recentItem?.id });
      setQuestion('');
    } catch (err) {
      if (active.current === stream) setError(err.message || tr('AI 请求未完成，请稍后手动重试。'));
    } finally {
      stream.close();
      if (active.current === stream) { active.current = null; setLive(null); }
    }
  }
  const openFull = async () => {
    if (live) return;
    try {
      if (reply?.historyId) onOpenWorkspace({ historyId: reply.historyId });
      else await bringAiContext({ view: { origin: 'selected-text', title: tr('界面选段'), question: prompt || reply.preview.question, text: selectedText() } });
      close();
    } catch (err) { setError(err.message); }
  };
  const button = 'rounded-lg px-3 py-2 text-xs disabled:opacity-40 ' + theme.button.secondary;
  return <>
    {invite && invite.page === activeTab && !live && <button type="button" data-ai-invite title={tr('询问 AI') + ' · Alt+Shift+A'}
      onMouseDown={e=>e.preventDefault()} onClick={capture} style={{left:invite.left,top:invite.top}}
      className="fixed z-40 inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-medium text-white shadow-lg">
      <Sparkles size={14}/>{open ? tr('对比此选段') : tr('询问 AI')}</button>}
    {open && <aside data-ai-copilot data-pin={pinned} aria-label={tr('AI 副驾驶')} className={'ai-copilot fixed z-40 flex flex-col rounded-2xl border shadow-xl '+theme.card+' '+theme.text}>
      <header className="flex items-center gap-2 border-b border-current/10 px-4 py-3">
        <Sparkles size={17} className="text-emerald-500"/><strong className="mr-auto text-sm">{tr('AI 副驾驶')}</strong>
        {materials.some(item=>/\.\w{1,6}:\d+/.test(item.slice(0,4096))) && <button type="button" className={button}
          disabled={!!live} onClick={()=>window.dispatchEvent(new CustomEvent('workbench:ide',{detail:{text:selectedText()}}))}>{tr('定位源码')}</button>}
        <button type="button" title={tr('在 AI 中心打开')} aria-label={tr('在 AI 中心打开')} className={button} disabled={!!live} onClick={openFull}><ArrowUpRight size={15}/></button>
        <button type="button" aria-pressed={pinned} aria-label={tr('固定侧栏')} title={tr('固定侧栏')} onClick={()=>setPinned(value=>!value)} className={button}>{pinned?<PinOff size={15}/>:<Pin size={15}/>}</button>
        <button type="button" aria-label={tr('关闭')} onClick={close} className={button}><X size={15}/></button>
      </header>
      <div className="ai-chat-stream min-h-0 flex-1 overflow-auto p-4 text-sm leading-6">
        {materials.map((item,i)=><details key={i} className={'mb-3 rounded-lg border p-3 '+theme.input} open={!reply&&!live||undefined}>
          <summary className={'cursor-pointer text-xs '+theme.textMuted}>{tr('界面选段')} {i+1} · {item.length}</summary>
          <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-all font-sans text-xs leading-5">{item.slice(0, 3000)}{item.length>3000?'…':''}</pre>
        </details>)}
        {reply&&<div className="space-y-3 break-words"><p className={'text-xs '+theme.textMuted}>{reply.preview.question}</p>
          <p className="whitespace-pre-wrap">{reply.result.summary}</p>
          <ol className="list-decimal space-y-2 pl-5">{reply.result.nextSteps.map((step,index)=><li key={index}>{step}</li>)}</ol>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!!live} onClick={openFull}>{tr('查看完整报告')}</button>
            {reply.historyId && <button type="button" className={button} disabled={!!live}
              onClick={()=>window.dispatchEvent(new CustomEvent('workbench:link',{detail:{destination:{kind:'history',id:reply.historyId},title:reply.preview.question,createdAt:reply.createdAt}}))}>{tr('关联到问题')}</button>}
          </div>
        </div>}
        {live&&<AiWorkspaceLive stream={live} question={prompt} theme={theme} label={tr('正在进行 AI 分析…')}/>}
      </div>
      <form className="m-3 rounded-xl border border-current/15 p-3" onSubmit={e=>{e.preventDefault();void ask();}}>
        {error&&<p role="alert" className="mb-2 text-xs text-amber-600">{error}</p>}
        <textarea ref={input} rows={2} disabled={!!live} aria-label={tr('询问 AI')} placeholder={reply?tr('继续追问'):prompt}
          onKeyDown={event=>{
            if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();void ask();}
            if(event.key==='Escape'&&!event.nativeEvent.isComposing)close();
          }}
          value={question} maxLength={4000} onChange={e=>setQuestion(e.target.value)} className="w-full resize-none bg-transparent text-sm outline-none"/>
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className={'text-xs '+theme.textMuted}>{tr('确认前不会发送')}</span>
          {live?<button type="button" className={button} onClick={()=>{active.current=null;live.close();setLive(null);void api.aiWorkspaceCancel({caseId:session.current});}}><Square size={14}/>{tr('取消')}</button>:
            <button type="submit" className={'inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs disabled:opacity-40 '+theme.button.primary} disabled={!prompt}><Send size={14}/>{tr('预览并发送')}</button>}
        </div>
      </form>
    </aside>}
  </>;
}
