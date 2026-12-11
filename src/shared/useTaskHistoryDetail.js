import { useEffect, useState } from 'react';

// Only archived summaries require IPC. Live snapshots and legacy callers already
// contain the full task, and a late answer must never replace a different selection.
export function useTaskHistoryDetail(row) {
  const id = row?.historySummary ? row.id : '';
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!id) return;
    let current = true;
    Promise.resolve().then(() => window.electronAPI?.taskHistoryDetail?.(id)).then(response => {
      if (!current) return;
      const task = response?.ok && response.task?.id === id && !response.task.historySummary ? response.task : null;
      setResult({ id, revision, task });
    }).catch(() => { if (current) setResult({ id, revision, task: null }); });
    return () => { current = false; };
  }, [id, revision]);
  if (!id) return { task: row };
  if (result?.id !== id || result.revision !== revision) return { loading: true };
  return { task: result.task, error: !result.task, retry: () => setRevision(value => value + 1) };
}
