import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clearSshDirectoryLoading, createSshDirectoryRequests, remoteChild } from '../../shared/sshWorkspace.js';
import { collectDirectory, freshDirectory, reconcileDirectoryTree } from '../../shared/sshDirectoryView.js';

export default function useSshDirectory({ sessionId, connected, active, path, directoryRevision, refreshKey, onPath, onNavigate, setError }) {
  const [rootPath, setRootPath] = useState(path || '');
  const [nodes, setNodes] = useState({});
  const [expanded, setExpanded] = useState({});
  const [recent, setRecent] = useState([]);
  const requests = useRef(createSshDirectoryRequests());
  const root = useRef(path || '');
  const latest = useRef(nodes);
  const open = useRef(expanded);
  const revision = useRef(directoryRevision);
  useLayoutEffect(() => { latest.current = nodes; }, [nodes]);
  useLayoutEffect(() => { open.current = expanded; }, [expanded]);

  // A transfer reveal is explicit navigation even if it names the same path.
  // An acknowledgement of our own location must not abort remaining cursor pages.
  useLayoutEffect(() => {
    if (root.current !== (path || '') || revision.current !== directoryRevision) {
      requests.current.invalidate();
      root.current = path || '';
      revision.current = directoryRevision;
      latest.current={};
      setRootPath(root.current); setNodes({}); setExpanded({}); onNavigate();
    }
  }, [directoryRevision, path, onNavigate]);

  useLayoutEffect(() => {
    const gate = requests.current;
    if (!connected) setNodes(clearSshDirectoryLoading);
    return () => gate.invalidate();
  }, [connected,sessionId]);

  const load = useCallback(async (directory, { asRoot = false, force = false } = {}) => {
    if (!connected) return;
    const known = latest.current[directory];
    if (!asRoot && !force && (open.current[directory] || freshDirectory(known,refreshKey))) {
      setExpanded(previous => ({ ...previous, [directory]: !previous[directory] }));
      return;
    }
    const gate = requests.current;
    const request = gate.begin(directory || '.', asRoot);
    if (!request) return;
    const navigation = revision.current;
    const valid = () => gate.isCurrent(request);
    setError('');
    setNodes(previous => {
      const next = asRoot ? clearSshDirectoryLoading(previous) : previous;
      return { ...next, [directory]: { ...next[directory], loading: true, error: '', refreshKey } };
    });
    let listingPath = directory;
    function accept(page, loading, refreshed = {}) {
      listingPath = page.path;
      const entry = { entries:page.entries, loaded:!loading, loading, refreshKey, at:Date.now() };
      const changed = asRoot && root.current !== listingPath;
      const sameRoot = asRoot && !changed && !loading && known?.loaded;
      if (sameRoot) {
        const tree = reconcileDirectoryTree(page.path,entry,{ ...latest.current,...refreshed });
        setNodes(tree);
        setExpanded(previous => Object.fromEntries(Object.entries(previous).filter(([path]) => tree[path])));
      } else {
        setNodes(previous => asRoot ? { [page.path]:entry } : { ...previous, [page.path]:entry });
      }
      if (!asRoot) setExpanded(previous=>({...previous,[page.path]:true}));
      else {
        if (changed) {
          root.current = listingPath; setRootPath(listingPath); onNavigate();
          onPath(listingPath,navigation);
        }
        if (!loading) {
          if (!sameRoot) setExpanded({});
          setRecent(previous=>[page.path,...previous.filter(p=>p!==page.path)].slice(0,10));
        }
      }
    }
    try {
      const page = await collectDirectory(sessionId,directory,args=>window.electronAPI.sshList(args),valid,first=>{
        if (!known?.loaded || (root.current!==first.path && asRoot)) accept(first,true);
      });
      if (!page || !valid()) return;
      const refreshed = {};
      // An ordinary show after the cache TTL only needs the root. Explicit
      // refresh and SFTP mutations also re-check open branches, parent first.
      if (asRoot && page.path === root.current && known?.loaded && (force || known.refreshKey !== refreshKey)) {
        const pending = [page];
        for (const parent of pending) {
          for (const item of parent.entries) {
            if (item.type !== 'directory') continue;
            const child = remoteChild(parent.path,item.name);
            if (!open.current[child] || !latest.current[child] || Object.hasOwn(refreshed,child)) continue;
            try {
              const result = await collectDirectory(sessionId,child,args=>window.electronAPI.sshList(args),valid,()=>{});
              if (!result || !valid()) return;
              if (result.path !== child) { refreshed[child] = null; continue; }
              refreshed[child] = { entries:result.entries, loaded:true, loading:false, refreshKey, at:Date.now() };
              pending.push(result);
            } catch (failure) {
              if (!valid()) return;
              refreshed[child] = null;
              setError(failure.message);
            }
          }
        }
      }
      if (valid()) accept(page,false,refreshed);
    } catch (failure) {
      if (!valid()) return;
      setError(failure.message);
      setNodes(previous => ({ ...previous, [listingPath]: { ...previous[listingPath], loading:false, error:failure.message } }));
    } finally { gate.finish(request); }
  },[connected,onNavigate,onPath,refreshKey,sessionId,setError]);

  useEffect(() => {
    if (!active || !connected) return;
    const current = latest.current[root.current];
    if (current?.loading && current.refreshKey === refreshKey) return;
    if (!freshDirectory(current,refreshKey)) void load(root.current,{asRoot:true});
  }, [active,connected,directoryRevision,load,refreshKey]);

  return {rootPath,nodes,expanded,recent,load};
}
