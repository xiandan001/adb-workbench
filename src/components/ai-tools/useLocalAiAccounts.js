import { useCallback, useEffect, useRef, useState } from 'react';

export default function useLocalAiAccounts({ active, onRequest }) {
  const [state, setState] = useState({ rows: [], checkedAt: null, loading: false, error: false });
  const sequence = useRef({ value: 0 });
  const refresh = useCallback(async (force = false) => {
    if (!active) return;
    const current = ++sequence.current.value;
    setState(previous => ({ ...previous, loading: true, error: false }));
    try {
      const result = await onRequest('local_accounts_list', force ? { force: true } : {});
      if (sequence.current.value !== current) return;
      const loaded = result?.ok === true && Array.isArray(result.tools);
      const rows = loaded ? result.tools.filter(row => ['signed-in', 'configured'].includes(row.status) && row.accounts?.length) : [];
      setState({ rows, checkedAt: loaded ? result.checkedAt : null, loading: false, error: !loaded });
    } catch {
      if (sequence.current.value === current) setState({ rows: [], checkedAt: null, loading: false, error: true });
    }
  }, [active, onRequest]);

  useEffect(() => {
    if (!active) return;
    let mounted = true;
    const counter = sequence.current;
    queueMicrotask(() => { if (mounted) void refresh(); });
    return () => { mounted = false; counter.value++; };
  }, [active, refresh]);

  return { ...state, refresh };
}
