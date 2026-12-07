import { useEffect, useSyncExternalStore } from 'react';

export default function PathPreferenceInput({ preferences, pathKey, ...props }) {
  const value = useSyncExternalStore(preferences.subscribe, () => preferences.value(pathKey));
  // A route change can remove a focused field without firing the native blur event.
  useEffect(() => () => { void preferences.flush(); }, [preferences]);
  return <input {...props} value={value} onChange={e => preferences.edit(pathKey, e.target.value)} onBlur={() => void preferences.flush()} />;
}
