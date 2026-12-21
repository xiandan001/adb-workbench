import { useState } from 'react';
import { Lock, RefreshCw } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';

export default function MembershipLimitNotice({ state, onRetry, onMembership, className, children }) {
  useLocale();
  const [retrying, setRetrying] = useState(false);
  if (state === 'loading') return null;

  async function retry() {
    setRetrying(true);
    try { await onRetry(); } finally { setRetrying(false); }
  }

  if (state === 'unavailable') {
    return <div role="status" className="col-span-full flex items-center justify-center gap-3 py-3 text-sm">
      {tr('会员状态暂不可用')}
      <button type="button" className="inline-flex items-center gap-1.5 underline underline-offset-2 disabled:opacity-50"
        onClick={retry} disabled={retrying || !onRetry}>
        <RefreshCw size={14} className={retrying ? 'motion-safe:animate-spin' : ''} aria-hidden="true" />{tr('重试')}
      </button>
    </div>;
  }
  return <div className={className}>
    <Lock size={16} className="shrink-0 text-amber-500" aria-hidden="true" />
    <span>{children}</span>
    <button type="button" onClick={onMembership} className="shrink-0 font-medium text-amber-500 hover:underline">{tr('查看会员权益')}</button>
  </div>;
}
