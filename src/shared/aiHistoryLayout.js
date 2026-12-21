// Enable offscreen skipping *after* native layout has measured each newly
// prepended answer. A guessed height would move the current reading anchor.
// Keep the exchange itself in layout for direct jumps, selection and search.
export function retainHistoryLayout(panel) {
  if (!globalThis.ResizeObserver || !globalThis.CSS?.supports?.('contain-intrinsic-block-size','auto 1px')) return;
  const first = panel?.firstElementChild?.firstElementChild;
  let row = first?.hasAttribute('data-ai-history-edge') ? first.nextElementSibling : first;
  let observer;
  // Older pages are always inserted at the top. Stop at the first measured
  // page, rather than walking the whole conversation on every scroll.
  while (row?.matches('.ai-exchange[data-ai-turn]')) {
    const answer = row.querySelector(':scope > .ai-chat-answer');
    if (!answer || answer.style.contentVisibility) break;
    observer ??= new ResizeObserver(entries => {
      for (const {target,contentRect} of entries) {
        if (!target.isConnected || !(contentRect.height > 0)) continue;
        observer.unobserve(target);
        target.style.containIntrinsicBlockSize = 'auto ' + contentRect.height + 'px';
        target.style.contentVisibility = 'auto';
      }
    });
    observer.observe(answer);
    row = row.nextElementSibling;
  }
  if (observer) return () => observer.disconnect();
}
