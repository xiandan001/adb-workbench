import { memo, useEffect, useState } from 'react';
import { tr, useLocale } from '../../shared/i18n.js';
import { markdownNodes } from '../../shared/sshMarkdown.js';
import './SshMarkdownPreview.css';

// Keep lexing outside the UI thread. A replaced draft cannot publish stale
// content or block a subsequent preview if parsing that draft never finishes.
const PREVIEW_LIMIT = 256 * 1024;
export default memo(function SshMarkdownPreview({ text, paged }) {
  useLocale();
  const [result, setResult] = useState(null);
  const source = text.slice(0, PREVIEW_LIMIT);
  useEffect(() => {
    let worker, deadline, done = false;
    const stop = () => {
      done = true;
      clearTimeout(deadline);
      worker?.terminate();
    };
    const finish = value => {
      if (done) return;
      stop();
      setResult(value);
    };
    const timer = setTimeout(() => {
      try {
        worker = new Worker(new URL('../../workers/ssh-markdown-worker.js', import.meta.url), { type:'module' });
        worker.onmessage = ({data}) => {
          if (done) return;
          try { finish(data.failed ? {failed:true} : {nodes:markdownNodes(data.tokens)}); }
          catch { finish({failed:true}); }
        };
        worker.onerror = event => { event.preventDefault(); finish({failed:true}); };
        deadline = setTimeout(() => finish({failed:true}), 4000);
        worker.postMessage(source);
      } catch { finish({failed:true}); }
    }, 150);
    return () => { clearTimeout(timer); stop(); };
  }, [source]);
  return <article data-ssh-markdown-preview="" aria-label={tr('Markdown 预览')} className="ssh-md-reader" tabIndex={0}>
    {text.length > PREVIEW_LIMIT && <p className="ssh-md-notice">{tr('仅预览开头部分，完整内容请查看源码。')}</p>}
    {paged && <p className="ssh-md-notice">{tr('当前仅渲染本页内容。')}</p>}
    {!source ? <p className="ssh-md-notice">{tr('输入 Markdown 后将在这里预览。')}</p>
      : !result ? <p className="ssh-md-notice">{tr('正在渲染预览…')}</p>
      : result.failed ? <p role="status" className="ssh-md-notice">{tr('无法渲染此内容，请切换到源码查看。')}</p> : result.nodes}
  </article>;
});
