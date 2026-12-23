import { useLayoutEffect, useState } from 'react';

// The splitter and focus mode change the viewport independently of the window.
export default function useTrafficHeight(ref, visible) {
  const [height,setHeight] = useState(308);
  useLayoutEffect(()=>{
    const node=ref.current;
    if (!visible || !node || typeof ResizeObserver!=='function') return;
    const measure=()=>{ if (node.clientHeight) setHeight(node.clientHeight); };
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(node);
    return ()=>observer.disconnect();
  },[ref,visible]);
  return height;
}
